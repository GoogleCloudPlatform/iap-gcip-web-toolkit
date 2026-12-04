/*
 * Copyright 2020 Google Inc. All Rights Reserved.
 *
 * Licensed under the Apache License, Version 2.0 (the "License"); you may not use this file except
 * in compliance with the License. You may obtain a copy of the License at
 *
 * http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software distributed under the
 * License is distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either
 * express or implied. See the License for the specific language governing permissions and
 * limitations under the License.
 */

import express = require('express');
import bodyParser = require('body-parser');
import * as templates from  './templates';
import path = require('path');
import { Server } from 'http';
import { isIP } from 'net';
import { URL } from 'url';
import { MetadataServer } from './api/metadata-server';
import { CloudStorageHandler, isBucketOwnershipError } from './api/cloud-storage-handler';
import { ErrorResponse, ERROR_MAP } from '../server/utils/error';
import { isNonNullObject, isSafeString } from '../common/validator';
import { deepCopy } from '../common/deep-copy';
import { DefaultUiConfigBuilder } from '../common/config-builder';
import { UiConfig } from '../common/config';
import { IapSettingsHandler, IapSettings } from './api/iap-settings-handler';
import { GcipHandler, TenantUiConfig, GcipConfig } from './api/gcip-handler';
import { addReadonlyGetter, isLastCharLetterOrNumber } from '../common/index';
import { createProxyMiddleware } from 'http-proxy-middleware';

// Defines the Auth server OAuth scopes needed for internal usage.
// This is used to query APIs to determine the default config.
export const AUTH_SERVER_SCOPES = [
  'https://www.googleapis.com/auth/cloud-platform',
  'https://www.googleapis.com/auth/identitytoolkit',
];

// Configuration file name.
const CONFIG_FILE_NAME = 'config.json';
// Prefix used when auto-deriving the default GCS configuration bucket name.
const DERIVED_BUCKET_PREFIX = 'gcip-iap-bucket-';
// The current hosted UI version.
export const HOSTED_UI_VERSION = '__XXX_HOSTED_UI_VERSION_XXX__';
// The maximum allowed length of a GCS bucket.
export const MAX_BUCKET_STRING_LENGTH = 63;
// Character to substitute at the end of a bucket name to ensure it
// ends with a letter or number.
export const ALLOWED_LAST_CHAR = '0';
// Minimum interval between repeated derived-bucket ownership warnings per AuthServer instance.
export const BUCKET_WARNING_THROTTLE_MS = 60 * 1000;
// Error message returned when accessing the default derived GCS bucket fails with HTTP 400
// and the upstream GCS error would otherwise echo the derived bucket name or project number.
export const DEFAULT_ERROR_MESSAGE_ACCESS_DERIVED_BUCKET =
    'Unable to access the default GCS configuration bucket. ' +
    'Set GCS_BUCKET_NAME to a valid bucket owned by this project.';
// Error message returned when creating the default derived GCS bucket fails with HTTP 400
// and the upstream GCS error would otherwise echo the derived bucket name or project number.
export const DEFAULT_ERROR_MESSAGE_CREATE_DERIVED_BUCKET =
    'Unable to create the default GCS configuration bucket. ' +
    'Set GCS_BUCKET_NAME to a valid bucket owned by this project.';
// Matches a multi-label RFC 1123 hostname (lowercase ASCII letters, digits, hyphens).
const VALID_HOSTNAME_REGEXP =
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
// Bare multi-tenant hosting suffixes that are never valid authui-container hosts.
const DISALLOWED_SHARED_HOSTING_SUFFIXES = [
  'a.run.app',
  'run.app',
  'cloud.run',
  'r.appspot.com',
  'appspot.com',
  'firebaseapp.com',
  'web.app',
  'hosted.app',
  'cloudfunctions.net',
  'gateway.dev',
  'cloud.goog',
];

/** Trusted host allowlist extracted from IAP loginPageUri and GCIP authorizedDomains. */
interface TrustedHosts {
  trustedLoginHosts: Set<string>;
  trustedAuthorizedDomains: Set<string>;
}

/** Cached default UI config paired with hostnames trusted for authDomain overrides. */
interface DefaultConfigWithTrustedHosts extends TrustedHosts {
  config: UiConfig;
}

/** Resolved GCS bucket name and whether it was auto-derived from the project number. */
interface BucketInfo {
  bucketName: string;
  isDerived: boolean;
  projectNumber?: string;
}

/** Warning category keys used for per-instance derived-bucket ownership log throttling. */
type BucketWarningReason = 'ownership_mismatch' | 'ownership_forbidden' | 'ownership_error';

/**
 * Extracts the HTTP status code from a request error, if present.
 * @param error The error to inspect.
 * @return The numeric HTTP status code, or undefined if unavailable.
 */
function getErrorStatusCode(error: any): number | undefined {
  return error && typeof error.statusCode === 'number' ? error.statusCode : undefined;
}

/**
 * Checks whether an error indicates a missing GCS bucket or object (HTTP 404).
 * Never classifies bucket ownership errors, JSON SyntaxErrors, or non-404 HTTP errors as not-found.
 * @param error The error to inspect.
 * @return Whether the error represents a not-found response.
 */
function isNotFoundError(error: any): boolean {
  if (!error || error instanceof SyntaxError || isBucketOwnershipError(error)) {
    return false;
  }
  const statusCode = getErrorStatusCode(error);
  if (statusCode === 404) {
    return true;
  }
  return statusCode === undefined &&
      typeof error.message === 'string' &&
      error.message.toLowerCase().indexOf('not found') !== -1;
}

/**
 * Checks whether an error represents an HTTP 403 Forbidden response.
 * @param error The error to inspect.
 * @return Whether the error is a 403 response.
 */
function isForbiddenError(error: any): boolean {
  return getErrorStatusCode(error) === 403;
}

/**
 * Checks whether an error represents an HTTP 409 Conflict response.
 * @param error The error to inspect.
 * @return Whether the error is a 409 response.
 */
function isConflictError(error: any): boolean {
  return getErrorStatusCode(error) === 409;
}

/**
 * Checks whether an error message or raw upstream payload contains sensitive
 * derived-bucket details (such as the derived bucket name, its prefix, or project number).
 * @param error The error to inspect.
 * @param bucketName The derived GCS bucket name.
 * @param projectNumber The numeric GCP project number, if available.
 * @return Whether the error appears to include sensitive derived-bucket info.
 */
function containsSensitiveDerivedInfo(
    error: any,
    bucketName: string,
    projectNumber?: string): boolean {
  if (!error) {
    return false;
  }
  const needles = [bucketName, projectNumber, DERIVED_BUCKET_PREFIX]
      .filter((value): value is string => typeof value === 'string' && value.length > 0)
      .map((value) => value.toLowerCase());
  if (!needles.length) {
    return false;
  }
  const haystacks: string[] = [];
  if (typeof error.message === 'string') {
    haystacks.push(error.message.toLowerCase());
  }
  if (typeof error.rawResponse === 'string') {
    haystacks.push(error.rawResponse.toLowerCase());
  } else if (error.rawResponse && typeof error.rawResponse === 'object') {
    try {
      haystacks.push(JSON.stringify(error.rawResponse).toLowerCase());
    } catch (e) {
      // Fail closed and sanitize if rawResponse cannot be serialized for inspection.
      return true;
    }
  }
  return haystacks.some((text) => needles.some((needle) => text.indexOf(needle) !== -1));
}

/**
 * Sanitizes raw GCS 403 responses on admin endpoints so upstream error messages
 * cannot leak the target GCP project number to unauthorized callers.
 * Preserves bucket ownership errors (which contain no project number) and non-403 errors.
 * @param error The error returned by a GCS operation.
 * @return Either a generic 403 PERMISSION_DENIED error or the original error.
 */
function sanitizeAdminForbiddenError(error: any): any {
  if (!isForbiddenError(error) || isBucketOwnershipError(error)) {
    return error;
  }
  const sanitizedError = new Error(ERROR_MAP.PERMISSION_DENIED.error.message);
  addReadonlyGetter(sanitizedError, 'cloudCompliant', true);
  addReadonlyGetter(sanitizedError, 'statusCode', ERROR_MAP.PERMISSION_DENIED.error.code);
  addReadonlyGetter(sanitizedError, 'rawResponse', ERROR_MAP.PERMISSION_DENIED);
  return sanitizedError;
}

/**
 * Sanitizes raw GCS 400 responses on auto-derived bucket operations when the upstream
 * validation error echoes the derived bucket name, its prefix, or the project number (GCS
 * validates bucket names before checking IAM).
 * @param error The error returned by the GCS bucket operation.
 * @param bucketName The derived GCS bucket name.
 * @param projectNumber The numeric GCP project number, if available.
 * @param fallbackMessage The sanitized error message to return.
 * @return Either a sanitized 400 error or the original error.
 */
function sanitizeDerivedBucketBadRequestError(
    error: any,
    bucketName: string,
    projectNumber: string | undefined,
    fallbackMessage: string): any {
  if (getErrorStatusCode(error) !== 400 ||
      !containsSensitiveDerivedInfo(error, bucketName, projectNumber)) {
    return error;
  }
  const sanitizedError = new Error(fallbackMessage);
  addReadonlyGetter(sanitizedError, 'cloudCompliant', true);
  addReadonlyGetter(sanitizedError, 'statusCode', 400);
  addReadonlyGetter(sanitizedError, 'rawResponse', {
    error: {
      code: 400,
      status: 'INVALID_ARGUMENT',
      message: fallbackMessage,
    },
  });
  return sanitizedError;
}

/**
 * Checks whether a normalized hostname is a disallowed googleapis.com host
 * or a bare shared multi-tenant hosting suffix.
 * @param hostname The normalized candidate hostname.
 * @return Whether the hostname must never be accepted as an authDomain override.
 */
function isDisallowedTrustedHost(hostname: string): boolean {
  return hostname === 'googleapis.com' ||
      hostname.endsWith('.googleapis.com') ||
      DISALLOWED_SHARED_HOSTING_SUFFIXES.indexOf(hostname) !== -1;
}

/**
 * Normalizes and validates a candidate hostname for use as an authDomain override.
 * Rejects empty values, localhost, IP literals, googleapis.com hosts, bare shared
 * hosting suffixes, and non-hostname strings.
 * @param hostname The candidate hostname string.
 * @return The normalized lowercase hostname if valid, or null otherwise.
 */
function normalizeTrustedHostname(hostname: any): string | null {
  if (typeof hostname !== 'string') {
    return null;
  }
  const normalized = hostname.trim().toLowerCase();
  if (!normalized || normalized.length > 253) {
    return null;
  }
  if (normalized === 'localhost' || normalized.endsWith('.localhost')) {
    return null;
  }
  const unbracketed = normalized.startsWith('[') && normalized.endsWith(']') ?
      normalized.slice(1, -1) : normalized;
  if (isIP(unbracketed) !== 0 || /\.\d+$/.test(normalized)) {
    return null;
  }
  if (!VALID_HOSTNAME_REGEXP.test(normalized) || !isSafeString(normalized)) {
    return null;
  }
  if (isDisallowedTrustedHost(normalized)) {
    return null;
  }
  return normalized;
}

/**
 * Extracts and validates the first hostname from a Host or X-Forwarded-Host header value,
 * stripping an optional numeric port suffix.
 * @param headerValue The raw HTTP header value.
 * @return The normalized lowercase hostname if valid, or null otherwise.
 */
function extractHeaderHostname(headerValue: string | string[] | undefined): string | null {
  const raw = Array.isArray(headerValue) ? headerValue[0] : headerValue;
  if (typeof raw !== 'string') {
    return null;
  }
  const firstHost = raw.split(',')[0].trim();
  if (!firstHost) {
    return null;
  }
  const offset = firstHost[0] === '[' ? firstHost.indexOf(']') + 1 : 0;
  const portIndex = firstHost.indexOf(':', offset);
  if (portIndex !== -1) {
    const portPart = firstHost.substring(portIndex + 1);
    if (!/^\d+$/.test(portPart)) {
      return null;
    }
  }
  const hostWithoutPort = portIndex !== -1 ? firstHost.substring(0, portIndex) : firstHost;
  return normalizeTrustedHostname(hostWithoutPort);
}

/**
 * Builds the exact-match trusted host allowlists for authDomain overrides from
 * IAP loginPageUri settings and Identity Platform authorizedDomains.
 * @param iapSettings The list of IAP settings for the project.
 * @param authorizedDomains The list of authorized domains from GCIP config.
 * @return The exact trusted login hosts and exact trusted authorized domains.
 */
function extractTrustedHosts(
    iapSettings: IapSettings[],
    authorizedDomains: string[]): TrustedHosts {
  const trustedLoginHosts = new Set<string>();
  (iapSettings || []).forEach((iapConfig) => {
    const loginPageUri = iapConfig &&
        iapConfig.accessSettings &&
        iapConfig.accessSettings.gcipSettings &&
        iapConfig.accessSettings.gcipSettings.loginPageUri;
    if (typeof loginPageUri === 'string' && loginPageUri.trim() !== '') {
      try {
        const parsedUrl = new URL(loginPageUri.trim());
        if (parsedUrl.protocol === 'https:' && parsedUrl.port === '') {
          const normalized = normalizeTrustedHostname(parsedUrl.hostname);
          if (normalized) {
            trustedLoginHosts.add(normalized);
          }
        }
      } catch (e) {
        // Ignore malformed loginPageUri entries.
      }
    }
  });
  const trustedAuthorizedDomains = new Set<string>();
  (authorizedDomains || []).forEach((domain) => {
    const normalized = normalizeTrustedHostname(domain);
    if (normalized) {
      trustedAuthorizedDomains.add(normalized);
    }
  });
  return {
    trustedLoginHosts,
    trustedAuthorizedDomains,
  };
}

/**
 * Executes post actions when proxy failed.
 * @param target Target address which requests are proxied to.
 */
function errorCallback(err: Error, req: any, res: any, target?: any) {
  log(`Failed to proxy requests to target ${target}: ${err.message}`);
}
/**
 * Renders the sign-in UI HTML container and serves it in the response.
 * @param req The expressjs request.
 * @param res The expressjs response.
 */
function serveContentForSignIn(req: any, res: any) {
  const logo = 'https://img.icons8.com/cotton/2x/cloud.png';
  res.set('Content-Type', 'text/html');
  res.end(templates.main({
    logo,
  }));
}

/**
 * Depending on the DEBUG_CONSOLE environment variable, this will log the provided arguments to the console.
 * @param args The list of arguments to log.
 */
function log(...args: any[]) {
  if (process.env.DEBUG_CONSOLE === 'true' || process.env.DEBUG_CONSOLE === '1') {
    // tslint:disable-next-line:no-console
    console.log.apply(console, arguments);
  }
}

/** Abstracts the express JS server used to handle all authentication related operations. */
export class AuthServer {
  /** The http.Server instance corresponding to the started server. */
  public server: Server;
  /** Metadata server instance. */
  private metadataServer: MetadataServer;
  /** Resolved GCS bucket info where custom configurations will be stored. */
  private bucketInfo: BucketInfo | null;
  /** GCIP API handler. */
  private gcipHandler: GcipHandler;
  /** IAP settings handler. */
  private iapSettingsHandler: IapSettingsHandler;
  /** Default config promise. This stores the default config and trusted hostnames in memory. */
  private defaultConfigPromise: Promise<DefaultConfigWithTrustedHosts | null> | null;
  /** Last emitted warning timestamps (ms) per warning category for per-instance throttling. */
  private lastBucketWarningTimestamps: {[reason in BucketWarningReason]?: number};

  /**
   * Creates an instance of the auth server using the specified express application instance.
   * @param app The express application instance.
   */
  constructor(private readonly app: express.Application) {
    // Metadata server is used to retrieve current app data (project ID, number, GCP zone, etc).
    // It is also used to call APIs on behalf of the service. This is mostly for read operations.
    // For example to read the default app configuration.
    // For write operations, the admin OAuth access token is used.
    this.metadataServer = new MetadataServer(AUTH_SERVER_SCOPES, log);
    this.bucketInfo = null;
    this.lastBucketWarningTimestamps = {};
    // GCIP handler used to construct the default configuration file and to populate
    // the web UI config (apiKey + authDomain).
    this.gcipHandler = new GcipHandler(this.metadataServer, this.metadataServer);
    // IAP settings handler used to list all IAP enabled services and their settings.
    this.iapSettingsHandler = new IapSettingsHandler(this.metadataServer, this.metadataServer);
    this.init();
  }

  /**
   * Starts the authentication server at the specified port number.
   * @param port The port to start the server with. This defaults to 8080.
   * @return A promise that resolves on readiness.
   */
  start(port: string = '8080'): Promise<void> {
    return new Promise((resolve, reject) => {
      this.server = this.app.listen(parseInt(port, 10), () => {
        // Log current version of hosted UI.
        // tslint:disable-next-line:no-console
        console.log('Server started with version', HOSTED_UI_VERSION);
        resolve();
      });
    });
  }

  /** Closes the server. */
  stop() {
    if (this.server) {
      this.server.close();
    }
  }

  /**
   * Initializes the server endpoints.
   */
  private init() {
    // Explicitly disable 'trust proxy' so req.hostname always reads the Host header
    // rather than blindly trusting unauthenticated X-Forwarded-Host headers.
    this.app.disable('trust proxy');
    // Oauth handler widget code.
    // Proxy these requests to <project>.firebaseapp.com.
    // set this up before adding json body parser to the app. This causes POST requests to fail as mentioned in
    // https://github.com/chimurai/http-proxy-middleware/issues/171#issuecomment-356218599
    this.fetchAuthDomainProxyTarget().then(authDomainProxyTarget => {
      log(`Proxy auth requests to target ${authDomainProxyTarget}`);
      this.app.use('/__/auth/', createProxyMiddleware({
        target: authDomainProxyTarget,
        // set to true to pass SSL cert checks.
        // This causes the SNI/Host Header of the proxy request to be set to the targetURL
        // '<project>.firebaseapp.com'.
        changeOrigin: true,
        logLevel: 'debug',
        onError: errorCallback
      }));
      // Support JSON-encoded bodies.
      this.app.use(bodyParser.json());
      // Support URL-encoded bodies.
      this.app.use(bodyParser.urlencoded({
        extended: true
      }));

      // Post requests needs bodyParser to be setup first.
      // Otherwise, URLs in the request payload are not parsed correctly.
      // Administrative API for writing a custom configuration to.
      // This will save the configuration in a predetermined GCS bucket.
      if (this.isAdminAllowed()) {
        this.app.post('/set_admin_config', (req: express.Request, res: express.Response) => {
          if (!req.headers.authorization ||
              req.headers.authorization.split(' ').length <= 1) {
            this.handleErrorResponse(res, ERROR_MAP.UNAUTHENTICATED);
          } else if (!isNonNullObject(req.body) ||
                    Object.keys(req.body).length === 0) {
            this.handleErrorResponse(res, ERROR_MAP.INVALID_ARGUMENT);
          } else {
            const accessToken = req.headers.authorization.split(' ')[1];
            try {
              // Validate config before saving it.
              DefaultUiConfigBuilder.validateConfig(req.body);
              this.setConfigForAdmin(accessToken, req.body).then(() => {
                res.set('Content-Type', 'application/json');
                res.send(JSON.stringify({
                  status: 200,
                  message: 'Changes successfully saved.',
                }));
              }).catch((err) => {
                this.handleError(res, err);
              });
            } catch (e) {
              this.handleErrorResponse(
                res,
                {
                  error: {
                    code: 400,
                    status: 'INVALID_ARGUMENT',
                    message: e.message || 'Invalid UI configuration.',
                  },
                });
            }
          }
        });
     }
    })

    // Static assets.
    // Note that in production, this is served from dist/server/auth-server.js.
    this.app.use('/static', express.static(path.join(__dirname, '../public')));

    // IAP sign-in flow.
    this.app.get('/', (req: express.Request, res: express.Response) => {
      // Serve content for signed in user.
      return serveContentForSignIn(req, res);
    });

    // Provide easy way for developer to determine the auth domain being used.
    // This is the location to which requests are being proxied. This is same as
    // the output of /gcipConfig authDomain, but it validates that the proxy target
    // was read correctly by the constructor/init() code.
    this.app.get('/authdomain-proxytarget', (req: express.Request, res: express.Response) => {
      this.fetchAuthDomainProxyTarget()
        .then((authDomainProxyTarget) => {
          res.set('Content-Type', 'text/html');
          res.end(authDomainProxyTarget);
        })
        .catch((err) => {
          this.handleError(res, err);
        });
    });

    // Provide easy way for developer to determine version.
    this.app.get('/versionz', (req: express.Request, res: express.Response) => {
      res.set('Content-Type', 'text/html');
      res.end(HOSTED_UI_VERSION);
    });

    // Developers can disable admin panel when deploying Cloud Run service.
    if (this.isAdminAllowed()) {
      // Administrative sign-in UI config customization.
      this.app.get('/admin', (req: express.Request, res: express.Response) => {
        res.set('Content-Type', 'text/html');
        res.end(templates.admin({}));
      });

      // Administrative API for reading the current app configuration.
      // This could be either saved in GCS (custom config), environment variable (custom config)
      // or in memory (default config).
      this.app.get('/get_admin_config', (req: express.Request, res: express.Response) => {
        res.set('Cache-Control', 'no-store');
        res.vary('Authorization').vary('Host').vary('X-Forwarded-Host');
        if (!req.headers.authorization ||
            req.headers.authorization.split(' ').length <= 1) {
          this.handleErrorResponse(res, ERROR_MAP.UNAUTHENTICATED);
        } else {
          // Use the hostname of the request to figure out the URL of the hosted UI.
          // This should be used as authDomain in admin config, unless it was overridden to a different value.
          // This enables authDomain to be in the same origin as the sign-in UI.
          const accessToken = req.headers.authorization.split(' ')[1];
          this.getConfigForAdmin(
              accessToken, req.hostname, req.headers['x-forwarded-host']).then((config) => {
            res.set('Content-Type', 'application/json');
            res.send(JSON.stringify(config || {}));
          }).catch((err) => {
            this.handleError(res, err);
          });
        }
      });
    }

    // Used to return the auth configuration (apiKey + authDomain).
    this.app.get('/gcipConfig', (req: express.Request, res: express.Response) => {
      this.gcipHandler.getGcipConfig()
        .then((gcipConfig) => {
          res.set('Content-Type', 'application/json');
          res.send(JSON.stringify(gcipConfig));
        })
        .catch((err) => {
          this.handleError(res, err);
        });
    });

    // Returns the custom config (if available) or the default config, needed to render
    // the sign-in UI for IAP.
    this.app.get('/config', (req: express.Request, res: express.Response) => {
      res.set('Cache-Control', 'no-store');
      res.vary('Host').vary('X-Forwarded-Host');
      // Use the hostname of the request to figure out the URL of the hosted UI.
      // This should be used as authDomain in config, unless it was overridden to a different value.
      // This enables authDomain to be in the same origin as the sign-in UI.
      this.getFallbackConfig(req.hostname, req.headers['x-forwarded-host'])
        .then((currentConfig) => {
          if (!currentConfig) {
            this.handleErrorResponse(res, ERROR_MAP.NOT_FOUND);
          } else {
            res.set('Content-Type', 'application/json');
            res.send(JSON.stringify(currentConfig));
          }
        })
        .catch((err) => {
          this.handleError(res, err);
        });
    });
  }

  /** @return Destination where requests with path "__/auth/" are proxied to. */
  private fetchAuthDomainProxyTarget(): Promise<string> {
    if (this.gcipHandler === undefined) {
      return Promise.reject(new Error('Gcip handler has not been initialized!'));
    }
    return this.gcipHandler.getGcipConfig()
        .then((gcipConfig) => `https://${gcipConfig.authDomain}`);
  }

  /** @return Whether admin panel is allowed. */
  private isAdminAllowed(): boolean {
    return !(process.env.ALLOW_ADMIN === 'false' || process.env.ALLOW_ADMIN === '0');
  }

  /**
   * Emits a Cloud Run structured JSON WARNING for derived-bucket ownership failures,
   * throttled per warning reason on this AuthServer instance to avoid log flooding
   * on unauthenticated GET /config traffic.
   * @param reason The warning category key used for throttling.
   * @param message The structured warning message to emit.
   */
  private logBucketOwnershipWarning(reason: BucketWarningReason, message: string) {
    const now = Date.now();
    const lastLogged = this.lastBucketWarningTimestamps[reason];
    if (lastLogged !== undefined &&
        now >= lastLogged &&
        now - lastLogged < BUCKET_WARNING_THROTTLE_MS) {
      return;
    }
    this.lastBucketWarningTimestamps[reason] = now;
    // tslint:disable-next-line:no-console
    console.warn(JSON.stringify({
      severity: 'WARNING',
      message,
    }));
  }

  /**
   * @return A promise that resolves with the current UI config.
   * The hostname parameter is used to override the authDomain to the hostname of the signin-page, i.e the requester UI.
   */
  private getFallbackConfig(
      hostname: string,
      forwardedHostHeader?: string | string[]): Promise<UiConfig | null> {
    // Parse config from environment variable first.
    if (process.env.UI_CONFIG) {
      try {
        const config: UiConfig = JSON.parse(process.env.UI_CONFIG);
        DefaultUiConfigBuilder.validateConfig(config);
        return Promise.resolve(config);
      } catch (error) {
        // Ignore but log error.
        log(`Invalid configuration in environment variable UI_CONFIG: ${error.message}`);
      }
    }
    // Parse config from GCS bucket if available.
    const cloudStorageHandler = new CloudStorageHandler(this.metadataServer, this.metadataServer);
    return this.getBucketInfo()
      .then(({ bucketName, isDerived, projectNumber }) => {
        if (isDerived) {
          return cloudStorageHandler.verifyBucketOwnership(bucketName, projectNumber || '')
            .catch((error) => {
              if (isBucketOwnershipError(error)) {
                this.logBucketOwnershipWarning(
                    'ownership_mismatch',
                    'Default GCS configuration bucket failed project ownership verification; ' +
                    'falling back to default configuration. Set GCS_BUCKET_NAME to a bucket ' +
                    'owned by this project, or set UI_CONFIG to use a custom configuration.');
              } else if (isForbiddenError(error)) {
                this.logBucketOwnershipWarning(
                    'ownership_forbidden',
                    'Unable to verify default GCS configuration bucket ownership (HTTP 403); ' +
                    'falling back to default configuration. The Cloud Run service account may ' +
                    'lack storage.buckets.get permission on the bucket, or the default bucket ' +
                    'name may be owned by another project. Grant storage.buckets.get on the ' +
                    'bucket, or set GCS_BUCKET_NAME (owned by this project) or UI_CONFIG.');
              } else if (!isNotFoundError(error)) {
                this.logBucketOwnershipWarning(
                    'ownership_error',
                    'Unable to verify default GCS configuration bucket ownership; ' +
                    'falling back to default configuration. Ensure the Cloud Run service ' +
                    'account can access the bucket, or set GCS_BUCKET_NAME (owned by this ' +
                    'project) or UI_CONFIG.');
              }
              throw error;
            })
            .then(() => cloudStorageHandler.readFile(bucketName, CONFIG_FILE_NAME));
        }
        return cloudStorageHandler.readFile(bucketName, CONFIG_FILE_NAME);
      })
      .catch(() => {
        // If not available in GCS, use default config.
        if (!this.defaultConfigPromise) {
          // Default config should be retrieved once and cached in memory without
          // binding it to any request-specific Host header.
          this.defaultConfigPromise = this.getDefaultConfig();
        }
        const currentDefaultConfigPromise = this.defaultConfigPromise;
        return currentDefaultConfigPromise.then((defaultConfig) => {
          if (!defaultConfig) {
            // Do not cache config if IAP is not yet enabled.
            if (this.defaultConfigPromise === currentDefaultConfigPromise) {
              this.defaultConfigPromise = null;
            }
            // Return default config.
            return null;
          }
          return this.applyTrustedAuthDomain(defaultConfig, hostname, forwardedHostHeader);
        })
        .catch((err) => {
          // Do not cache errors in building default config.
          if (this.defaultConfigPromise === currentDefaultConfigPromise) {
            this.defaultConfigPromise = null;
          }
          throw err;
        });
      });
  }

  /**
   * Returns the map of tenant IDs and their TenantUiConfigs.
   * @param tenantIds The list of tenant IDs whose TenantUiConfigs are to be returend.
   * @return A promise that resolves with a object containing the mapping of tenant IDs and
   *     their TenantUiConfigs as retrieved from GCIP.
   */
  private getTenantUiConfigForTenants(
      tenantIds: string[]): Promise<{[key: string]: TenantUiConfig}> {
    const optionsMap: {[key: string]: TenantUiConfig} = {};
    const getConfigLocal = (): Promise<{[key: string]: TenantUiConfig}> => {
      if (tenantIds.length === 0) {
        return Promise.resolve(optionsMap);
      }
      const tenantId = tenantIds.pop();
      return this.gcipHandler.getTenantUiConfig(tenantId)
        .then((options) => {
          if (tenantId.charAt(0) === '_') {
            optionsMap._ = options;
          } else {
            optionsMap[tenantId] = options;
          }
          return getConfigLocal();
        });
    }
    return getConfigLocal();
  }

  /**
   * @return A promise that resolves with the constructed default UI config and its
   *     trusted hostnames if available. If IAP is not configured, null is returned instead.
   */
  private getDefaultConfig(): Promise<DefaultConfigWithTrustedHosts | null> {
    let gcipConfig: GcipConfig;
    let projectId: string;
    let authorizedDomains: string[] = [];
    let trustedHosts: TrustedHosts;
    return this.metadataServer.getProjectId()
      .then((retrievedProjectId) => {
        projectId = retrievedProjectId;
        return this.gcipHandler.getGcipConfig();
      })
      .then((retrievedGcipConfig) => {
        gcipConfig = retrievedGcipConfig;
        authorizedDomains = this.gcipHandler.getAuthorizedDomains();
        return this.iapSettingsHandler.listIapSettings()
          .catch((error) => {
            return [] as IapSettings[];
          });
      })
      .then((iapSettings) => {
        trustedHosts = extractTrustedHosts(iapSettings, authorizedDomains);
        // Get list of all tenants used.
        const tenantIdsSet = new Set<string>();
        iapSettings.forEach((iapConfig) => {
          if (iapConfig &&
              iapConfig.accessSettings &&
              iapConfig.accessSettings.gcipSettings &&
              iapConfig.accessSettings.gcipSettings.tenantIds) {
            // Add underlying tenant IDs to set.
            iapConfig.accessSettings.gcipSettings.tenantIds.forEach((tenantId) => {
              tenantIdsSet.add(tenantId);
            });
          }
        });
        return Array.from(tenantIdsSet);
      })
      .then((tenantIds) => {
        return this.getTenantUiConfigForTenants(tenantIds);
      })
      .then((optionsMap) => {
        const defaultUiConfig = new DefaultUiConfigBuilder(projectId, '', gcipConfig, optionsMap);
        const config = defaultUiConfig.build();
        if (!config) {
          return null;
        }
        return {
          config,
          trustedLoginHosts: trustedHosts.trustedLoginHosts,
          trustedAuthorizedDomains: trustedHosts.trustedAuthorizedDomains,
        };
      });
  }

  /**
   * Applies a per-request authDomain override on a copy of the default UI config
   * only when the requesting hostname is validated against the project's trusted hosts.
   * X-Forwarded-Host is only honored if it matches an exact HTTPS IAP loginPageUri
   * hostname (preserving Host-rewriting reverse proxies such as Firebase Hosting);
   * otherwise req.hostname (from Host) is checked by exact match against IAP
   * loginPageUri hostnames and Identity Platform authorizedDomains.
   * @param defaultConfig The cached default UI config and trusted host allowlists.
   * @param hostname The hostname of the requesting app (from the Host header).
   * @param forwardedHostHeader The optional raw X-Forwarded-Host header value.
   * @return The UI config with a validated authDomain override, or null.
   */
  private applyTrustedAuthDomain(
      defaultConfig: DefaultConfigWithTrustedHosts | null,
      hostname: string,
      forwardedHostHeader?: string | string[]): UiConfig | null {
    if (!defaultConfig) {
      return null;
    }
    let resolvedAuthDomain: string | null = null;
    const forwardedHostname = extractHeaderHostname(forwardedHostHeader);
    if (forwardedHostname && defaultConfig.trustedLoginHosts.has(forwardedHostname)) {
      resolvedAuthDomain = forwardedHostname;
    } else {
      const normalizedHostname = normalizeTrustedHostname(hostname);
      if (normalizedHostname && (
          defaultConfig.trustedLoginHosts.has(normalizedHostname) ||
          defaultConfig.trustedAuthorizedDomains.has(normalizedHostname))) {
        resolvedAuthDomain = normalizedHostname;
      }
    }
    if (!resolvedAuthDomain) {
      return defaultConfig.config;
    }
    const configCopy = deepCopy(defaultConfig.config);
    Object.keys(configCopy).forEach((apiKey) => {
      if (configCopy[apiKey]) {
        configCopy[apiKey].authDomain = resolvedAuthDomain;
      }
    });
    return configCopy;
  }

  /** @return A promise that resolves with the service GCS bucket info. */
  private getBucketInfo(): Promise<BucketInfo> {
    const bucketPrefix = `${DERIVED_BUCKET_PREFIX}${process.env.K_CONFIGURATION}-`;
    if (this.bucketInfo) {
      return Promise.resolve(this.bucketInfo);
    }
    const configuredBucketName = typeof process.env.GCS_BUCKET_NAME === 'string' ?
        process.env.GCS_BUCKET_NAME.trim() : '';
    if (configuredBucketName) {
      this.bucketInfo = {
        bucketName: configuredBucketName,
        isDerived: false,
      };
      return Promise.resolve(this.bucketInfo);
    }
    return this.metadataServer.getProjectNumber()
      .then((projectNumber) => {
        // https://cloud.google.com/storage/docs/naming-buckets#requirements
        // Bucket names cannot exceed a certain limit. Trim overflowing characters.
        // Bucket names must also start and end with a number or letter.
        let computedBucketName =
          `${bucketPrefix}${projectNumber}`.substr(0, MAX_BUCKET_STRING_LENGTH);
        // Last character should always be a number, unless the bucket name is trimmed.
        if (!isLastCharLetterOrNumber(computedBucketName)) {
          // Last char is not a letter or number. Replace with 0.
          computedBucketName =
            computedBucketName.substr(0, computedBucketName.length - 1) + ALLOWED_LAST_CHAR;
        }
        this.bucketInfo = {
          bucketName: computedBucketName,
          isDerived: true,
          projectNumber,
        };
        return this.bucketInfo;
      });
  }

  /**
   * Returns the current UI config if found in GCS. If not, the default config is
   * returned instead.
   * @param accessToken The personal admin user OAuth access token.
   * @param hostname The hostname of the requesting app. This will be used as the authDomain field in UiConfig.
   * @return A promise that resolves with the UI config.
   */
  private getConfigForAdmin(
      accessToken: string,
      hostname: string,
      forwardedHostHeader?: string | string[]): Promise<UiConfig | null> {
    const fileName = CONFIG_FILE_NAME;
    // Required OAuth scope: https://www.googleapis.com/auth/devstorage.read_write
    const accessTokenManager = {
      getAccessToken: () => Promise.resolve(accessToken),
    };
    const cloudStorageHandler = new CloudStorageHandler(this.metadataServer, accessTokenManager);
    // Verify derived bucket ownership before reading config from GCS.
    return this.getBucketInfo()
      .then(({ bucketName, isDerived, projectNumber }) => {
        const readConfigPromise = isDerived ?
            cloudStorageHandler.verifyBucketOwnership(bucketName, projectNumber || '')
              .catch((error) => {
                throw sanitizeDerivedBucketBadRequestError(
                    error, bucketName, projectNumber, DEFAULT_ERROR_MESSAGE_ACCESS_DERIVED_BUCKET);
              })
              .then(() => {
                return cloudStorageHandler.readFile(bucketName, fileName);
              }) :
            cloudStorageHandler.readFile(bucketName, fileName);
        return readConfigPromise.catch((error) => {
          if (isNotFoundError(error)) {
            // Since we can't check permissions on a non-existent bucket or file,
            // check user can list buckets in this project.
            return cloudStorageHandler.listBuckets()
              .catch((listErr) => {
                throw sanitizeAdminForbiddenError(listErr);
              })
              .then(() => {
                // If not found, but user can list buckets, return default config.
                // Otherwise throw an error.
                return this.getDefaultConfig().then((defaultConfig) => {
                  return this.applyTrustedAuthDomain(defaultConfig, hostname, forwardedHostHeader);
                });
              });
          }
          throw sanitizeAdminForbiddenError(error);
        });
      });
  }

  /**
   * Saves the custom configuration to the expected GCS bucket.
   * @param accessToken The personal admin user OAuth access token.
   * @param customConfig The custom configuration JSON file to be saved.
   * @return A promise that resolves on successful saving.
   */
  private setConfigForAdmin(accessToken: string, customConfig: any): Promise<void> {
    const fileName = CONFIG_FILE_NAME;
    // Required OAuth scope: https://www.googleapis.com/auth/devstorage.read_write
    const accessTokenManager = {
      getAccessToken: () => Promise.resolve(accessToken),
    };
    const cloudStorageHandler = new CloudStorageHandler(this.metadataServer, accessTokenManager);
    // Verify derived bucket ownership before creating or writing; for explicit GCS_BUCKET_NAME,
    // write directly and only create the bucket if the bucket itself does not exist (HTTP 404).
    return this.getBucketInfo()
      .then(({ bucketName, isDerived, projectNumber }) => {
        const writeConfigPromise = isDerived ?
            cloudStorageHandler.verifyBucketOwnership(bucketName, projectNumber || '')
              .catch((error) => {
                if (isNotFoundError(error)) {
                  // Create bucket in this project.
                  return cloudStorageHandler.createBucket(bucketName)
                    .catch((createErr) => {
                      if (isConflictError(createErr)) {
                        // Concurrent saves may race on bucket creation (HTTP 409).
                        // Re-verify ownership before writing so a mid-flight squat fails closed.
                        return cloudStorageHandler.verifyBucketOwnership(
                            bucketName, projectNumber || '');
                      }
                      throw sanitizeDerivedBucketBadRequestError(
                          createErr, bucketName, projectNumber,
                          DEFAULT_ERROR_MESSAGE_CREATE_DERIVED_BUCKET);
                    });
                }
                throw sanitizeDerivedBucketBadRequestError(
                    error, bucketName, projectNumber, DEFAULT_ERROR_MESSAGE_ACCESS_DERIVED_BUCKET);
              })
              .then(() => {
                // Bucket exists and is verified owned by this project. Write config file.
                return cloudStorageHandler.writeFile(bucketName, fileName, customConfig);
              }) :
            cloudStorageHandler.writeFile(bucketName, fileName, customConfig)
              .catch((error) => {
                if (isNotFoundError(error)) {
                  // Bucket does not exist yet. Create it and retry writing config.json.
                  return cloudStorageHandler.createBucket(bucketName)
                    .then(() => cloudStorageHandler.writeFile(bucketName, fileName, customConfig));
                }
                throw error;
              });
        return writeConfigPromise.catch((error) => {
          throw sanitizeAdminForbiddenError(error);
        });
      });
  }

  /**
   * Handles the provided error response object.
   * @param res The express response object.
   * @param errorResponse The error response to return in the response.
   */
  private handleErrorResponse(
      res: express.Response,
      errorResponse: ErrorResponse) {
    res.status(errorResponse.error.code).json(errorResponse);
  }

  /**
   * Handles the provided error.
   * @param res The express response object.
   * @param error The associated error object.
   */
  private handleError(res: express.Response, error: Error) {
    if (error && (error as any).cloudCompliant) {
      this.handleErrorResponse(res, (error as any).rawResponse);
    } else {
      // Response with unknown error.
      this.handleErrorResponse(
          res,
          {
            error: {
              code: 500,
              status: 'UNKNOWN',
              message: error.message || 'Unknown server error.',
            },
          });
    }
  }
}
