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

import {AuthenticatedRequestHandler} from './authenticated-request-handler';
import {AccessTokenManager} from './token-manager';
import {ApplicationData} from './metadata-server';
import {addReadonlyGetter} from '../../common/index';

/** Interface defining the bucket related metadata as returned by server. */
interface Bucket {
  kind: string;
  selfLink: string;
  id: string;
  name: string;
  projectNumber: string;
  metageneration: string;
  location: string;
  storageClass: string;
  locationType: string;
  timeCreated: string;
  updated: string;
  iamConfiguration?: any;
}

/** Interface defining the server response when listing GCS buckets. */
interface BucketList {
  kind: string;
  items: Bucket[];
}

/** GCS create bucket endpoint. */
const GCS_CREATE_BUCKET_URL =
    'https://storage.googleapis.com/storage/v1/b?project={projectId}';
/** GCS read file endpoint. */
const GCS_READ_FILE_URL =
    'https://storage.googleapis.com/storage/v1/b/{bucketName}/o/{fileName}?alt=media';
/** GCS write file endpoint. */
const GCS_WRITE_FILE_URL =
    'https://storage.googleapis.com/upload/storage/v1/b/{bucketName}/o?uploadType=media&name={fileName}';
/** GCS list buckets permissions endpoint. */
const GCS_LIST_BUCKETS_URL = GCS_CREATE_BUCKET_URL;
/** GCS bucket metadata endpoint for verifying bucket project ownership. */
const GCS_BUCKET_METADATA_URL =
    'https://storage.googleapis.com/storage/v1/b/{bucketName}?fields=projectNumber';
/** Default error message to show when a GCS bucket cannot be created. */
export const DEFAULT_ERROR_MESSAGE_CREATE_BUCKET = 'Unable to create GCS bucket.';
/** Default error message to show when a GCS bucket file cannot be read. */
export const DEFAULT_ERROR_MESSAGE_READ_FILE = 'Unable to read GCS file.';
/** Default error message to show when a GCS bucket file cannot be written to. */
export const DEFAULT_ERROR_MESSAGE_WRITE_FILE = 'Unable to write to GCS file.';
/** Default error message to show when GCS buckets cannot be listed. */
export const DEFAULT_ERROR_MESSAGE_LIST_BUCKETS = 'Unable to list GCS buckets.';
/** Default error message to show when GCS bucket metadata cannot be read. */
export const DEFAULT_ERROR_MESSAGE_BUCKET_METADATA = 'Unable to read GCS bucket metadata.';
/** Error message returned when a derived GCS bucket is not owned by the expected project. */
export const DEFAULT_ERROR_MESSAGE_BUCKET_OWNERSHIP =
    'The default GCS configuration bucket is not owned by this project. ' +
    'Set GCS_BUCKET_NAME to a bucket owned by this project, or set UI_CONFIG with ' +
    'ALLOW_ADMIN=false to serve static configuration without GCS.';
/** Network request timeout duration. */
const TIMEOUT_DURATION = 10000;

/**
 * Creates a cloud-compliant 403 error indicating bucket project-ownership verification failed.
 * @return The ownership mismatch error.
 */
export function createBucketOwnershipError(): Error {
  const error = new Error(DEFAULT_ERROR_MESSAGE_BUCKET_OWNERSHIP);
  addReadonlyGetter(error, 'isBucketOwnershipError', true);
  addReadonlyGetter(error, 'cloudCompliant', true);
  addReadonlyGetter(error, 'statusCode', 403);
  addReadonlyGetter(error, 'rawResponse', {
    error: {
      code: 403,
      status: 'PERMISSION_DENIED',
      message: DEFAULT_ERROR_MESSAGE_BUCKET_OWNERSHIP,
    },
  });
  return error;
}

/**
 * Checks whether an error was raised by failed bucket project-ownership verification.
 * @param error The error to inspect.
 * @return Whether the error is a bucket ownership mismatch error.
 */
export function isBucketOwnershipError(error: any): boolean {
  return Boolean(error && error.isBucketOwnershipError === true);
}

/**
 * Utility used to make API calls to GCS. This supports the ability to create
 * storage backets, read and write to them.
 * OAuth scope required: https://www.googleapis.com/auth/devstorage.read_write
 */
export class CloudStorageHandler {
  private createBucketHandler: AuthenticatedRequestHandler;
  private readFileHandler: AuthenticatedRequestHandler;
  private writeFileHandler: AuthenticatedRequestHandler;
  private listBucketsHandler: AuthenticatedRequestHandler;
  private bucketMetadataHandler: AuthenticatedRequestHandler;
  /**
   * Instantiates a Cloud Storage API handler.
   * @param app The application data.
   * @param accessTokenManager The access token manager.
   */
  constructor(
      private readonly app: ApplicationData,
      private readonly accessTokenManager: AccessTokenManager) {
    this.createBucketHandler = new AuthenticatedRequestHandler({
      method: 'POST',
      url: GCS_CREATE_BUCKET_URL,
      timeout: TIMEOUT_DURATION,
    }, this.accessTokenManager, app.log.bind(app));
    this.readFileHandler = new AuthenticatedRequestHandler({
      method: 'GET',
      url: GCS_READ_FILE_URL,
      timeout: TIMEOUT_DURATION,
    }, this.accessTokenManager, app.log.bind(app));
    this.writeFileHandler = new AuthenticatedRequestHandler({
      method: 'POST',
      url: GCS_WRITE_FILE_URL,
      timeout: TIMEOUT_DURATION,
    }, this.accessTokenManager, app.log.bind(app));
    this.listBucketsHandler = new AuthenticatedRequestHandler({
      method: 'GET',
      url: GCS_LIST_BUCKETS_URL,
      timeout: TIMEOUT_DURATION,
    }, this.accessTokenManager, app.log.bind(app));
    this.bucketMetadataHandler = new AuthenticatedRequestHandler({
      method: 'GET',
      url: GCS_BUCKET_METADATA_URL,
      timeout: TIMEOUT_DURATION,
    }, this.accessTokenManager, app.log.bind(app));
  }

  /**
   * Verifies that the specified bucket belongs to the expected GCP project.
   * GCS bucket names are globally unique, so a predictably derived bucket name
   * may have been pre-created in an untrusted project. Fails closed if the
   * project number is missing, malformed, or does not match.
   * @param bucketName The name of the bucket to check.
   * @param expectedProjectNumber The numeric GCP project number expected to own the bucket.
   * @return A promise that resolves when ownership matches and rejects otherwise.
   */
  verifyBucketOwnership(bucketName: string, expectedProjectNumber: string): Promise<void> {
    const normalizedExpected = typeof expectedProjectNumber === 'string' ?
        expectedProjectNumber.trim() : '';
    if (typeof bucketName !== 'string' || !bucketName.trim() || !/^\d+$/.test(normalizedExpected)) {
      return Promise.reject(createBucketOwnershipError());
    }
    return this.bucketMetadataHandler.send({
      urlParams: {
        bucketName: encodeURIComponent(bucketName),
      },
    }, DEFAULT_ERROR_MESSAGE_BUCKET_METADATA).then((httpResponse) => {
      let metadata: any;
      if (typeof httpResponse.body === 'object' && httpResponse.body !== null) {
        metadata = httpResponse.body;
      } else if (typeof httpResponse.body === 'string') {
        try {
          metadata = JSON.parse(httpResponse.body);
        } catch (e) {
          this.app.log(`Unable to parse GCS bucket metadata for ${bucketName}.`);
          throw createBucketOwnershipError();
        }
      }
      const rawProjectNumber = metadata && metadata.projectNumber;
      const actualProjectNumber =
          (typeof rawProjectNumber === 'string' || typeof rawProjectNumber === 'number') ?
              String(rawProjectNumber).trim() : '';
      if (!/^\d+$/.test(actualProjectNumber) || actualProjectNumber !== normalizedExpected) {
        this.app.log(
            `GCS bucket ${bucketName} is owned by project ${actualProjectNumber || 'unknown'}, ` +
            `expected ${normalizedExpected}. Refusing to access bucket.`);
        throw createBucketOwnershipError();
      }
    });
  }

  /**
   * Creates a new bucket using the name provided.
   * @param bucketName The name of the bucket to be created.
   * @return A promise that resolves on successful creation.
   */
  createBucket(bucketName: string): Promise<void> {
    let urlParams: any;
    return this.app.getProjectId()
      .then((projectId) => {
        urlParams = {
          projectId,
        }
        return this.app.getZone();
      })
      .then((zone) => {
        return this.createBucketHandler.send({
          urlParams,
          body: {
            name: bucketName,
            location: zone.toUpperCase(),
            storageClass: 'STANDARD',
          },
        }, DEFAULT_ERROR_MESSAGE_CREATE_BUCKET);
      })
      .then((httpResponse) => {
        // Return nothing.
      });
  }

  /**
   * Reads a Cloud Storage bucket for a specified JSON file contents.
   * @param bucketName The name of the bucket where the file is located.
   * @param fileName The name of the file to be read.
   * @return A promise that resolves with the content of the file.
   */
  readFile(bucketName: string, fileName: string): Promise<any> {
    return this.readFileHandler.send({
      urlParams: {
        bucketName,
        fileName,
      },
    }, DEFAULT_ERROR_MESSAGE_READ_FILE).then((httpResponse) => {
      return typeof httpResponse.body === 'object' ?
          httpResponse.body : JSON.parse(httpResponse.body);
    });
  }

  /**
   * Writes to a Cloud Storage bucket file.
   * @param bucketName The name of the bucket where the file is located.
   * @param fileName The name of the file to write to.
   * @return A promise that resolves on successful write.
   */
  writeFile(bucketName: string, fileName: string, content: any): Promise<void> {
    return this.writeFileHandler.send({
      urlParams: {
        bucketName,
        fileName,
      },
      body: content,
    }, DEFAULT_ERROR_MESSAGE_WRITE_FILE).then((httpResponse) => {
      // Return nothing.
    });
  }

  /**
   * Returns a list of all GCS buckets.
   * When a user does not have permissions to list the buckets, the error is returned:
   * {
   *   error: {
   *     code: 403,
   *     message: 'EMAIL does not have storage.buckets.list access to project PROJECT_NUMBER.',
   *     errors: [
   *       {
   *         message: 'EMAIL does not have storage.buckets.list access to project PROJECT_NUMBER.',
   *         domain: 'global',
   *         reason: 'forbidden'
   *       }
   *     ]
   *   }
   * }
   * @return A promise that resolves with the listed buckets.
   */
  listBuckets(): Promise<BucketList> {
    return this.app.getProjectId()
      .then((projectId) => {
        return this.listBucketsHandler.send({
          urlParams: {
            projectId,
          },
        }, DEFAULT_ERROR_MESSAGE_LIST_BUCKETS);
      })
      .then((httpResponse) => {
        return typeof httpResponse.body === 'object' ?
          httpResponse.body : JSON.parse(httpResponse.body);
      });
  }
}
