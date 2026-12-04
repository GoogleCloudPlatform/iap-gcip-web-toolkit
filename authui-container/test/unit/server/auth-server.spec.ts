/*!
 * Copyright 2020 Google Inc.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *   http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import * as _ from 'lodash';
import * as chai from 'chai';
import * as sinonChai from 'sinon-chai';
import * as chaiAsPromised from 'chai-as-promised';
import * as proxy from 'http-proxy-middleware';
import request = require('supertest');
import * as templates from  '../../../server/templates';
import * as fs from 'fs';
import * as nock from 'nock';
import * as sinon from 'sinon';
import * as http from 'http';
import {
  AuthServer, AUTH_SERVER_SCOPES, HOSTED_UI_VERSION, MAX_BUCKET_STRING_LENGTH,
  ALLOWED_LAST_CHAR, BUCKET_WARNING_THROTTLE_MS, DEFAULT_ERROR_MESSAGE_ACCESS_DERIVED_BUCKET,
  DEFAULT_ERROR_MESSAGE_CREATE_DERIVED_BUCKET,
} from '../../../server/auth-server';
import express = require('express');
import * as storage from '../../../server/api/cloud-storage-handler';
import * as metadata from '../../../server/api/metadata-server';
import { ERROR_MAP, ErrorResponse } from '../../../server/utils/error';
import { addReadonlyGetter } from '../../../common/index';
import { deepCopy } from '../../../common/deep-copy';
import * as gcip from '../../../server/api/gcip-handler';
import * as iap from '../../../server/api/iap-settings-handler';
import {
  DefaultUiConfigBuilder,
} from '../../../common/config-builder';

chai.should();
chai.use(sinonChai);
chai.use(chaiAsPromised);

const expect = chai.expect;

/**
 * Generates the HttpServerRequestHandler error using the provided
 * expectedResponse.
 * @param expectedResponse The expected error response object.
 * @return The associated HttpServerRequestHandler generated error.
 */
function createError(expectedResponse: ErrorResponse) {
  const expectedError = new Error(expectedResponse.error.message);
  addReadonlyGetter(expectedError, 'cloudCompliant', true);
  addReadonlyGetter(expectedError, 'statusCode', expectedResponse.error.code);
  addReadonlyGetter(expectedError, 'rawResponse', expectedResponse);
  return expectedError;
}

/**
 * Asserts metadata server instance was passed to API handler as app data.
 * @param apiHandlerConstructor The API handler constructor spy.
 * @param metadataServerConstructor The metadata server constructor spy.
 */
function assertApiHandlerInitializedWithMetadataServer(
    apiHandlerConstructor: sinon.SinonSpy, metadataServerConstructor: sinon.SinonSpy) {
  expect(metadataServerConstructor).to.have.been.calledOnce;
  expect(apiHandlerConstructor.firstCall.args[0])
    .to.be.equal(metadataServerConstructor.firstCall.returnValue);
}

describe('AuthServer', () => {
  let metadataServerSpy: sinon.SinonSpy;
  let cloudStorageHandlerSpy: sinon.SinonSpy;
  let gcipHandlerSpy: sinon.SinonSpy;
  let iapSettingsHandlerSpy: sinon.SinonSpy;
  let fetchAuthSpy: sinon.SinonSpy;
  let stubs: sinon.SinonStub[] = [];
  let consoleStub: sinon.SinonStub;
  let getGcipConfigStub: sinon.SinonStub;
  let createProxyMiddlewareStub: sinon.SinonStub;

  const PROJECT_NUMBER = '1234567890';
  const PROJECT_ID = 'project-id';
  const API_KEY = 'API_KEY';
  const AUTH_SUBDOMAIN = 'AUTH_SUBDOMAIN';
  const HOST_NAME = 'gcip-iap-hosted-ui-xyz.uc.run.app';
  const K_CONFIGURATION = 'service123';
  let app: express.Application;
  let authServer: AuthServer;
  const previousKConfiguration = process.env.K_CONFIGURATION;
  const previousGCSBucketName = process.env.GCS_BUCKET_NAME;
  const previousUiConfig = process.env.UI_CONFIG;
  const previousAllowAdmin = process.env.ALLOW_ADMIN;
  const previousDebugConsole = process.env.DEBUG_CONSOLE;
  const METADATA_ACCESS_TOKEN = 'METADATA_ACCESS_TOKEN';
  const CONFIG = {
    apiKey: API_KEY,
    authDomain: `${AUTH_SUBDOMAIN}.firebaseapp.com`,
  };
  let proxyRequest: http.ClientRequest | undefined;

  beforeEach(async () =>  {
    process.env.K_CONFIGURATION = K_CONFIGURATION;
    delete process.env.GCS_BUCKET_NAME;
    delete process.env.UI_CONFIG;
    delete process.env.ALLOW_ADMIN;
    delete process.env.DEBUG_CONSOLE;
    app = express();
    metadataServerSpy = sinon.spy(metadata, 'MetadataServer');
    gcipHandlerSpy = sinon.spy(gcip, 'GcipHandler');
    cloudStorageHandlerSpy = sinon.spy(storage, 'CloudStorageHandler');
    iapSettingsHandlerSpy = sinon.spy(iap, 'IapSettingsHandler');
    fetchAuthSpy = sinon.spy(AuthServer.prototype, 'fetchAuthDomainProxyTarget' as any);
    consoleStub = sinon.stub(console, 'log');
    const getAccessToken = sinon.stub(metadata.MetadataServer.prototype, 'getAccessToken')
      .resolves(METADATA_ACCESS_TOKEN);
    stubs.push(getAccessToken);
    getGcipConfigStub = sinon.stub(gcip.GcipHandler.prototype, 'getGcipConfig')
      .resolves(CONFIG);
    stubs.push(getGcipConfigStub);
    const middleware = proxy.createProxyMiddleware({
      target: `https://${CONFIG.authDomain}`,
      changeOrigin: true,
      onProxyReq: (proxyReq, req, res) => {
        proxyRequest = proxyReq;
      }
    });
    createProxyMiddlewareStub = sinon.stub(proxy, 'createProxyMiddleware').returns(middleware);
    stubs.push(createProxyMiddlewareStub);
    authServer = new AuthServer(app);
    await fetchAuthSpy;
    return authServer.start();
  });

  afterEach(() => {
    // Restore environment variables modified in tests.
    process.env.K_CONFIGURATION = previousKConfiguration;
    process.env.GCS_BUCKET_NAME = previousGCSBucketName;
    process.env.UI_CONFIG = previousUiConfig;
    process.env.ALLOW_ADMIN = previousAllowAdmin;
    process.env.DEBUG_CONSOLE = previousDebugConsole;
    consoleStub.restore();
    metadataServerSpy.restore();
    gcipHandlerSpy.restore();
    iapSettingsHandlerSpy.restore();
    cloudStorageHandlerSpy.restore();
    fetchAuthSpy.restore();
    _.forEach(stubs, (stub) => stub.restore());
    stubs = [];
    nock.cleanAll();
    authServer.stop();
    proxyRequest = undefined;
  });

  describe('logging', () => {
    it('should only log version to console by default', () => {
      // Metadata server initialized with expected OAuth scopes.
      expect(metadataServerSpy).to.have.been.calledOnce
        .and.calledWith(AUTH_SERVER_SCOPES);
      expect(consoleStub).to.have.been.calledOnce
        .and.calledWith('Server started with version', HOSTED_UI_VERSION);
      // Get logger passed to metadataServer initializer.
      const logger = metadataServerSpy.getCall(0).args[1];
      logger('hello', 'world');
      // No data should be logged.
      expect(consoleStub).to.have.been.calledOnce;
    });

    it('should log data when DEBUG_CONSOLE is set', () => {
      // Restart server with DEBUG_CONSOLE variable enabled.
      metadataServerSpy.restore();
      authServer.stop();
      app = express();
      process.env.DEBUG_CONSOLE = '1';
      consoleStub.reset();
      authServer = new AuthServer(app);

      return authServer.start().then(() => {
        // Metadata server initialized with expected OAuth scopes.
        expect(metadataServerSpy).to.have.been.calledOnce
          .and.calledWith(AUTH_SERVER_SCOPES);
        // Get logger passed to metadataServer initializer.
        const logger = metadataServerSpy.getCall(0).args[1];
        logger('hello', 'world');
        logger('foo bar');
        // Data should be logged.
        expect(consoleStub).to.have.callCount(3);
        expect(consoleStub.firstCall).have.been.calledWith(
          'Server started with version', HOSTED_UI_VERSION);
        expect(consoleStub.secondCall).have.been.calledWith('hello', 'world');
        expect(consoleStub.thirdCall).have.been.calledWith('foo bar');
      });
    });
  });

  it('responds to /', () => {
    const logo = 'https://img.icons8.com/cotton/2x/cloud.png';
    const expectedResponse = templates.main({
      logo,
    });

    return request(authServer.server)
      .get('/')
      .expect('Content-Type', /html/)
      .expect(200)
      .then((response) => {
        expect(response.text).to.equal(expectedResponse);
      });
  });

  it('responds to /versionz', () => {
    return request(authServer.server)
      .get('/versionz')
      .expect('Content-Type', /html/)
      .expect(200)
      .then((response) => {
        expect(response.text).to.equal(HOSTED_UI_VERSION);
      });
  });

  it('responds to /authdomain-proxytarget', () => {
    return request(authServer.server)
      .get('/authdomain-proxytarget')
      .expect('Content-Type', /html/)
      .expect(200)
      .then(async (response) => {
        // One for initiate the end-point, one for GET /authdomain-proxytarget
        expect(fetchAuthSpy).to.have.been.calledTwice;
        expect(await fetchAuthSpy.firstCall.returnValue).to.equal(`https://${CONFIG.authDomain}`);
        expect(await fetchAuthSpy.secondCall.returnValue).to.equal(`https://${CONFIG.authDomain}`);
        expect(gcipHandlerSpy).to.have.been.calledOnce;
        expect(gcipHandlerSpy.getCall(0).args[1].getAccessToken())
          .to.eventually.equal(METADATA_ACCESS_TOKEN);
        // getGcipConfig called.
        expect(getGcipConfigStub).to.have.been.calledTwice;
        expect(response.text).to.equal(`https://${CONFIG.authDomain}`);
      });
  });

  describe('responds to /__/auth', () => {
    it('responds to /__/auth/handler', () => {
      return request(authServer.server)
        .get('/__/auth/handler')
        .then(() => {
          expect(proxyRequest?.getHeader('host')).to.equal(`${CONFIG.authDomain}`.toLowerCase());
        });
    });

    it('responds to /__/auth/iframe', () => {
      return request(authServer.server)
        .get('/__/auth/iframe')
        .then(() => {
          expect(proxyRequest?.getHeader('host')).to.equal(`${CONFIG.authDomain}`.toLowerCase());
        });
    });
  });

  describe('responds to /admin', () => {
    it('returns the expected 200 response', () => {
      return request(authServer.server)
        .get('/admin')
        .expect('Content-Type', /html/)
        .expect(200)
        .then((response) => {
          expect(response.text).to.contain(templates.admin({}));
        });
    });

    it('returns 404 when ALLOW_ADMIN environment variable is false', () => {
      // Restart server with ALLOW_ADMIN variable set to false.
      authServer.stop();
      app = express();
      process.env.ALLOW_ADMIN = 'false';
      authServer = new AuthServer(app);

      return authServer.start().then(() => {
        return request(authServer.server)
          .get('/admin')
          .expect('Content-Type', /html/)
          .expect(404);
      });
    });
  });

  describe('responds to /static', () => {
    const expectedContentTypeMap = {
      js: /javascript/,
      css: /css/,
      html: /html/,
      txt: /plain/,
    }
    // npm run bundle needs to be run to generate the static files.
    fs.readdirSync('public/').forEach((file) => {
      it(`should serve expected file /static/${file}`, () => {
        const components = file.split('.');
        const expectedContentType = expectedContentTypeMap[components[components.length - 1]];
        return request(authServer.server)
          .get(`/static/${file}`)
          .expect('Content-Type', expectedContentType)
          .expect(200);
      });
    });
  });

  describe('responds to /set_admin_config', () => {
    // Configuration to save.
    const config = {
      [API_KEY]: {
        authDomain: `${AUTH_SUBDOMAIN}.firebaseapp.com`,
        displayMode: 'optionFirst',
        selectTenantUiTitle: PROJECT_ID,
        selectTenantUiLogo: 'https://example.com/img/mylogo.png',
        tenants: {
          _ : {
            displayName: PROJECT_ID,
            iconUrl: 'https://www.gstatic.com/firebasejs/ui/2.0.0/images/auth/anonymous.png',
            logoUrl: 'https://img.icons8.com/cotton/2x/cloud.png',
            buttonColor: '#007bff',
            signInOptions: [
              'password',
              'phone',
              'facebook.com',
              {
                provider: 'saml.provider1',
                providerName: 'SAMLProvider1',
              },
              {
                provider: 'oidc.provider1',
                providerName: 'OIDCProvider1',
              },
            ],
          },
        },
      },
    };

    it('returns 404 when ALLOW_ADMIN environment variable is false', () => {
      const personalAccessToken = 'PERSONAL_ACCESS_TOKEN';
      // Restart server with ALLOW_ADMIN variable set to false.
      authServer.stop();
      app = express();
      process.env.ALLOW_ADMIN = 'false';
      authServer = new AuthServer(app);

      return authServer.start().then(() => {
        return request(authServer.server)
          .post('/set_admin_config')
          .send(config)
          .set({'Authorization': `Bearer ${personalAccessToken}`})
          .expect('Content-Type', /html/)
          .expect(404);
      });
    });

    it('creates bucket if verifyBucketOwnership 404s', () => {
      // HTTP status code alone should be sufficient to inform that the bucket is not found.
      const notFoundError = {
        statusCode: 404,
        message: 'Unexpected message',
      };
      const expectedResponse = {
        status: 200,
        message: 'Changes successfully saved.',
      };
      const personalAccessToken = 'PERSONAL_ACCESS_TOKEN';
      const fileName = 'config.json';
      const bucketName = `gcip-iap-bucket-${K_CONFIGURATION}-${PROJECT_NUMBER}`;
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      // Verify Storage bucket ownership.
      const verifyBucketOwnershipStub =
        sinon.stub(storage.CloudStorageHandler.prototype, 'verifyBucketOwnership')
          .rejects(notFoundError);
      stubs.push(verifyBucketOwnershipStub);
      const readFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'readFile');
      stubs.push(readFileStub);
      // Create Storage bucket.
      const createBucketStub = sinon.stub(storage.CloudStorageHandler.prototype, 'createBucket')
        .resolves();
      stubs.push(createBucketStub);
      // Save Storage bucket.
      const writeFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'writeFile')
        .resolves();
      stubs.push(writeFileStub);

      return request(authServer.server)
        .post('/set_admin_config')
        .send(config)
        .set({'Authorization': `Bearer ${personalAccessToken}`, 'Host': HOST_NAME})
        .expect('Content-Type', /json/)
        .expect(200)
        .then((response) => {
          // Confirm API handlers initialized with MetadataServer.
          // This confirms that API handlers will log operations using MetadataServer#log.
          assertApiHandlerInitializedWithMetadataServer(cloudStorageHandlerSpy, metadataServerSpy);
          // CloudStorageHandler initialized with expected OAuth access token.
          expect(cloudStorageHandlerSpy).to.have.been.calledOnce;
          expect(cloudStorageHandlerSpy.getCall(0).args[1].getAccessToken())
            .to.eventually.equal(personalAccessToken);
          // Metadata server initialized with expected OAuth scopes.
          expect(metadataServerSpy).to.have.been.calledOnce
            .and.calledWith(AUTH_SERVER_SCOPES);
          // verifyBucketOwnership first called.
          expect(verifyBucketOwnershipStub).to.have.been.calledOnce
            .and.calledWith(bucketName, PROJECT_NUMBER);
          expect(readFileStub).to.not.have.been.called;
          // Bucket should be created next.
          expect(createBucketStub).to.have.been.calledOnce.and.calledWith(bucketName)
            .and.calledAfter(verifyBucketOwnershipStub);
          // writeFile should be called last.
          expect(writeFileStub).to.have.been.calledOnce.and.calledWith(bucketName, fileName, config)
            .and.calledAfter(createBucketStub);
          expect(response.text).to.equal(JSON.stringify(expectedResponse));
        });
    });

    it('creates bucket if not already created', () => {
      const notFoundError = new Error('Not found');
      const expectedResponse = {
        status: 200,
        message: 'Changes successfully saved.',
      };
      const personalAccessToken = 'PERSONAL_ACCESS_TOKEN';
      const fileName = 'config.json';
      const bucketName = `gcip-iap-bucket-${K_CONFIGURATION}-${PROJECT_NUMBER}`;
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      // Verify Storage bucket ownership.
      const verifyBucketOwnershipStub =
        sinon.stub(storage.CloudStorageHandler.prototype, 'verifyBucketOwnership')
          .rejects(notFoundError);
      stubs.push(verifyBucketOwnershipStub);
      // Create Storage bucket.
      const createBucketStub = sinon.stub(storage.CloudStorageHandler.prototype, 'createBucket')
        .resolves();
      stubs.push(createBucketStub);
      // Save Storage bucket.
      const writeFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'writeFile')
        .resolves();
      stubs.push(writeFileStub);

      return request(authServer.server)
        .post('/set_admin_config')
        .send(config)
        .set({'Authorization': `Bearer ${personalAccessToken}`})
        .expect('Content-Type', /json/)
        .expect(200)
        .then((response) => {
          // Confirm API handlers initialized with MetadataServer.
          // This confirms that API handlers will log operations using MetadataServer#log.
          assertApiHandlerInitializedWithMetadataServer(cloudStorageHandlerSpy, metadataServerSpy);
          // CloudStorageHandler initialized with expected OAuth access token.
          expect(cloudStorageHandlerSpy).to.have.been.calledOnce;
          expect(cloudStorageHandlerSpy.getCall(0).args[1].getAccessToken())
            .to.eventually.equal(personalAccessToken);
          // Metadata server initialized with expected OAuth scopes.
          expect(metadataServerSpy).to.have.been.calledOnce
            .and.calledWith(AUTH_SERVER_SCOPES);
          // verifyBucketOwnership first called.
          expect(verifyBucketOwnershipStub).to.have.been.calledOnce
            .and.calledWith(bucketName, PROJECT_NUMBER);
          // Bucket should be created next.
          expect(createBucketStub).to.have.been.calledOnce.and.calledWith(bucketName)
            .and.calledAfter(verifyBucketOwnershipStub);
          // writeFile should be called last.
          expect(writeFileStub).to.have.been.calledOnce.and.calledWith(bucketName, fileName, config)
            .and.calledAfter(createBucketStub);
          expect(response.text).to.equal(JSON.stringify(expectedResponse));
        });
    });

    it('trims bucket name to allowed limit on creation', () => {
      // Simulate long service name used (62 chars). The generated bucket name will get trimmed as
      // a maximum of 63 characters are allowed.
      process.env.K_CONFIGURATION =
        'abcdefghijklmnopqrstuvwxyz0123456789abcdefghijklmnopqrstuvwxyz';
      // The expected bucket name will be trimmed to not exceed the maximum allowed number
      // of characters.
      const expectedBucketName = `gcip-iap-bucket-${process.env.K_CONFIGURATION}-${PROJECT_NUMBER}`
        .substr(0, MAX_BUCKET_STRING_LENGTH);
      const notFoundError = new Error('Not found');
      const expectedResponse = {
        status: 200,
        message: 'Changes successfully saved.',
      };
      const personalAccessToken = 'PERSONAL_ACCESS_TOKEN';
      const fileName = 'config.json';
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      // Verify Storage bucket ownership.
      const verifyBucketOwnershipStub =
        sinon.stub(storage.CloudStorageHandler.prototype, 'verifyBucketOwnership')
          .rejects(notFoundError);
      stubs.push(verifyBucketOwnershipStub);
      // Create Storage bucket.
      const createBucketStub = sinon.stub(storage.CloudStorageHandler.prototype, 'createBucket')
        .resolves();
      stubs.push(createBucketStub);
      // Save Storage bucket.
      const writeFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'writeFile')
        .resolves();
      stubs.push(writeFileStub);

      return request(authServer.server)
        .post('/set_admin_config')
        .send(config)
        .set({'Authorization': `Bearer ${personalAccessToken}`})
        .expect('Content-Type', /json/)
        .expect(200)
        .then((response) => {
          // Confirm API handlers initialized with MetadataServer.
          // This confirms that API handlers will log operations using MetadataServer#log.
          assertApiHandlerInitializedWithMetadataServer(cloudStorageHandlerSpy, metadataServerSpy);
          // CloudStorageHandler initialized with expected OAuth access token.
          expect(cloudStorageHandlerSpy).to.have.been.calledOnce;
          expect(cloudStorageHandlerSpy.getCall(0).args[1].getAccessToken())
            .to.eventually.equal(personalAccessToken);
          // Metadata server initialized with expected OAuth scopes.
          expect(metadataServerSpy).to.have.been.calledOnce
            .and.calledWith(AUTH_SERVER_SCOPES);
          // verifyBucketOwnership first called.
          expect(verifyBucketOwnershipStub).to.have.been.calledOnce
            .and.calledWith(expectedBucketName, PROJECT_NUMBER);
          // Bucket should be created next.
          expect(createBucketStub).to.have.been.calledOnce.and.calledWith(expectedBucketName)
            .and.calledAfter(verifyBucketOwnershipStub);
          // writeFile should be called last.
          expect(writeFileStub).to.have.been.calledOnce.and
            .calledWith(expectedBucketName, fileName, config).and.calledAfter(createBucketStub);
          expect(response.text).to.equal(JSON.stringify(expectedResponse));
        });
    });

    it('substitutes invalid character in trimmed bucket name', () => {
      // Simulate long service name. The last char at 63 mark will be replaced with 0.
      const numberOfRepeatedChars = MAX_BUCKET_STRING_LENGTH - 'gcip-iap-bucket-'.length - 1;
      process.env.K_CONFIGURATION = 'a'.repeat(numberOfRepeatedChars) + '-bc';
      // The expected bucket name will be trimmed to not exceed the maximum allowed number
      // of characters. The last invalid char will be replaced with an allowed char.
      const expectedBucketName =
        `gcip-iap-bucket-${'a'.repeat(numberOfRepeatedChars)}${ALLOWED_LAST_CHAR}`;
      const notFoundError = new Error('Not found');
      const expectedResponse = {
        status: 200,
        message: 'Changes successfully saved.',
      };
      const personalAccessToken = 'PERSONAL_ACCESS_TOKEN';
      const fileName = 'config.json';
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      // Verify Storage bucket ownership.
      const verifyBucketOwnershipStub =
        sinon.stub(storage.CloudStorageHandler.prototype, 'verifyBucketOwnership')
          .rejects(notFoundError);
      stubs.push(verifyBucketOwnershipStub);
      // Create Storage bucket.
      const createBucketStub = sinon.stub(storage.CloudStorageHandler.prototype, 'createBucket')
        .resolves();
      stubs.push(createBucketStub);
      // Save Storage bucket.
      const writeFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'writeFile')
        .resolves();
      stubs.push(writeFileStub);

      return request(authServer.server)
        .post('/set_admin_config')
        .send(config)
        .set({'Authorization': `Bearer ${personalAccessToken}`})
        .expect('Content-Type', /json/)
        .expect(200)
        .then((response) => {
          // Confirm API handlers initialized with MetadataServer.
          // This confirms that API handlers will log operations using MetadataServer#log.
          assertApiHandlerInitializedWithMetadataServer(cloudStorageHandlerSpy, metadataServerSpy);
          // CloudStorageHandler initialized with expected OAuth access token.
          expect(cloudStorageHandlerSpy).to.have.been.calledOnce;
          expect(cloudStorageHandlerSpy.getCall(0).args[1].getAccessToken())
            .to.eventually.equal(personalAccessToken);
          // Metadata server initialized with expected OAuth scopes.
          expect(metadataServerSpy).to.have.been.calledOnce
            .and.calledWith(AUTH_SERVER_SCOPES);
          // verifyBucketOwnership first called.
          expect(verifyBucketOwnershipStub).to.have.been.calledOnce
            .and.calledWith(expectedBucketName, PROJECT_NUMBER);
          // Bucket should be created next.
          expect(createBucketStub).to.have.been.calledOnce.and.calledWith(expectedBucketName)
            .and.calledAfter(verifyBucketOwnershipStub);
          // writeFile should be called last.
          expect(writeFileStub).to.have.been.calledOnce.and
            .calledWith(expectedBucketName, fileName, config).and.calledAfter(createBucketStub);
          expect(response.text).to.equal(JSON.stringify(expectedResponse));
        });
    });

    it('skips bucket creation if already created', () => {
      const expectedResponse = {
        status: 200,
        message: 'Changes successfully saved.',
      };
      const personalAccessToken = 'PERSONAL_ACCESS_TOKEN';
      const fileName = 'config.json';
      const bucketName = `gcip-iap-bucket-${K_CONFIGURATION}-${PROJECT_NUMBER}`;
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      // Verify Storage bucket ownership. Simulate owned bucket already created.
      const verifyBucketOwnershipStub =
        sinon.stub(storage.CloudStorageHandler.prototype, 'verifyBucketOwnership')
          .resolves();
      stubs.push(verifyBucketOwnershipStub);
      const readFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'readFile');
      stubs.push(readFileStub);
      // Create Storage bucket.
      const createBucketStub = sinon.stub(storage.CloudStorageHandler.prototype, 'createBucket')
        .resolves();
      stubs.push(createBucketStub);
      // Save Storage bucket.
      const writeFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'writeFile')
        .resolves();
      stubs.push(writeFileStub);

      return request(authServer.server)
        .post('/set_admin_config')
        .send(config)
        .set({'Authorization': `Bearer ${personalAccessToken}`})
        .expect('Content-Type', /json/)
        .expect(200)
        .then((response) => {
          // Confirm API handlers initialized with MetadataServer.
          // This confirms that API handlers will log operations using MetadataServer#log.
          assertApiHandlerInitializedWithMetadataServer(cloudStorageHandlerSpy, metadataServerSpy);
          // CloudStorageHandler initialized with expected OAuth access token.
          expect(cloudStorageHandlerSpy).to.have.been.calledOnce;
          expect(cloudStorageHandlerSpy.getCall(0).args[1].getAccessToken())
            .to.eventually.equal(personalAccessToken);
          // Metadata server initialized with expected OAuth scopes.
          expect(metadataServerSpy).to.have.been.calledOnce
            .and.calledWith(AUTH_SERVER_SCOPES);
          // verifyBucketOwnership first called.
          expect(verifyBucketOwnershipStub).to.have.been.calledOnce
            .and.calledWith(bucketName, PROJECT_NUMBER);
          expect(readFileStub).to.not.have.been.called;
          // createBucket should not be called.
          expect(createBucketStub).to.not.have.been.called;
          // writeFile should be called last.
          expect(writeFileStub).to.have.been.calledOnce.and.calledWith(bucketName, fileName, config)
            .and.calledAfter(verifyBucketOwnershipStub);
          expect(response.text).to.equal(JSON.stringify(expectedResponse));
        });
    });

    it('saves directly to GCS_BUCKET_NAME environment variable when bucket already exists (including empty)', () => {
      process.env.GCS_BUCKET_NAME = '  custom-bucket-name \n';
      const expectedResponse = {
        status: 200,
        message: 'Changes successfully saved.',
      };
      const personalAccessToken = 'PERSONAL_ACCESS_TOKEN';
      const fileName = 'config.json';
      // Trimmed environment variable should be used for the bucket name.
      const bucketName = 'custom-bucket-name';
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      const verifyBucketOwnershipStub =
        sinon.stub(storage.CloudStorageHandler.prototype, 'verifyBucketOwnership');
      stubs.push(verifyBucketOwnershipStub);
      const readFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'readFile');
      stubs.push(readFileStub);
      const createBucketStub = sinon.stub(storage.CloudStorageHandler.prototype, 'createBucket')
        .resolves();
      stubs.push(createBucketStub);
      const writeFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'writeFile')
        .resolves();
      stubs.push(writeFileStub);

      return request(authServer.server)
        .post('/set_admin_config')
        .send(config)
        .set({'Authorization': `Bearer ${personalAccessToken}`})
        .expect('Content-Type', /json/)
        .expect(200)
        .then((response) => {
          // Confirm API handlers initialized with MetadataServer.
          // This confirms that API handlers will log operations using MetadataServer#log.
          assertApiHandlerInitializedWithMetadataServer(cloudStorageHandlerSpy, metadataServerSpy);
          // CloudStorageHandler initialized with expected OAuth access token.
          expect(cloudStorageHandlerSpy).to.have.been.calledOnce;
          expect(cloudStorageHandlerSpy.getCall(0).args[1].getAccessToken())
            .to.eventually.equal(personalAccessToken);
          // Metadata server initialized with expected OAuth scopes.
          expect(metadataServerSpy).to.have.been.calledOnce
            .and.calledWith(AUTH_SERVER_SCOPES);
          // Explicit GCS_BUCKET_NAME skips derived-bucket ownership check and writes directly.
          expect(verifyBucketOwnershipStub).to.not.have.been.called;
          expect(readFileStub).to.not.have.been.called;
          expect(createBucketStub).to.not.have.been.called;
          expect(writeFileStub).to.have.been.calledOnce.and.calledWith(bucketName, fileName, config);
          expect(response.text).to.equal(JSON.stringify(expectedResponse));
        });
    });

    it('creates GCS_BUCKET_NAME bucket on 404, retries writeFile, and fails without retry on 409', () => {
      process.env.GCS_BUCKET_NAME = 'custom-bucket-name';
      const notFoundError = createError({
        error: {
          code: 404,
          message: 'Not Found',
        },
      });
      const conflictResponse = {
        error: {
          code: 409,
          status: 'ALREADY_EXISTS',
          message: 'Sorry, that bucket name is not available.',
        },
      };
      const conflictError = createError(conflictResponse);
      const expectedResponse = {
        status: 200,
        message: 'Changes successfully saved.',
      };
      const personalAccessToken = 'PERSONAL_ACCESS_TOKEN';
      const fileName = 'config.json';
      const bucketName = 'custom-bucket-name';
      const verifyBucketOwnershipStub =
        sinon.stub(storage.CloudStorageHandler.prototype, 'verifyBucketOwnership');
      stubs.push(verifyBucketOwnershipStub);
      const readFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'readFile');
      stubs.push(readFileStub);
      const createBucketStub = sinon.stub(storage.CloudStorageHandler.prototype, 'createBucket');
      createBucketStub.onCall(0).resolves();
      createBucketStub.onCall(1).rejects(conflictError);
      stubs.push(createBucketStub);
      const writeFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'writeFile');
      writeFileStub.onCall(0).rejects(notFoundError);
      writeFileStub.onCall(1).resolves();
      writeFileStub.onCall(2).rejects(notFoundError);
      stubs.push(writeFileStub);

      return request(authServer.server)
        .post('/set_admin_config')
        .send(config)
        .set({'Authorization': `Bearer ${personalAccessToken}`})
        .expect('Content-Type', /json/)
        .expect(200)
        .then((response) => {
          expect(verifyBucketOwnershipStub).to.not.have.been.called;
          expect(readFileStub).to.not.have.been.called;
          expect(createBucketStub).to.have.been.calledOnce.and.calledWith(bucketName);
          expect(writeFileStub).to.have.been.calledTwice;
          expect(writeFileStub.firstCall).to.have.been.calledWith(bucketName, fileName, config);
          expect(writeFileStub.secondCall).to.have.been.calledWith(bucketName, fileName, config);
          expect(createBucketStub.firstCall).to.have.been.calledAfter(writeFileStub.firstCall);
          expect(writeFileStub.secondCall).to.have.been.calledAfter(createBucketStub.firstCall);
          expect(response.text).to.equal(JSON.stringify(expectedResponse));

          // If createBucket fails with 409 for explicit GCS_BUCKET_NAME, fail without retrying writeFile.
          return request(authServer.server)
            .post('/set_admin_config')
            .send(config)
            .set({'Authorization': `Bearer ${personalAccessToken}`})
            .expect('Content-Type', /json/)
            .expect(409);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(conflictResponse);
          expect(createBucketStub).to.have.been.calledTwice;
          expect(writeFileStub).to.have.been.calledThrice;
        });
    });

    it('sanitizes 403 and preserves 401 errors on explicit GCS_BUCKET_NAME without unnecessary createBucket', () => {
      process.env.GCS_BUCKET_NAME = 'custom-bucket-name';
      const personalAccessToken = 'PERSONAL_ACCESS_TOKEN';
      const writeForbiddenError = createError({
        error: {
          code: 403,
          message: `user@example.com does not have storage.objects.create access in project ${PROJECT_NUMBER}.`,
        },
      });
      const notFoundError = createError({
        error: {
          code: 404,
          message: 'Not Found',
        },
      });
      const createForbiddenError = createError({
        error: {
          code: 403,
          message: `user@example.com does not have storage.buckets.create access to project ${PROJECT_NUMBER}.`,
        },
      });
      const unauthenticatedResponse = {
        error: {
          code: 401,
          message: 'Invalid Credentials',
        },
      };
      const unauthenticatedError = createError(unauthenticatedResponse);
      const verifyBucketOwnershipStub =
        sinon.stub(storage.CloudStorageHandler.prototype, 'verifyBucketOwnership');
      stubs.push(verifyBucketOwnershipStub);
      const createBucketStub = sinon.stub(storage.CloudStorageHandler.prototype, 'createBucket');
      createBucketStub.onCall(0).rejects(createForbiddenError);
      createBucketStub.onCall(1).rejects(unauthenticatedError);
      stubs.push(createBucketStub);
      const writeFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'writeFile');
      writeFileStub.onCall(0).rejects(writeForbiddenError);
      writeFileStub.onCall(1).rejects(notFoundError);
      writeFileStub.onCall(2).rejects(unauthenticatedError);
      writeFileStub.onCall(3).rejects(notFoundError);
      stubs.push(writeFileStub);

      // 1. Non-404 (403) from writeFile -> skips createBucket, sanitizes 403 without PROJECT_NUMBER.
      return request(authServer.server)
        .post('/set_admin_config')
        .send(config)
        .set({'Authorization': `Bearer ${personalAccessToken}`})
        .expect('Content-Type', /json/)
        .expect(403)
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(ERROR_MAP.PERMISSION_DENIED);
          expect(response.text).to.not.contain(PROJECT_NUMBER);
          expect(verifyBucketOwnershipStub).to.not.have.been.called;
          expect(createBucketStub).to.not.have.been.called;
          expect(writeFileStub).to.have.been.calledOnce;

          // 2. 404 from writeFile -> createBucket 403 -> sanitizes 403 without PROJECT_NUMBER or retry writeFile.
          return request(authServer.server)
            .post('/set_admin_config')
            .send(config)
            .set({'Authorization': `Bearer ${personalAccessToken}`})
            .expect('Content-Type', /json/)
            .expect(403);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(ERROR_MAP.PERMISSION_DENIED);
          expect(response.text).to.not.contain(PROJECT_NUMBER);
          expect(createBucketStub).to.have.been.calledOnce;
          expect(writeFileStub).to.have.been.calledTwice;

          // 3. 401 from writeFile -> skips createBucket, preserves unmodified 401 Invalid Credentials.
          return request(authServer.server)
            .post('/set_admin_config')
            .send(config)
            .set({'Authorization': `Bearer ${personalAccessToken}`})
            .expect('Content-Type', /json/)
            .expect(401);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(unauthenticatedResponse);
          expect(createBucketStub).to.have.been.calledOnce;
          expect(writeFileStub).to.have.been.calledThrice;

          // 4. 404 from writeFile -> createBucket 401 -> preserves unmodified 401 without retrying writeFile.
          return request(authServer.server)
            .post('/set_admin_config')
            .send(config)
            .set({'Authorization': `Bearer ${personalAccessToken}`})
            .expect('Content-Type', /json/)
            .expect(401);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(unauthenticatedResponse);
          expect(createBucketStub).to.have.been.calledTwice;
          expect(writeFileStub).to.have.callCount(4);
        });
    });

    it('returns expected error if access token is missing', () => {
      // Simulate request with no authorization header.
      return request(authServer.server)
        .post('/set_admin_config')
        .send(config)
        .expect('Content-Type', /json/)
        .expect(401)
        .then((response) => {
          expect(response.text).to.equal(JSON.stringify(ERROR_MAP.UNAUTHENTICATED));
        });
    });

    it('returns expected error if config is missing', () => {
      const personalAccessToken = 'PERSONAL_ACCESS_TOKEN';

      // Simulate request with no body.
      return request(authServer.server)
        .post('/set_admin_config')
        .set({'Authorization': `Bearer ${personalAccessToken}`})
        .expect('Content-Type', /json/)
        .expect(400)
        .then((response) => {
          expect(response.text).to.equal(JSON.stringify(ERROR_MAP.INVALID_ARGUMENT));
        });
    });

    it('returns expected error if project number is not determined', () => {
      const expectedError = new Error('Project number not determined');
      const expectedResponse = {
        error: {
          code: 500,
          status: 'UNKNOWN',
          message: 'Project number not determined',
        },
      };
      const personalAccessToken = 'PERSONAL_ACCESS_TOKEN';
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .rejects(expectedError);
      stubs.push(getProjectNumberStub);

      return request(authServer.server)
        .post('/set_admin_config')
        .send(config)
        .set({'Authorization': `Bearer ${personalAccessToken}`})
        .expect('Content-Type', /json/)
        .expect(500)
        .then((response) => {
          expect(response.text).to.equal(JSON.stringify(expectedResponse));
        });
    });

    it('returns expected error when invalid configuration is provided', () => {
      // Simulate invalid configuration provided.
      const invalidConfig = deepCopy(config);
      (invalidConfig[API_KEY].tenants._.signInOptions[3] as any).iconUrl = 'javascript:doEvil()';
      const expectedResponse = {
        error: {
          code: 400,
          status: 'INVALID_ARGUMENT',
          message: `"${API_KEY}.tenants._.signInOptions[].iconUrl" should be a valid HTTPS URL.`,
        },
      };
      const personalAccessToken = 'PERSONAL_ACCESS_TOKEN';

      return request(authServer.server)
        .post('/set_admin_config')
        .send(invalidConfig)
        .set({'Authorization': `Bearer ${personalAccessToken}`})
        .expect('Content-Type', /json/)
        .expect(400)
        .then((response) => {
          expect(response.text).to.equal(JSON.stringify(expectedResponse));
        });
    });

    it('returns expected error if underlying operation fails with non-cloud compliant error', () => {
      const expectedError = new Error('unexpected error');
      const expectedResponse = {
        error: {
          code: 500,
          status: 'UNKNOWN',
          message: 'unexpected error',
        },
      };
      const personalAccessToken = 'PERSONAL_ACCESS_TOKEN';
      const bucketName = `gcip-iap-bucket-${K_CONFIGURATION}-${PROJECT_NUMBER}`;
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      // Verify Storage bucket ownership.
      const verifyBucketOwnershipStub =
        sinon.stub(storage.CloudStorageHandler.prototype, 'verifyBucketOwnership')
          .rejects(expectedError);
      stubs.push(verifyBucketOwnershipStub);
      // Create Storage bucket.
      const createBucketStub = sinon.stub(storage.CloudStorageHandler.prototype, 'createBucket');
      stubs.push(createBucketStub);
      // Save Storage bucket.
      const writeFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'writeFile');
      stubs.push(writeFileStub);

      return request(authServer.server)
        .post('/set_admin_config')
        .send(config)
        .set({'Authorization': `Bearer ${personalAccessToken}`})
        .expect('Content-Type', /json/)
        .expect(500)
        .then((response) => {
          // Confirm API handlers initialized with MetadataServer.
          // This confirms that API handlers will log operations using MetadataServer#log.
          assertApiHandlerInitializedWithMetadataServer(cloudStorageHandlerSpy, metadataServerSpy);
          // CloudStorageHandler initialized with expected OAuth access token.
          expect(cloudStorageHandlerSpy).to.have.been.calledOnce;
          expect(cloudStorageHandlerSpy.getCall(0).args[1].getAccessToken())
            .to.eventually.equal(personalAccessToken);
          // Metadata server initialized with expected OAuth scopes.
          expect(metadataServerSpy).to.have.been.calledOnce
            .and.calledWith(AUTH_SERVER_SCOPES);
          // verifyBucketOwnership first called.
          expect(verifyBucketOwnershipStub).to.have.been.calledOnce
            .and.calledWith(bucketName, PROJECT_NUMBER);
          // Bucket should not be created.
          expect(createBucketStub).to.not.have.been.called;
          // writeFile should not be called.
          expect(writeFileStub).to.not.have.been.called;
          expect(response.text).to.equal(JSON.stringify(expectedResponse));
        });
    });

    it('returns expected error if underlying operation fails with cloud compliant error', () => {
      const expectedResponse = {
        error: {
          code: 400,
          status: 'INVALID_ARGUMENT',
          message: 'Some error occurred',
        },
      };
      const expectedError = createError(expectedResponse);
      const personalAccessToken = 'PERSONAL_ACCESS_TOKEN';
      const bucketName = `gcip-iap-bucket-${K_CONFIGURATION}-${PROJECT_NUMBER}`;
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      // Verify Storage bucket ownership.
      const verifyBucketOwnershipStub =
        sinon.stub(storage.CloudStorageHandler.prototype, 'verifyBucketOwnership')
          .rejects(expectedError);
      stubs.push(verifyBucketOwnershipStub);
      // Create Storage bucket.
      const createBucketStub = sinon.stub(storage.CloudStorageHandler.prototype, 'createBucket');
      stubs.push(createBucketStub);
      // Save Storage bucket.
      const writeFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'writeFile');
      stubs.push(writeFileStub);

      return request(authServer.server)
        .post('/set_admin_config')
        .send(config)
        .set({'Authorization': `Bearer ${personalAccessToken}`})
        .expect('Content-Type', /json/)
        .expect(400)
        .then((response) => {
          // Confirm API handlers initialized with MetadataServer.
          // This confirms that API handlers will log operations using MetadataServer#log.
          assertApiHandlerInitializedWithMetadataServer(cloudStorageHandlerSpy, metadataServerSpy);
          // CloudStorageHandler initialized with expected OAuth access token.
          expect(cloudStorageHandlerSpy).to.have.been.calledOnce;
          expect(cloudStorageHandlerSpy.getCall(0).args[1].getAccessToken())
            .to.eventually.equal(personalAccessToken);
          // Metadata server initialized with expected OAuth scopes.
          expect(metadataServerSpy).to.have.been.calledOnce
            .and.calledWith(AUTH_SERVER_SCOPES);
          // verifyBucketOwnership first called.
          expect(verifyBucketOwnershipStub).to.have.been.calledOnce
            .and.calledWith(bucketName, PROJECT_NUMBER);
          // Bucket should not be created.
          expect(createBucketStub).to.not.have.been.called;
          // writeFile should not be called.
          expect(writeFileStub).to.not.have.been.called;
          expect(response.text).to.equal(JSON.stringify(expectedResponse));
        });
    });

    it('returns expected error if write operation fails', () => {
      const expectedResponse = {
        error: {
          code: 400,
          status: 'INVALID_ARGUMENT',
          message: 'Some error occurred',
        },
      };
      const expectedError = createError(expectedResponse);
      const personalAccessToken = 'PERSONAL_ACCESS_TOKEN';
      const bucketName = `gcip-iap-bucket-${K_CONFIGURATION}-${PROJECT_NUMBER}`;
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      // Verify Storage bucket ownership.
      const verifyBucketOwnershipStub =
        sinon.stub(storage.CloudStorageHandler.prototype, 'verifyBucketOwnership')
          .resolves();
      stubs.push(verifyBucketOwnershipStub);
      // Save Storage bucket.
      const writeFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'writeFile')
        .rejects(expectedError);
      stubs.push(writeFileStub);

      return request(authServer.server)
        .post('/set_admin_config')
        .send(config)
        .set({'Authorization': `Bearer ${personalAccessToken}`})
        .expect('Content-Type', /json/)
        .expect(400)
        .then((response) => {
          // Confirm API handlers initialized with MetadataServer.
          // This confirms that API handlers will log operations using MetadataServer#log.
          assertApiHandlerInitializedWithMetadataServer(cloudStorageHandlerSpy, metadataServerSpy);
          // CloudStorageHandler initialized with expected OAuth access token.
          expect(cloudStorageHandlerSpy).to.have.been.calledOnce;
          expect(cloudStorageHandlerSpy.getCall(0).args[1].getAccessToken())
            .to.eventually.equal(personalAccessToken);
          // Metadata server initialized with expected OAuth scopes.
          expect(metadataServerSpy).to.have.been.calledOnce
            .and.calledWith(AUTH_SERVER_SCOPES);
          // verifyBucketOwnership first called.
          expect(verifyBucketOwnershipStub).to.have.been.calledOnce
            .and.calledWith(bucketName, PROJECT_NUMBER);
          // writeFile should be called.
          expect(writeFileStub).to.have.been.called.and.calledAfter(verifyBucketOwnershipStub);
          expect(response.text).to.equal(JSON.stringify(expectedResponse));
        });
    });

    it('returns expected error if bucket creation fails', () => {
      const expectedResponse = {
        error: {
          code: 400,
          status: 'INVALID_ARGUMENT',
          message: 'Some error occurred',
        },
      };
      const expectedError = createError(expectedResponse);
      const personalAccessToken = 'PERSONAL_ACCESS_TOKEN';
      const bucketName = `gcip-iap-bucket-${K_CONFIGURATION}-${PROJECT_NUMBER}`;
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      // Verify Storage bucket ownership.
      const verifyBucketOwnershipStub =
        sinon.stub(storage.CloudStorageHandler.prototype, 'verifyBucketOwnership')
          .rejects(new Error('Not found'));
      stubs.push(verifyBucketOwnershipStub);
      // Create Storage bucket.
      const createBucketStub = sinon.stub(storage.CloudStorageHandler.prototype, 'createBucket')
        .rejects(expectedError);
      stubs.push(createBucketStub);
      // Save Storage bucket.
      const writeFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'writeFile');
      stubs.push(writeFileStub);

      return request(authServer.server)
        .post('/set_admin_config')
        .send(config)
        .set({'Authorization': `Bearer ${personalAccessToken}`})
        .expect('Content-Type', /json/)
        .expect(400)
        .then((response) => {
          // Confirm API handlers initialized with MetadataServer.
          // This confirms that API handlers will log operations using MetadataServer#log.
          assertApiHandlerInitializedWithMetadataServer(cloudStorageHandlerSpy, metadataServerSpy);
          // CloudStorageHandler initialized with expected OAuth access token.
          expect(cloudStorageHandlerSpy).to.have.been.calledOnce;
          expect(cloudStorageHandlerSpy.getCall(0).args[1].getAccessToken())
            .to.eventually.equal(personalAccessToken);
          // Metadata server initialized with expected OAuth scopes.
          expect(metadataServerSpy).to.have.been.calledOnce
            .and.calledWith(AUTH_SERVER_SCOPES);
          // verifyBucketOwnership first called.
          expect(verifyBucketOwnershipStub).to.have.been.calledOnce
            .and.calledWith(bucketName, PROJECT_NUMBER);
          // create bucket called next.
          expect(createBucketStub).to.have.been.called.and.calledAfter(verifyBucketOwnershipStub);
          // writeFile should not be called.
          expect(writeFileStub).to.not.have.been.called;
          expect(response.text).to.equal(JSON.stringify(expectedResponse));
        });
    });

    it('refuses to write or create bucket when derived bucket fails ownership verification via nock', () => {
      const personalAccessToken = 'PERSONAL_ACCESS_TOKEN';
      const bucketName = `gcip-iap-bucket-${K_CONFIGURATION}-${PROJECT_NUMBER}`;
      const attackerProjectNumber = '9999999999';
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      const createBucketStub = sinon.stub(storage.CloudStorageHandler.prototype, 'createBucket');
      stubs.push(createBucketStub);
      const writeFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'writeFile');
      stubs.push(writeFileStub);

      const gcsScope = nock('https://storage.googleapis.com', {
        reqheaders: {
          'Authorization': `Bearer ${personalAccessToken}`,
        },
      }).get(`/storage/v1/b/${bucketName}?fields=projectNumber`)
        .reply(200, {
          projectNumber: attackerProjectNumber,
        });

      return request(authServer.server)
        .post('/set_admin_config')
        .send(config)
        .set({'Authorization': `Bearer ${personalAccessToken}`})
        .expect('Content-Type', /json/)
        .expect(403)
        .then((response) => {
          expect(gcsScope.isDone()).to.be.true;
          expect(createBucketStub).to.not.have.been.called;
          expect(writeFileStub).to.not.have.been.called;
          expect(JSON.parse(response.text)).to.deep.equal({
            error: {
              code: 403,
              status: 'PERMISSION_DENIED',
              message: storage.DEFAULT_ERROR_MESSAGE_BUCKET_OWNERSHIP,
            },
          });
          expect(response.text).to.not.contain(PROJECT_NUMBER);
          expect(response.text).to.not.contain(attackerProjectNumber);
        });
    });

    it('sanitizes 403 errors from GCS without leaking project number and preserves 401 errors', () => {
      const personalAccessToken = 'PERSONAL_ACCESS_TOKEN';
      const rawCreateForbiddenError = createError({
        error: {
          code: 403,
          message: `user@example.com does not have storage.buckets.create access to project ${PROJECT_NUMBER}.`,
        },
      });
      const rawBucketsGetForbiddenError = createError({
        error: {
          code: 403,
          message: 'user@example.com does not have storage.buckets.get access to bucket.',
        },
      });
      const rawWriteForbiddenError = createError({
        error: {
          code: 403,
          message: 'user@example.com does not have storage.objects.create access.',
        },
      });
      const unauthenticatedResponse = {
        error: {
          code: 401,
          message: 'Invalid Credentials',
        },
      };
      const unauthenticatedError = createError(unauthenticatedResponse);
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      const verifyBucketOwnershipStub =
        sinon.stub(storage.CloudStorageHandler.prototype, 'verifyBucketOwnership');
      verifyBucketOwnershipStub.onCall(0).rejects(rawBucketsGetForbiddenError);
      verifyBucketOwnershipStub.onCall(1).rejects({
        statusCode: 404,
        message: 'The specified bucket does not exist.',
      });
      verifyBucketOwnershipStub.onCall(2).resolves();
      verifyBucketOwnershipStub.onCall(3).rejects(unauthenticatedError);
      stubs.push(verifyBucketOwnershipStub);
      const createBucketStub = sinon.stub(storage.CloudStorageHandler.prototype, 'createBucket')
        .rejects(rawCreateForbiddenError);
      stubs.push(createBucketStub);
      const writeFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'writeFile')
        .rejects(rawWriteForbiddenError);
      stubs.push(writeFileStub);

      return request(authServer.server)
        .post('/set_admin_config')
        .send(config)
        .set({'Authorization': `Bearer ${personalAccessToken}`})
        .expect('Content-Type', /json/)
        .expect(403)
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(ERROR_MAP.PERMISSION_DENIED);
          expect(createBucketStub).to.not.have.been.called;
          expect(writeFileStub).to.not.have.been.called;
          // 404 on verifyBucketOwnership followed by 403 on createBucket must not leak PROJECT_NUMBER.
          return request(authServer.server)
            .post('/set_admin_config')
            .send(config)
            .set({'Authorization': `Bearer ${personalAccessToken}`})
            .expect('Content-Type', /json/)
            .expect(403);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(ERROR_MAP.PERMISSION_DENIED);
          expect(response.text).to.not.contain(PROJECT_NUMBER);
          expect(createBucketStub).to.have.been.calledOnce;
          expect(writeFileStub).to.not.have.been.called;
          // 403 on writeFile is also sanitized.
          return request(authServer.server)
            .post('/set_admin_config')
            .send(config)
            .set({'Authorization': `Bearer ${personalAccessToken}`})
            .expect('Content-Type', /json/)
            .expect(403);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(ERROR_MAP.PERMISSION_DENIED);
          expect(writeFileStub).to.have.been.calledOnce;
          // 401 Invalid Credentials is preserved so the admin UI prompts to reauthenticate.
          return request(authServer.server)
            .post('/set_admin_config')
            .send(config)
            .set({'Authorization': `Bearer ${personalAccessToken}`})
            .expect('Content-Type', /json/)
            .expect(401);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(unauthenticatedResponse);
        });
    });

    it('does not classify non-404 HTTP errors containing "not found" as missing bucket', () => {
      const personalAccessToken = 'PERSONAL_ACCESS_TOKEN';
      const badRequestResponse = {
        error: {
          code: 400,
          status: 'INVALID_ARGUMENT',
          message: 'Resource not found in request.',
        },
      };
      const badRequestError = createError(badRequestResponse);
      const forbiddenWithNotFoundError = createError({
        error: {
          code: 403,
          status: 'PERMISSION_DENIED',
          message: 'Bucket not found or access denied.',
        },
      });
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      const verifyBucketOwnershipStub =
        sinon.stub(storage.CloudStorageHandler.prototype, 'verifyBucketOwnership');
      verifyBucketOwnershipStub.onFirstCall().rejects(badRequestError);
      verifyBucketOwnershipStub.onSecondCall().rejects(forbiddenWithNotFoundError);
      stubs.push(verifyBucketOwnershipStub);
      const createBucketStub = sinon.stub(storage.CloudStorageHandler.prototype, 'createBucket');
      stubs.push(createBucketStub);
      const writeFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'writeFile');
      stubs.push(writeFileStub);

      return request(authServer.server)
        .post('/set_admin_config')
        .send(config)
        .set({'Authorization': `Bearer ${personalAccessToken}`})
        .expect('Content-Type', /json/)
        .expect(400)
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(badRequestResponse);
          expect(createBucketStub).to.not.have.been.called;
          expect(writeFileStub).to.not.have.been.called;
          return request(authServer.server)
            .post('/set_admin_config')
            .send(config)
            .set({'Authorization': `Bearer ${personalAccessToken}`})
            .expect('Content-Type', /json/)
            .expect(403);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(ERROR_MAP.PERMISSION_DENIED);
          expect(createBucketStub).to.not.have.been.called;
          expect(writeFileStub).to.not.have.been.called;
        });
    });

    it('rejects prototype-polluting JSON payloads with 400 without calling GCS', () => {
      const personalAccessToken = 'PERSONAL_ACCESS_TOKEN';
      const verifyBucketOwnershipStub =
        sinon.stub(storage.CloudStorageHandler.prototype, 'verifyBucketOwnership');
      stubs.push(verifyBucketOwnershipStub);
      const createBucketStub = sinon.stub(storage.CloudStorageHandler.prototype, 'createBucket');
      stubs.push(createBucketStub);
      const writeFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'writeFile');
      stubs.push(writeFileStub);

      const protoPayload = '{"__proto__":{"polluted":true}}';
      const nestedProtoPayload = JSON.stringify(config).replace(
        '"tenants":{',
        '"tenants":{"__proto__":{"polluted":true},');

      return request(authServer.server)
        .post('/set_admin_config')
        .set({
          'Authorization': `Bearer ${personalAccessToken}`,
          'Content-Type': 'application/json',
        })
        .send(protoPayload)
        .expect('Content-Type', /json/)
        .expect(400)
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal({
            error: {
              code: 400,
              status: 'INVALID_ARGUMENT',
              message: 'Invalid key or type "__proto__"',
            },
          });
          expect(({} as any).polluted).to.be.undefined;
          return request(authServer.server)
            .post('/set_admin_config')
            .set({
              'Authorization': `Bearer ${personalAccessToken}`,
              'Content-Type': 'application/json',
            })
            .send(nestedProtoPayload)
            .expect('Content-Type', /json/)
            .expect(400);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal({
            error: {
              code: 400,
              status: 'INVALID_ARGUMENT',
              message: `Invalid key or type "${API_KEY}.tenants.__proto__"`,
            },
          });
          expect(({} as any).polluted).to.be.undefined;
          expect(verifyBucketOwnershipStub).to.not.have.been.called;
          expect(createBucketStub).to.not.have.been.called;
          expect(writeFileStub).to.not.have.been.called;
        })
        .finally(() => {
          delete (Object.prototype as any).polluted;
        });
    });

    it('re-verifies ownership on derived createBucket 409 conflict and fails closed on mid-flight squat', () => {
      const personalAccessToken = 'PERSONAL_ACCESS_TOKEN';
      const fileName = 'config.json';
      const bucketName = `gcip-iap-bucket-${K_CONFIGURATION}-${PROJECT_NUMBER}`;
      const notFoundError = createError({
        error: {
          code: 404,
          message: 'The specified bucket does not exist.',
        },
      });
      const conflictError = createError({
        error: {
          code: 409,
          message: 'Your previous request to create the named bucket succeeded and you already own it.',
        },
      });
      const ownershipError = storage.createBucketOwnershipError();
      const forbiddenError = createError({
        error: {
          code: 403,
          message: `user@example.com does not have storage.buckets.get access in project ${PROJECT_NUMBER}.`,
        },
      });
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      const verifyBucketOwnershipStub =
        sinon.stub(storage.CloudStorageHandler.prototype, 'verifyBucketOwnership');
      // Request 1: 404 -> createBucket 409 -> re-verify succeeds -> writeFile succeeds.
      verifyBucketOwnershipStub.onCall(0).rejects(notFoundError);
      verifyBucketOwnershipStub.onCall(1).resolves();
      // Request 2: 404 -> createBucket 409 -> re-verify fails with bucket ownership error -> 403, no write.
      verifyBucketOwnershipStub.onCall(2).rejects(notFoundError);
      verifyBucketOwnershipStub.onCall(3).rejects(ownershipError);
      // Request 3: 404 -> createBucket 409 -> re-verify fails with raw 403 -> sanitized 403, no write.
      verifyBucketOwnershipStub.onCall(4).rejects(notFoundError);
      verifyBucketOwnershipStub.onCall(5).rejects(forbiddenError);
      stubs.push(verifyBucketOwnershipStub);
      const createBucketStub = sinon.stub(storage.CloudStorageHandler.prototype, 'createBucket')
        .rejects(conflictError);
      stubs.push(createBucketStub);
      const writeFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'writeFile')
        .resolves();
      stubs.push(writeFileStub);

      return request(authServer.server)
        .post('/set_admin_config')
        .send(config)
        .set({'Authorization': `Bearer ${personalAccessToken}`})
        .expect('Content-Type', /json/)
        .expect(200)
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal({
            status: 200,
            message: 'Changes successfully saved.',
          });
          expect(verifyBucketOwnershipStub).to.have.been.calledTwice;
          expect(verifyBucketOwnershipStub.firstCall).to.have.been.calledWith(bucketName, PROJECT_NUMBER);
          expect(verifyBucketOwnershipStub.secondCall).to.have.been.calledWith(bucketName, PROJECT_NUMBER);
          expect(createBucketStub).to.have.been.calledOnce;
          expect(createBucketStub.firstCall).to.have.been.calledAfter(verifyBucketOwnershipStub.firstCall);
          expect(verifyBucketOwnershipStub.secondCall).to.have.been.calledAfter(createBucketStub.firstCall);
          expect(writeFileStub).to.have.been.calledOnce
            .and.calledWith(bucketName, fileName, config);
          expect(writeFileStub.firstCall).to.have.been.calledAfter(verifyBucketOwnershipStub.secondCall);

          // Mid-flight squat: re-verify rejects with bucket ownership error -> fail closed with 403.
          return request(authServer.server)
            .post('/set_admin_config')
            .send(config)
            .set({'Authorization': `Bearer ${personalAccessToken}`})
            .expect('Content-Type', /json/)
            .expect(403);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal({
            error: {
              code: 403,
              status: 'PERMISSION_DENIED',
              message: storage.DEFAULT_ERROR_MESSAGE_BUCKET_OWNERSHIP,
            },
          });
          expect(response.text).to.not.contain(PROJECT_NUMBER);
          expect(writeFileStub).to.have.been.calledOnce;

          // Re-verify returns raw 403 -> sanitized 403 without PROJECT_NUMBER.
          return request(authServer.server)
            .post('/set_admin_config')
            .send(config)
            .set({'Authorization': `Bearer ${personalAccessToken}`})
            .expect('Content-Type', /json/)
            .expect(403);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(ERROR_MAP.PERMISSION_DENIED);
          expect(response.text).to.not.contain(PROJECT_NUMBER);
          expect(writeFileStub).to.have.been.calledOnce;
        });
    });

    it('sanitizes derived createBucket 400 errors that echo derived bucket name or project number', () => {
      process.env.K_CONFIGURATION = 'my-google-service';
      const personalAccessToken = 'PERSONAL_ACCESS_TOKEN';
      const bucketName = `gcip-iap-bucket-${process.env.K_CONFIGURATION}-${PROJECT_NUMBER}`;
      const longKConfig = 'google-' + 'a'.repeat(50);
      const truncatedBucketName = `gcip-iap-bucket-${longKConfig}-${PROJECT_NUMBER}`
        .substr(0, MAX_BUCKET_STRING_LENGTH);
      expect(truncatedBucketName).to.not.contain(PROJECT_NUMBER);
      const restrictedBucketError = createError({
        error: {
          code: 400,
          status: 'INVALID_ARGUMENT',
          message: `Invalid bucket name: '${bucketName}'. Bucket names containing "google" are restricted.`,
        },
      });
      const nestedProjectNumberError = createError({
        error: {
          code: 400,
          status: 'INVALID_ARGUMENT',
          message: 'Invalid argument',
          errors: [{
            message: `Invalid bucket creation request for project ${PROJECT_NUMBER}.`,
          }],
        },
      } as any);
      const truncatedBucketOnlyError = createError({
        error: {
          code: 400,
          status: 'INVALID_ARGUMENT',
          message: `Invalid bucket name: '${truncatedBucketName}'.`,
        },
      });
      const expectedSanitizedResponse = {
        error: {
          code: 400,
          status: 'INVALID_ARGUMENT',
          message: DEFAULT_ERROR_MESSAGE_CREATE_DERIVED_BUCKET,
        },
      };
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      const verifyBucketOwnershipStub =
        sinon.stub(storage.CloudStorageHandler.prototype, 'verifyBucketOwnership')
          .rejects(createError({
            error: {
              code: 404,
              message: 'The specified bucket does not exist.',
            },
          }));
      stubs.push(verifyBucketOwnershipStub);
      const createBucketStub = sinon.stub(storage.CloudStorageHandler.prototype, 'createBucket');
      createBucketStub.onCall(0).rejects(restrictedBucketError);
      createBucketStub.onCall(1).rejects(nestedProjectNumberError);
      createBucketStub.onCall(2).rejects(truncatedBucketOnlyError);
      stubs.push(createBucketStub);
      const writeFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'writeFile');
      stubs.push(writeFileStub);

      // 1. Top-level error.message echoes derived bucket name.
      return request(authServer.server)
        .post('/set_admin_config')
        .send(config)
        .set({'Authorization': `Bearer ${personalAccessToken}`})
        .expect('Content-Type', /json/)
        .expect(400)
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(expectedSanitizedResponse);
          expect(response.text).to.not.contain(PROJECT_NUMBER);
          expect(response.text).to.not.contain(bucketName);
          expect(writeFileStub).to.not.have.been.called;

          // 2. Generic top-level error.message, with PROJECT_NUMBER nested only inside rawResponse.
          return request(authServer.server)
            .post('/set_admin_config')
            .send(config)
            .set({'Authorization': `Bearer ${personalAccessToken}`})
            .expect('Content-Type', /json/)
            .expect(400);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(expectedSanitizedResponse);
          expect(response.text).to.not.contain(PROJECT_NUMBER);
          expect(writeFileStub).to.not.have.been.called;

          // 3. Long K_CONFIGURATION producing a 63-char truncated bucket name without PROJECT_NUMBER.
          authServer.stop();
          app = express();
          process.env.K_CONFIGURATION = longKConfig;
          authServer = new AuthServer(app);
          return authServer.start();
        })
        .then(() => {
          return request(authServer.server)
            .post('/set_admin_config')
            .send(config)
            .set({'Authorization': `Bearer ${personalAccessToken}`})
            .expect('Content-Type', /json/)
            .expect(400);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(expectedSanitizedResponse);
          expect(response.text).to.not.contain(truncatedBucketName);
          expect(response.text).to.not.contain(PROJECT_NUMBER);
          expect(writeFileStub).to.not.have.been.called;
        });
    });

    it('sanitizes plain-text 400 error from derived createBucket via nock without leaking bucket name', () => {
      process.env.K_CONFIGURATION = 'my-google-service';
      const personalAccessToken = 'PERSONAL_ACCESS_TOKEN';
      const bucketName = `gcip-iap-bucket-${process.env.K_CONFIGURATION}-${PROJECT_NUMBER}`;
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      const getProjectIdStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectId')
        .resolves(PROJECT_ID);
      stubs.push(getProjectIdStub);
      const getZoneStub = sinon.stub(metadata.MetadataServer.prototype, 'getZone')
        .resolves('us-central1');
      stubs.push(getZoneStub);
      const writeFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'writeFile');
      stubs.push(writeFileStub);

      const gcsMetadataScope = nock('https://storage.googleapis.com', {
        reqheaders: {
          'Authorization': `Bearer ${personalAccessToken}`,
        },
      }).get(`/storage/v1/b/${bucketName}?fields=projectNumber`)
        .reply(404, {
          error: {
            code: 404,
            message: 'The specified bucket does not exist.',
          },
        });
      // Plain-text 400 (non-JSON body -> cloudCompliant: false, rawResponse: string, statusCode: 400).
      const gcsCreateScope = nock('https://storage.googleapis.com', {
        reqheaders: {
          'Authorization': `Bearer ${personalAccessToken}`,
        },
      }).post(`/storage/v1/b?project=${PROJECT_ID}`, {
        name: bucketName,
        location: 'US-CENTRAL1',
        storageClass: 'STANDARD',
      }).reply(
        400,
        `Invalid bucket name: '${bucketName}'. Bucket names containing "google" are restricted.`);

      return request(authServer.server)
        .post('/set_admin_config')
        .send(config)
        .set({'Authorization': `Bearer ${personalAccessToken}`})
        .expect('Content-Type', /json/)
        .expect(400)
        .then((response) => {
          expect(gcsMetadataScope.isDone()).to.be.true;
          expect(gcsCreateScope.isDone()).to.be.true;
          expect(writeFileStub).to.not.have.been.called;
          expect(JSON.parse(response.text)).to.deep.equal({
            error: {
              code: 400,
              status: 'INVALID_ARGUMENT',
              message: DEFAULT_ERROR_MESSAGE_CREATE_DERIVED_BUCKET,
            },
          });
          expect(response.text).to.not.contain(PROJECT_NUMBER);
          expect(response.text).to.not.contain(bucketName);
        });
    });

    it('sanitizes derived verifyBucketOwnership 400 errors echoing bucket name or truncated prefix', () => {
      process.env.K_CONFIGURATION = 'Legacy_Upper';
      const personalAccessToken = 'PERSONAL_ACCESS_TOKEN';
      const bucketName = `gcip-iap-bucket-${process.env.K_CONFIGURATION}-${PROJECT_NUMBER}`;
      const invalidNameError = createError({
        error: {
          code: 400,
          status: 'INVALID_ARGUMENT',
          message: `Invalid bucket name: '${bucketName}'`,
        },
      });
      const multibyteTruncatedPrefixError = createError({
        error: {
          code: 400,
          status: 'INVALID_ARGUMENT',
          message: `Invalid bucket name: 'gcip-iap-bucket-日本語-${PROJECT_NUMBER.substr(0, 4)}...'`,
        },
      });
      const expectedSanitizedResponse = {
        error: {
          code: 400,
          status: 'INVALID_ARGUMENT',
          message: DEFAULT_ERROR_MESSAGE_ACCESS_DERIVED_BUCKET,
        },
      };
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      const verifyBucketOwnershipStub =
        sinon.stub(storage.CloudStorageHandler.prototype, 'verifyBucketOwnership');
      verifyBucketOwnershipStub.onCall(0).rejects(invalidNameError);
      verifyBucketOwnershipStub.onCall(1).rejects(multibyteTruncatedPrefixError);
      stubs.push(verifyBucketOwnershipStub);
      const createBucketStub = sinon.stub(storage.CloudStorageHandler.prototype, 'createBucket');
      stubs.push(createBucketStub);
      const writeFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'writeFile');
      stubs.push(writeFileStub);

      return request(authServer.server)
        .post('/set_admin_config')
        .send(config)
        .set({'Authorization': `Bearer ${personalAccessToken}`})
        .expect('Content-Type', /json/)
        .expect(400)
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(expectedSanitizedResponse);
          expect(response.text).to.not.contain(PROJECT_NUMBER);
          expect(response.text).to.not.contain(bucketName);
          expect(createBucketStub).to.not.have.been.called;
          expect(writeFileStub).to.not.have.been.called;

          // Truncated multibyte error prefix matching DERIVED_BUCKET_PREFIX is also sanitized.
          return request(authServer.server)
            .post('/set_admin_config')
            .send(config)
            .set({'Authorization': `Bearer ${personalAccessToken}`})
            .expect('Content-Type', /json/)
            .expect(400);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(expectedSanitizedResponse);
          expect(response.text).to.not.contain('gcip-iap-bucket-');
          expect(response.text).to.not.contain(PROJECT_NUMBER.substr(0, 4));
          expect(createBucketStub).to.not.have.been.called;
          expect(writeFileStub).to.not.have.been.called;
        });
    });

    it('preserves 401 Invalid Credentials errors from createBucket and writeFile', () => {
      const personalAccessToken = 'PERSONAL_ACCESS_TOKEN';
      const unauthenticatedResponse = {
        error: {
          code: 401,
          message: 'Invalid Credentials',
        },
      };
      const unauthenticatedError = createError(unauthenticatedResponse);
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      const verifyBucketOwnershipStub =
        sinon.stub(storage.CloudStorageHandler.prototype, 'verifyBucketOwnership');
      verifyBucketOwnershipStub.onCall(0).rejects(createError({
        error: {
          code: 404,
          message: 'The specified bucket does not exist.',
        },
      }));
      verifyBucketOwnershipStub.onCall(1).resolves();
      stubs.push(verifyBucketOwnershipStub);
      const createBucketStub = sinon.stub(storage.CloudStorageHandler.prototype, 'createBucket')
        .rejects(unauthenticatedError);
      stubs.push(createBucketStub);
      const writeFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'writeFile')
        .rejects(unauthenticatedError);
      stubs.push(writeFileStub);

      // 401 from createBucket passes through unmodified.
      return request(authServer.server)
        .post('/set_admin_config')
        .send(config)
        .set({'Authorization': `Bearer ${personalAccessToken}`})
        .expect('Content-Type', /json/)
        .expect(401)
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(unauthenticatedResponse);
          expect(createBucketStub).to.have.been.calledOnce;
          expect(writeFileStub).to.not.have.been.called;

          // 401 from writeFile passes through unmodified.
          return request(authServer.server)
            .post('/set_admin_config')
            .send(config)
            .set({'Authorization': `Bearer ${personalAccessToken}`})
            .expect('Content-Type', /json/)
            .expect(401);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(unauthenticatedResponse);
          expect(writeFileStub).to.have.been.calledOnce;
        });
    });
  });

  describe('responds to /config', () => {
    const gcipConfig = {
      apiKey: API_KEY,
      authDomain: `${AUTH_SUBDOMAIN}.firebaseapp.com`,
    };
    const iapSettings = [
      {
        name: 'RESOURCE_NAME1',
        accessSettings: {
          gcipSettings: {
            tenantIds: [`_${PROJECT_NUMBER}`],
            loginPageUri: 'https://auth.example.com/login',
          },
        },
      },
      {
        name: 'RESOURCE_NAME2',
        accessSettings: {
          gcipSettings: {
            tenantIds: ['tenantId1', 'tenantId2'],
            loginPageUri: `https://${HOST_NAME}/login`,
          },
        },
      },
      {
        name: 'RESOURCE_NAME3',
        accessSettings: {},
      },
    ];
    const tenantUiConfigMap = {
      _: {
        fullLabel: 'ABCD Portal',
        displayName: 'ABCD',
        signInOptions: [
          {provider: 'facebook.com'},
          {provider: 'twitter.com'},
        ],
      },
      tenantId1: {
        fullLabel: 'Tenant 1',
        displayName: 'Tenant-display-name-1',
        signInOptions: [
          {provider: 'password'},
          {
            provider: 'saml.idp2',
            providerName: 'saml-display-name-2',
          },
        ],
      },
      tenantId2: {
        fullLabel: 'Tenant 2',
        displayName: 'Tenant-display-name-2',
        signInOptions: [
          {provider: 'microsoft.com'},
          {
            provider: 'oidc.idp3',
            providerName: 'oidc-display-name-3',
          },
        ],
      },
    };
    const expectedUiConfig =
      new DefaultUiConfigBuilder(PROJECT_ID, '', gcipConfig, tenantUiConfigMap).build();
    const expectedUiConfigWithHostNameAuthDomain =
      new DefaultUiConfigBuilder(PROJECT_ID, HOST_NAME, gcipConfig, tenantUiConfigMap).build();

    it('returns config from UI_CONFIG environment variable', () => {
      process.env.UI_CONFIG = JSON.stringify(expectedUiConfig);

      // Setting hostname will not change the authDomain since it is returned from UI_CONFIG environment variable.
      return request(authServer.server)
        .get('/config')
        .expect('Content-Type', /json/)
        .set('Host', HOST_NAME)
        .expect(200)
        .then((response) => {
          expect(response.text).to.equal(JSON.stringify(expectedUiConfig));
        });
    });

    it('returns config from GCS using default location if available', () => {
      const fileName = 'config.json';
      const bucketName = `gcip-iap-bucket-${K_CONFIGURATION}-${PROJECT_NUMBER}`;
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      const getProjectIdStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectId')
        .resolves(PROJECT_ID);
      stubs.push(getProjectIdStub);
      const verifyBucketOwnershipStub =
        sinon.stub(storage.CloudStorageHandler.prototype, 'verifyBucketOwnership')
          .resolves();
      stubs.push(verifyBucketOwnershipStub);
      const readFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'readFile')
        .resolves(expectedUiConfig);
      stubs.push(readFileStub);

      return request(authServer.server)
        .get('/config')
        .expect('Content-Type', /json/)
        .set('Host', HOST_NAME)
        .expect(200)
        .then((response) => {
          // Confirm API handlers initialized with MetadataServer.
          // This confirms that API handlers will log operations using MetadataServer#log.
          assertApiHandlerInitializedWithMetadataServer(cloudStorageHandlerSpy, metadataServerSpy);
          // CloudStorageHandler initialized with expected metadata OAuth access token.
          expect(cloudStorageHandlerSpy).to.have.been.calledOnce;
          expect(cloudStorageHandlerSpy.getCall(0).args[1].getAccessToken())
            .to.eventually.equal(METADATA_ACCESS_TOKEN);
          // Metadata server initialized with expected OAuth scopes.
          expect(metadataServerSpy).to.have.been.calledOnce
            .and.calledWith(AUTH_SERVER_SCOPES);
          // verifyBucketOwnership called before readFile for derived bucket.
          expect(verifyBucketOwnershipStub).to.have.been.calledOnce
            .and.calledWith(bucketName, PROJECT_NUMBER);
          // readFile called.
          expect(readFileStub).to.have.been.calledOnce.and.calledWith(bucketName, fileName)
            .and.calledAfter(verifyBucketOwnershipStub);
          expect(response.text).to.equal(JSON.stringify(expectedUiConfig));
        });
    });

    it('returns config from GCS using GCS_BUCKET_NAME environment variable if available', () => {
      process.env.GCS_BUCKET_NAME = 'custom-bucket-name';
      const fileName = 'config.json';
      const bucketName = process.env.GCS_BUCKET_NAME;
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      const getProjectIdStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectId')
        .resolves(PROJECT_ID);
      stubs.push(getProjectIdStub);
      const verifyBucketOwnershipStub =
        sinon.stub(storage.CloudStorageHandler.prototype, 'verifyBucketOwnership');
      stubs.push(verifyBucketOwnershipStub);
      const readFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'readFile')
        .resolves(expectedUiConfig);
      stubs.push(readFileStub);

      return request(authServer.server)
        .get('/config')
        .expect('Content-Type', /json/)
        .set('Host', HOST_NAME)
        .expect(200)
        .then((response) => {
          // Confirm API handlers initialized with MetadataServer.
          // This confirms that API handlers will log operations using MetadataServer#log.
          assertApiHandlerInitializedWithMetadataServer(cloudStorageHandlerSpy, metadataServerSpy);
          // CloudStorageHandler initialized with expected metadata OAuth access token.
          expect(cloudStorageHandlerSpy).to.have.been.calledOnce;
          expect(cloudStorageHandlerSpy.getCall(0).args[1].getAccessToken())
            .to.eventually.equal(METADATA_ACCESS_TOKEN);
          // Metadata server initialized with expected OAuth scopes.
          expect(metadataServerSpy).to.have.been.calledOnce
            .and.calledWith(AUTH_SERVER_SCOPES);
          // Explicit GCS_BUCKET_NAME skips derived-bucket ownership check.
          expect(verifyBucketOwnershipStub).to.not.have.been.called;
          // readFile called.
          expect(readFileStub).to.have.been.calledOnce.and.calledWith(bucketName, fileName);
          expect(response.text).to.equal(JSON.stringify(expectedUiConfig));
        });
    });

    it('returns config from default config when not found in GCS and caches it', () => {
      const fileName = 'config.json';
      const bucketName = `gcip-iap-bucket-${K_CONFIGURATION}-${PROJECT_NUMBER}`;
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      const getProjectIdStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectId')
        .resolves(PROJECT_ID);
      stubs.push(getProjectIdStub);
      const verifyBucketOwnershipStub =
        sinon.stub(storage.CloudStorageHandler.prototype, 'verifyBucketOwnership')
          .resolves();
      stubs.push(verifyBucketOwnershipStub);
      const readFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'readFile')
        .rejects(new Error('Not found'));
      stubs.push(readFileStub);
      const getTenantUiConfigStub = sinon.stub(gcip.GcipHandler.prototype, 'getTenantUiConfig');
      getTenantUiConfigStub.withArgs(`_${PROJECT_NUMBER}`).resolves(tenantUiConfigMap._);
      getTenantUiConfigStub.withArgs('tenantId1').resolves(tenantUiConfigMap.tenantId1);
      getTenantUiConfigStub.withArgs('tenantId2').resolves(tenantUiConfigMap.tenantId2);
      stubs.push(getTenantUiConfigStub);
      const listIapSettingsStub = sinon.stub(iap.IapSettingsHandler.prototype, 'listIapSettings')
        .resolves(iapSettings);
      stubs.push(listIapSettingsStub);

      return request(authServer.server)
        .get('/config')
        .expect('Content-Type', /json/)
        .set('Host', HOST_NAME)
        .expect(200)
        .then((response) => {
          // Confirm API handlers initialized with MetadataServer.
          // This confirms that API handlers will log operations using MetadataServer#log.
          assertApiHandlerInitializedWithMetadataServer(cloudStorageHandlerSpy, metadataServerSpy);
          assertApiHandlerInitializedWithMetadataServer(gcipHandlerSpy, metadataServerSpy);
          assertApiHandlerInitializedWithMetadataServer(iapSettingsHandlerSpy, metadataServerSpy);
          // CloudStorageHandler initialized with expected metadata OAuth access token.
          expect(cloudStorageHandlerSpy).to.have.been.calledOnce;
          expect(cloudStorageHandlerSpy.getCall(0).args[1].getAccessToken())
            .to.eventually.equal(METADATA_ACCESS_TOKEN);
          // Metadata server initialized with expected OAuth scopes.
          expect(metadataServerSpy).to.have.been.calledOnce
            .and.calledWith(AUTH_SERVER_SCOPES);
          // gcipHandler and iapSettingsHandler initialized with expected Matadata OAuth access token.
          expect(gcipHandlerSpy).to.have.been.calledOnce;
          expect(gcipHandlerSpy.getCall(0).args[1].getAccessToken())
            .to.eventually.equal(METADATA_ACCESS_TOKEN);
          expect(iapSettingsHandlerSpy).to.have.been.calledOnce;
          expect(iapSettingsHandlerSpy.getCall(0).args[1].getAccessToken())
            .to.eventually.equal(METADATA_ACCESS_TOKEN);
          // verifyBucketOwnership called before readFile.
          expect(verifyBucketOwnershipStub).to.have.been.calledOnce
            .and.calledWith(bucketName, PROJECT_NUMBER);
          // readFile called.
          expect(readFileStub).to.have.been.calledOnce.and.calledWith(bucketName, fileName)
            .and.calledAfter(verifyBucketOwnershipStub);
          // getGcipConfig called next.
          expect(getGcipConfigStub).to.have.been.calledTwice.and.calledAfter(readFileStub);
          // listIapSettings called next.
          expect(listIapSettingsStub).to.have.been.calledOnce.and.calledAfter(getGcipConfigStub);
          // getTenantUiConfig called thrice.
          expect(getTenantUiConfigStub).to.have.been.calledThrice.and.calledAfter(listIapSettingsStub);
          expect(JSON.parse(response.text)).to.deep.equal(expectedUiConfigWithHostNameAuthDomain);

          // Try again. Cached result should be returned.
          return request(authServer.server)
            .get('/config')
            .set('Host', HOST_NAME)
            .expect('Content-Type', /json/)
            .expect(200);
        })
        .then((response) => {
          expect(verifyBucketOwnershipStub).to.have.been.calledTwice;
          expect(readFileStub).to.have.been.calledTwice;
          // No additional calls to build default config.
          expect(getGcipConfigStub).to.have.been.calledTwice;
          expect(listIapSettingsStub).to.have.been.calledOnce;
          expect(getTenantUiConfigStub).to.have.been.calledThrice;
          expect(JSON.parse(response.text)).to.deep.equal(expectedUiConfigWithHostNameAuthDomain);
        });
    });

    it('uses fallback when UI_CONFIG content is an invalid JSON', () => {
      // Invalid UI_CONFIG content.
      process.env.UI_CONFIG = '{"key": "invalid"';
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      const getProjectIdStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectId')
        .resolves(PROJECT_ID);
      stubs.push(getProjectIdStub);
      const verifyBucketOwnershipStub =
        sinon.stub(storage.CloudStorageHandler.prototype, 'verifyBucketOwnership')
          .resolves();
      stubs.push(verifyBucketOwnershipStub);
      const readFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'readFile')
        .rejects(new Error('Not found'));
      stubs.push(readFileStub);
      const getTenantUiConfigStub = sinon.stub(gcip.GcipHandler.prototype, 'getTenantUiConfig');
      getTenantUiConfigStub.withArgs(`_${PROJECT_NUMBER}`).resolves(tenantUiConfigMap._);
      getTenantUiConfigStub.withArgs('tenantId1').resolves(tenantUiConfigMap.tenantId1);
      getTenantUiConfigStub.withArgs('tenantId2').resolves(tenantUiConfigMap.tenantId2);
      stubs.push(getTenantUiConfigStub);
      const listIapSettingsStub = sinon.stub(iap.IapSettingsHandler.prototype, 'listIapSettings')
        .resolves(iapSettings);
      stubs.push(listIapSettingsStub);

      // Restart server with DEBUG_CONSOLE variable enabled.
      metadataServerSpy.restore();
      authServer.stop();
      app = express();
      process.env.DEBUG_CONSOLE = '1';
      authServer = new AuthServer(app);

      return authServer.start().then(() => {
        return request(authServer.server)
          .get('/config')
          .set('Host', HOST_NAME)
          .expect('Content-Type', /json/)
          .expect(200)
          .then((response) => {
            // Logging the error is the 3rd call after the initial startup logs.
            const errorMessage = consoleStub.getCall(3).args;
            expect(errorMessage[0]).to.contain('Invalid configuration in environment variable UI_CONFIG:');
            expect(JSON.parse(response.text)).to.deep.equal(expectedUiConfigWithHostNameAuthDomain);
          });
      });
    });

    it('uses fallback when UI_CONFIG content is an invalid UiConfig', () => {
      // Invalid UI_CONFIG content.
      const invalidUiConfig = deepCopy(expectedUiConfig);
      invalidUiConfig[API_KEY].selectTenantUiLogo = 'invalid';
      process.env.UI_CONFIG = JSON.stringify(invalidUiConfig);
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      const getProjectIdStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectId')
        .resolves(PROJECT_ID);
      stubs.push(getProjectIdStub);
      const verifyBucketOwnershipStub =
        sinon.stub(storage.CloudStorageHandler.prototype, 'verifyBucketOwnership')
          .resolves();
      stubs.push(verifyBucketOwnershipStub);
      const readFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'readFile')
        .rejects(new Error('Not found'));
      stubs.push(readFileStub);
      const getTenantUiConfigStub = sinon.stub(gcip.GcipHandler.prototype, 'getTenantUiConfig');
      getTenantUiConfigStub.withArgs(`_${PROJECT_NUMBER}`).resolves(tenantUiConfigMap._);
      getTenantUiConfigStub.withArgs('tenantId1').resolves(tenantUiConfigMap.tenantId1);
      getTenantUiConfigStub.withArgs('tenantId2').resolves(tenantUiConfigMap.tenantId2);
      stubs.push(getTenantUiConfigStub);
      const listIapSettingsStub = sinon.stub(iap.IapSettingsHandler.prototype, 'listIapSettings')
        .resolves(iapSettings);
      stubs.push(listIapSettingsStub);

      // Restart server with DEBUG_CONSOLE variable enabled.
      metadataServerSpy.restore();
      authServer.stop();
      app = express();
      process.env.DEBUG_CONSOLE = '1';
      authServer = new AuthServer(app);

      return authServer.start().then(() => {
        return request(authServer.server)
          .get('/config')
          .set('Host', HOST_NAME)
          .expect('Content-Type', /json/)
          .expect(200)
          .then((response) => {
            expect(consoleStub).to.have.been.calledWith(
              'Invalid configuration in environment variable UI_CONFIG: ' +
              `"${API_KEY}.selectTenantUiLogo" should be a valid HTTPS URL.`);
            expect(JSON.parse(response.text)).to.deep.equal(expectedUiConfigWithHostNameAuthDomain);
          });
      });
    });

    it('returns 404 when fallback fails', () => {
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      const getProjectIdStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectId')
        .resolves(PROJECT_ID);
      stubs.push(getProjectIdStub);
      const verifyBucketOwnershipStub =
        sinon.stub(storage.CloudStorageHandler.prototype, 'verifyBucketOwnership')
          .resolves();
      stubs.push(verifyBucketOwnershipStub);
      const readFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'readFile')
        .rejects(new Error('Not found'));
      stubs.push(readFileStub);
      const listIapSettingsStub = sinon.stub(iap.IapSettingsHandler.prototype, 'listIapSettings')
      listIapSettingsStub.onFirstCall().resolves([]);
      listIapSettingsStub.onSecondCall().resolves(iapSettings);
      stubs.push(listIapSettingsStub);
      const getTenantUiConfigStub = sinon.stub(gcip.GcipHandler.prototype, 'getTenantUiConfig');
      getTenantUiConfigStub.withArgs(`_${PROJECT_NUMBER}`).resolves(tenantUiConfigMap._);
      getTenantUiConfigStub.withArgs('tenantId1').resolves(tenantUiConfigMap.tenantId1);
      getTenantUiConfigStub.withArgs('tenantId2').resolves(tenantUiConfigMap.tenantId2);
      stubs.push(getTenantUiConfigStub);

      return request(authServer.server)
        .get('/config')
        .expect('Cache-Control', 'no-store')
        .expect('Vary', 'Host, X-Forwarded-Host')
        .expect('Content-Type', /json/)
        .expect(404)
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(ERROR_MAP.NOT_FOUND);
          expect(listIapSettingsStub).to.have.been.calledOnce;
          // Confirm, null default config is not stored.
          return request(authServer.server)
            .get('/config')
            .set('Host', HOST_NAME)
            .expect('Content-Type', /json/)
            .expect(200);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(expectedUiConfigWithHostNameAuthDomain);
          expect(listIapSettingsStub).to.have.been.calledTwice;
          // Result should be cached now.
          return request(authServer.server)
            .get('/config')
            .set('Host', HOST_NAME)
            .expect('Content-Type', /json/)
            .expect(200);
        })
        .then((response) => {
          // No additional calls.
          expect(listIapSettingsStub).to.have.been.calledTwice;
          expect(JSON.parse(response.text)).to.deep.equal(expectedUiConfigWithHostNameAuthDomain);
        });
    });

    it('returns underlying error on default config construction without caching it', () => {
      const expectedResponse = {
        error: {
          code: 400,
          status: 'INVALID_ARGUMENT',
          message: 'Some error occurred',
        },
      };
      const expectedError = createError(expectedResponse);
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      const getProjectIdStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectId')
        .resolves(PROJECT_ID);
      stubs.push(getProjectIdStub);
      const verifyBucketOwnershipStub =
        sinon.stub(storage.CloudStorageHandler.prototype, 'verifyBucketOwnership')
          .resolves();
      stubs.push(verifyBucketOwnershipStub);
      const readFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'readFile')
        .rejects(new Error('Not found'));
      stubs.push(readFileStub);
      // Simulate first call fails.
      getGcipConfigStub.onSecondCall().rejects(expectedError);
      getGcipConfigStub.onThirdCall().resolves(gcipConfig);
      stubs.push(getGcipConfigStub);
      const listIapSettingsStub = sinon.stub(iap.IapSettingsHandler.prototype, 'listIapSettings')
        .resolves(iapSettings);
      stubs.push(listIapSettingsStub);
      const getTenantUiConfigStub = sinon.stub(gcip.GcipHandler.prototype, 'getTenantUiConfig');
      getTenantUiConfigStub.withArgs(`_${PROJECT_NUMBER}`).resolves(tenantUiConfigMap._);
      getTenantUiConfigStub.withArgs('tenantId1').resolves(tenantUiConfigMap.tenantId1);
      getTenantUiConfigStub.withArgs('tenantId2').resolves(tenantUiConfigMap.tenantId2);
      stubs.push(getTenantUiConfigStub);

      return request(authServer.server)
        .get('/config')
        .set('Host', HOST_NAME)
        .expect('Content-Type', /json/)
        .expect(400)
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(expectedResponse);
          expect(listIapSettingsStub).to.not.have.been.called;
          // Confirm, default config error should not be cached.
          return request(authServer.server)
            .get('/config')
            .set('Host', HOST_NAME)
            .expect('Content-Type', /json/)
            .expect(200);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(expectedUiConfigWithHostNameAuthDomain);
          expect(listIapSettingsStub).to.have.been.calledOnce;
          // Result should be cached now.
          return request(authServer.server)
            .get('/config')
            .set('Host', HOST_NAME)
            .expect('Content-Type', /json/)
            .expect(200);
        })
        .then((response) => {
          // No additional calls.
          expect(listIapSettingsStub).to.have.been.calledOnce;
          expect(JSON.parse(response.text)).to.deep.equal(expectedUiConfigWithHostNameAuthDomain);
        });
    });

    it('ignores X-Forwarded-Host and untrusted Host without poisoning cached default config', () => {
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      const getProjectIdStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectId')
        .resolves(PROJECT_ID);
      stubs.push(getProjectIdStub);
      const verifyBucketOwnershipStub =
        sinon.stub(storage.CloudStorageHandler.prototype, 'verifyBucketOwnership')
          .resolves();
      stubs.push(verifyBucketOwnershipStub);
      const readFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'readFile')
        .rejects(new Error('Not found'));
      stubs.push(readFileStub);
      const getTenantUiConfigStub = sinon.stub(gcip.GcipHandler.prototype, 'getTenantUiConfig');
      getTenantUiConfigStub.withArgs(`_${PROJECT_NUMBER}`).resolves(tenantUiConfigMap._);
      getTenantUiConfigStub.withArgs('tenantId1').resolves(tenantUiConfigMap.tenantId1);
      getTenantUiConfigStub.withArgs('tenantId2').resolves(tenantUiConfigMap.tenantId2);
      stubs.push(getTenantUiConfigStub);
      const listIapSettingsStub = sinon.stub(iap.IapSettingsHandler.prototype, 'listIapSettings')
        .resolves(iapSettings);
      stubs.push(listIapSettingsStub);
      const expectedAuthExampleConfig =
        new DefaultUiConfigBuilder(PROJECT_ID, 'auth.example.com', gcipConfig, tenantUiConfigMap).build();

      // Cold request with attacker-controlled Host and X-Forwarded-Host must fall back to
      // gcipConfig.authDomain and must not poison the in-memory cache.
      return request(authServer.server)
        .get('/config')
        .set('Host', 'evil.example')
        .set('X-Forwarded-Host', 'attacker.example')
        .expect('Cache-Control', 'no-store')
        .expect('Vary', 'Host, X-Forwarded-Host')
        .expect('Content-Type', /json/)
        .expect(200)
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(expectedUiConfig);

          // Subsequent request with trusted Host + spoofed X-Forwarded-Host uses trusted Host
          // from the same cached default config without extra backend calls.
          return request(authServer.server)
            .get('/config')
            .set('Host', HOST_NAME)
            .set('X-Forwarded-Host', 'attacker.example')
            .expect('Cache-Control', 'no-store')
            .expect('Vary', 'Host, X-Forwarded-Host')
            .expect('Content-Type', /json/)
            .expect(200);
        })
        .then((response) => {
          expect(getGcipConfigStub).to.have.been.calledTwice;
          expect(listIapSettingsStub).to.have.been.calledOnce;
          expect(getTenantUiConfigStub).to.have.been.calledThrice;
          expect(JSON.parse(response.text)).to.deep.equal(expectedUiConfigWithHostNameAuthDomain);

          // Another trusted hostname receives its own authDomain without mutating cached state.
          return request(authServer.server)
            .get('/config')
            .set('Host', 'auth.example.com')
            .expect('Cache-Control', 'no-store')
            .expect('Vary', 'Host, X-Forwarded-Host')
            .expect('Content-Type', /json/)
            .expect(200);
        })
        .then((response) => {
          expect(getGcipConfigStub).to.have.been.calledTwice;
          expect(listIapSettingsStub).to.have.been.calledOnce;
          expect(JSON.parse(response.text)).to.deep.equal(expectedAuthExampleConfig);

          // Untrusted Host after trusted requests still receives the default authDomain.
          return request(authServer.server)
            .get('/config')
            .set('Host', 'another-evil.example')
            .expect('Cache-Control', 'no-store')
            .expect('Vary', 'Host, X-Forwarded-Host')
            .expect('Content-Type', /json/)
            .expect(200);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(expectedUiConfig);
        });
    });

    it('allows exact trusted GCIP authorizedDomains and rejects subdomains, shared suffixes, localhost, or IPs',
        () => {
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      const getProjectIdStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectId')
        .resolves(PROJECT_ID);
      stubs.push(getProjectIdStub);
      const verifyBucketOwnershipStub =
        sinon.stub(storage.CloudStorageHandler.prototype, 'verifyBucketOwnership')
          .resolves();
      stubs.push(verifyBucketOwnershipStub);
      const readFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'readFile')
        .rejects(new Error('Not found'));
      stubs.push(readFileStub);
      // Populate authorizedDomains asynchronously only after getGcipConfig resolves
      // to verify call ordering and promise settlement.
      let resolvedAuthorizedDomains: string[] = [];
      getGcipConfigStub.onSecondCall().callsFake(() => {
        return Promise.resolve().then(() => {
          resolvedAuthorizedDomains = [
            'custom-login.example.org',
            'example.net',
            'my-svc-123.us-central1.run.app',
            'a.run.app',
            'us-central1.run.app',
            'uc.r.appspot.com',
            'hosted.app',
            'gateway.dev',
            'cloud.goog',
            'vercel.app',
            'github.io',
            'co.uk',
            'storage.googleapis.com',
            'iap.googleapis.com',
            'localhost',
            'sub.localhost',
            '127.0.0.1',
            '[::1]',
          ];
          return gcipConfig;
        });
      });
      const getAuthorizedDomainsStub = sinon.stub(gcip.GcipHandler.prototype, 'getAuthorizedDomains')
        .callsFake(() => resolvedAuthorizedDomains.slice());
      stubs.push(getAuthorizedDomainsStub);
      const getTenantUiConfigStub = sinon.stub(gcip.GcipHandler.prototype, 'getTenantUiConfig');
      getTenantUiConfigStub.withArgs(`_${PROJECT_NUMBER}`).resolves(tenantUiConfigMap._);
      getTenantUiConfigStub.withArgs('tenantId1').resolves(tenantUiConfigMap.tenantId1);
      getTenantUiConfigStub.withArgs('tenantId2').resolves(tenantUiConfigMap.tenantId2);
      stubs.push(getTenantUiConfigStub);
      const listIapSettingsStub = sinon.stub(iap.IapSettingsHandler.prototype, 'listIapSettings')
        .resolves(iapSettings);
      stubs.push(listIapSettingsStub);
      const expectedAuthorizedDomainConfig = new DefaultUiConfigBuilder(
        PROJECT_ID, 'custom-login.example.org', gcipConfig, tenantUiConfigMap).build();
      const expectedRegionalRunConfig = new DefaultUiConfigBuilder(
        PROJECT_ID, 'my-svc-123.us-central1.run.app', gcipConfig, tenantUiConfigMap).build();

      return request(authServer.server)
        .get('/config')
        .set('Host', 'CUSTOM-LOGIN.EXAMPLE.ORG')
        .expect('Content-Type', /json/)
        .expect(200)
        .then((response) => {
          expect(getAuthorizedDomainsStub).to.have.been.calledOnce;
          expect(getAuthorizedDomainsStub.firstCall).to.have.been.calledAfter(getGcipConfigStub.secondCall);
          expect(JSON.parse(response.text)).to.deep.equal(expectedAuthorizedDomainConfig);
          // Exact match on a single-tenant regional Cloud Run URL remains allowed.
          return request(authServer.server)
            .get('/config')
            .set('Host', 'my-svc-123.us-central1.run.app')
            .expect('Content-Type', /json/)
            .expect(200);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(expectedRegionalRunConfig);
          // Subdomains of authorizedDomains entries must not match (exact match only).
          return request(authServer.server)
            .get('/config')
            .set('Host', 'login.example.net')
            .expect('Content-Type', /json/)
            .expect(200);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(expectedUiConfig);
          // Suffix spoofing without a dot boundary must not match example.net.
          return request(authServer.server)
            .get('/config')
            .set('Host', 'evil-example.net')
            .expect('Content-Type', /json/)
            .expect(200);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(expectedUiConfig);
          // Subdomains under public or multi-tenant hosting suffixes must not match.
          return request(authServer.server)
            .get('/config')
            .set('Host', 'attacker.co.uk')
            .expect('Content-Type', /json/)
            .expect(200);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(expectedUiConfig);
          return request(authServer.server)
            .get('/config')
            .set('Host', 'attacker.github.io')
            .expect('Content-Type', /json/)
            .expect(200);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(expectedUiConfig);
          return request(authServer.server)
            .get('/config')
            .set('Host', 'attacker.vercel.app')
            .expect('Content-Type', /json/)
            .expect(200);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(expectedUiConfig);
          return request(authServer.server)
            .get('/config')
            .set('Host', 'attacker.gateway.dev')
            .expect('Content-Type', /json/)
            .expect(200);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(expectedUiConfig);
          return request(authServer.server)
            .get('/config')
            .set('Host', 'attacker.cloud.goog')
            .expect('Content-Type', /json/)
            .expect(200);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(expectedUiConfig);
          return request(authServer.server)
            .get('/config')
            .set('Host', 'evil.a.run.app')
            .expect('Content-Type', /json/)
            .expect(200);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(expectedUiConfig);
          return request(authServer.server)
            .get('/config')
            .set('Host', 'a.run.app')
            .expect('Content-Type', /json/)
            .expect(200);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(expectedUiConfig);
          return request(authServer.server)
            .get('/config')
            .set('Host', 'gateway.dev')
            .expect('Content-Type', /json/)
            .expect(200);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(expectedUiConfig);
          return request(authServer.server)
            .get('/config')
            .set('Host', 'cloud.goog')
            .expect('Content-Type', /json/)
            .expect(200);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(expectedUiConfig);
          return request(authServer.server)
            .get('/config')
            .set('Host', 'attacker-123.us-central1.run.app')
            .expect('Content-Type', /json/)
            .expect(200);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(expectedUiConfig);
          return request(authServer.server)
            .get('/config')
            .set('Host', 'attacker.uc.r.appspot.com')
            .expect('Content-Type', /json/)
            .expect(200);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(expectedUiConfig);
          return request(authServer.server)
            .get('/config')
            .set('Host', 'evil.hosted.app')
            .expect('Content-Type', /json/)
            .expect(200);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(expectedUiConfig);
          return request(authServer.server)
            .get('/config')
            .set('Host', 'evil-bucket.storage.googleapis.com')
            .expect('Content-Type', /json/)
            .expect(200);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(expectedUiConfig);
          return request(authServer.server)
            .get('/config')
            .set('Host', 'iap.googleapis.com')
            .expect('Content-Type', /json/)
            .expect(200);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(expectedUiConfig);
          return request(authServer.server)
            .get('/config')
            .set('Host', 'localhost')
            .expect('Content-Type', /json/)
            .expect(200);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(expectedUiConfig);
          return request(authServer.server)
            .get('/config')
            .set('Host', 'sub.localhost')
            .expect('Content-Type', /json/)
            .expect(200);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(expectedUiConfig);
          return request(authServer.server)
            .get('/config')
            .set('Host', '127.0.0.1')
            .expect('Content-Type', /json/)
            .expect(200);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(expectedUiConfig);
          return request(authServer.server)
            .get('/config')
            .set('Host', '[::1]')
            .expect('Content-Type', /json/)
            .expect(200);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(expectedUiConfig);
        });
    });

    it('wires real GcipHandler.getGcipConfig() authorizedDomains into /config allowlist via nock', () => {
      getGcipConfigStub.restore();
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      const getProjectIdStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectId')
        .resolves(PROJECT_ID);
      stubs.push(getProjectIdStub);
      const verifyBucketOwnershipStub =
        sinon.stub(storage.CloudStorageHandler.prototype, 'verifyBucketOwnership')
          .resolves();
      stubs.push(verifyBucketOwnershipStub);
      const readFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'readFile')
        .rejects(new Error('Not found'));
      stubs.push(readFileStub);
      const getTenantUiConfigStub = sinon.stub(gcip.GcipHandler.prototype, 'getTenantUiConfig');
      getTenantUiConfigStub.withArgs(`_${PROJECT_NUMBER}`).resolves(tenantUiConfigMap._);
      getTenantUiConfigStub.withArgs('tenantId1').resolves(tenantUiConfigMap.tenantId1);
      getTenantUiConfigStub.withArgs('tenantId2').resolves(tenantUiConfigMap.tenantId2);
      stubs.push(getTenantUiConfigStub);
      const listIapSettingsStub = sinon.stub(iap.IapSettingsHandler.prototype, 'listIapSettings')
        .resolves(iapSettings);
      stubs.push(listIapSettingsStub);

      const gcipScope = nock('https://identitytoolkit.googleapis.com', {
        reqheaders: {
          'Authorization': `Bearer ${METADATA_ACCESS_TOKEN}`,
        },
      }).get(`/admin/v2/projects/${PROJECT_ID}/config`)
        .reply(200, {
          client: {
            apiKey: API_KEY,
            firebaseSubdomain: AUTH_SUBDOMAIN,
          },
          authorizedDomains: [
            'nock-authorized.example.org',
            'example.net',
            'storage.googleapis.com',
          ],
        });
      const expectedNockAuthorizedConfig = new DefaultUiConfigBuilder(
        PROJECT_ID, 'nock-authorized.example.org', gcipConfig, tenantUiConfigMap).build();

      return request(authServer.server)
        .get('/config')
        .set('Host', 'nock-authorized.example.org')
        .expect('Cache-Control', 'no-store')
        .expect('Vary', 'Host, X-Forwarded-Host')
        .expect('Content-Type', /json/)
        .expect(200)
        .then((response) => {
          expect(gcipScope.isDone()).to.be.true;
          expect(JSON.parse(response.text)).to.deep.equal(expectedNockAuthorizedConfig);
          // Subdomain of authorizedDomains entry and googleapis.com must fall back to default.
          return request(authServer.server)
            .get('/config')
            .set('Host', 'sub.example.net')
            .expect('Content-Type', /json/)
            .expect(200);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(expectedUiConfig);
          return request(authServer.server)
            .get('/config')
            .set('Host', 'storage.googleapis.com')
            .expect('Content-Type', /json/)
            .expect(200);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(expectedUiConfig);
        });
    });

    it('honors X-Forwarded-Host only when it matches an exact HTTPS IAP loginPageUri hostname', () => {
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      const getProjectIdStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectId')
        .resolves(PROJECT_ID);
      stubs.push(getProjectIdStub);
      const verifyBucketOwnershipStub =
        sinon.stub(storage.CloudStorageHandler.prototype, 'verifyBucketOwnership')
          .resolves();
      stubs.push(verifyBucketOwnershipStub);
      const readFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'readFile')
        .rejects(new Error('Not found'));
      stubs.push(readFileStub);
      const getAuthorizedDomainsStub = sinon.stub(gcip.GcipHandler.prototype, 'getAuthorizedDomains')
        .returns(['custom-only.example.org', 'iap.googleapis.com']);
      stubs.push(getAuthorizedDomainsStub);
      const getTenantUiConfigStub = sinon.stub(gcip.GcipHandler.prototype, 'getTenantUiConfig');
      getTenantUiConfigStub.withArgs(`_${PROJECT_NUMBER}`).resolves(tenantUiConfigMap._);
      getTenantUiConfigStub.withArgs('tenantId1').resolves(tenantUiConfigMap.tenantId1);
      getTenantUiConfigStub.withArgs('tenantId2').resolves(tenantUiConfigMap.tenantId2);
      stubs.push(getTenantUiConfigStub);
      const listIapSettingsStub = sinon.stub(iap.IapSettingsHandler.prototype, 'listIapSettings')
        .resolves(iapSettings);
      stubs.push(listIapSettingsStub);
      const expectedAuthExampleConfig =
        new DefaultUiConfigBuilder(PROJECT_ID, 'auth.example.com', gcipConfig, tenantUiConfigMap).build();

      // Host-rewriting reverse proxy (e.g. Firebase Hosting) sends backend Host + custom loginPageUri in
      // X-Forwarded-Host; exact IAP loginPageUri host is honored without breaking same-origin authDomain.
      return request(authServer.server)
        .get('/config')
        .set('Host', 'custom-only.example.org')
        .set('X-Forwarded-Host', 'auth.example.com')
        .expect('Cache-Control', 'no-store')
        .expect('Content-Type', /json/)
        .expect(200)
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(expectedAuthExampleConfig);
          // Comma-separated proxy list with port suffix extracts the first host cleanly.
          return request(authServer.server)
            .get('/config')
            .set('Host', 'custom-only.example.org')
            .set('X-Forwarded-Host', 'auth.example.com:443, proxy.internal')
            .expect('Content-Type', /json/)
            .expect(200);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(expectedAuthExampleConfig);
          // X-Forwarded-Host matching only authorizedDomains (not IAP loginPageUri) must be ignored.
          return request(authServer.server)
            .get('/config')
            .set('Host', 'evil.example')
            .set('X-Forwarded-Host', 'custom-only.example.org')
            .expect('Content-Type', /json/)
            .expect(200);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(expectedUiConfig);
          // X-Forwarded-Host matching iap.googleapis.com must be ignored in favor of trusted Host.
          return request(authServer.server)
            .get('/config')
            .set('Host', HOST_NAME)
            .set('X-Forwarded-Host', 'iap.googleapis.com')
            .expect('Content-Type', /json/)
            .expect(200);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(expectedUiConfigWithHostNameAuthDomain);
          // Subdomain of loginPageUri or malformed port in X-Forwarded-Host must be ignored.
          return request(authServer.server)
            .get('/config')
            .set('Host', 'evil.example')
            .set('X-Forwarded-Host', 'sub.auth.example.com')
            .expect('Content-Type', /json/)
            .expect(200);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(expectedUiConfig);
          return request(authServer.server)
            .get('/config')
            .set('Host', 'evil.example')
            .set('X-Forwarded-Host', 'auth.example.com:invalid')
            .expect('Content-Type', /json/)
            .expect(200);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(expectedUiConfig);
        });
    });

    it('coalesces concurrent cold-start /config requests without cross-request authDomain leakage', () => {
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      const getProjectIdStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectId')
        .resolves(PROJECT_ID);
      stubs.push(getProjectIdStub);
      const verifyBucketOwnershipStub =
        sinon.stub(storage.CloudStorageHandler.prototype, 'verifyBucketOwnership')
          .resolves();
      stubs.push(verifyBucketOwnershipStub);
      let resolveIapSettings: (value: iap.IapSettings[]) => void;
      const deferredIapSettings = new Promise<iap.IapSettings[]>((resolve) => {
        resolveIapSettings = resolve;
      });
      let readFileCount = 0;
      const readFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'readFile')
        .callsFake(() => {
          readFileCount++;
          if (readFileCount === 3) {
            setImmediate(() => resolveIapSettings(iapSettings));
          }
          return Promise.reject(new Error('Not found'));
        });
      stubs.push(readFileStub);
      const getTenantUiConfigStub = sinon.stub(gcip.GcipHandler.prototype, 'getTenantUiConfig');
      getTenantUiConfigStub.withArgs(`_${PROJECT_NUMBER}`).resolves(tenantUiConfigMap._);
      getTenantUiConfigStub.withArgs('tenantId1').resolves(tenantUiConfigMap.tenantId1);
      getTenantUiConfigStub.withArgs('tenantId2').resolves(tenantUiConfigMap.tenantId2);
      stubs.push(getTenantUiConfigStub);
      const listIapSettingsStub = sinon.stub(iap.IapSettingsHandler.prototype, 'listIapSettings')
        .returns(deferredIapSettings);
      stubs.push(listIapSettingsStub);
      const expectedAuthExampleConfig =
        new DefaultUiConfigBuilder(PROJECT_ID, 'auth.example.com', gcipConfig, tenantUiConfigMap).build();

      const reqEvil = request(authServer.server)
        .get('/config')
        .set('Host', 'evil.example')
        .set('X-Forwarded-Host', 'attacker.example')
        .expect(200);
      const reqHostName = request(authServer.server)
        .get('/config')
        .set('Host', HOST_NAME)
        .expect(200);
      const reqAuthExample = request(authServer.server)
        .get('/config')
        .set('Host', 'auth.example.com')
        .expect(200);

      return Promise.all([reqEvil, reqHostName, reqAuthExample])
        .then(([resEvil, resHostName, resAuthExample]) => {
          expect(readFileStub).to.have.been.calledThrice;
          expect(listIapSettingsStub).to.have.been.calledOnce;
          expect(JSON.parse(resEvil.text)).to.deep.equal(expectedUiConfig);
          expect(JSON.parse(resHostName.text)).to.deep.equal(expectedUiConfigWithHostNameAuthDomain);
          expect(JSON.parse(resAuthExample.text)).to.deep.equal(expectedAuthExampleConfig);
        });
    });

    it('explicitly disables trust proxy even if the supplied Express app had it enabled', () => {
      authServer.stop();
      app = express();
      app.enable('trust proxy');
      authServer = new AuthServer(app);
      expect(app.get('trust proxy')).to.equal(false);

      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      const getProjectIdStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectId')
        .resolves(PROJECT_ID);
      stubs.push(getProjectIdStub);
      const verifyBucketOwnershipStub =
        sinon.stub(storage.CloudStorageHandler.prototype, 'verifyBucketOwnership')
          .resolves();
      stubs.push(verifyBucketOwnershipStub);
      const readFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'readFile')
        .rejects(new Error('Not found'));
      stubs.push(readFileStub);
      const getAuthorizedDomainsStub = sinon.stub(gcip.GcipHandler.prototype, 'getAuthorizedDomains')
        .returns(['custom-only.example.org']);
      stubs.push(getAuthorizedDomainsStub);
      const getTenantUiConfigStub = sinon.stub(gcip.GcipHandler.prototype, 'getTenantUiConfig');
      getTenantUiConfigStub.withArgs(`_${PROJECT_NUMBER}`).resolves(tenantUiConfigMap._);
      getTenantUiConfigStub.withArgs('tenantId1').resolves(tenantUiConfigMap.tenantId1);
      getTenantUiConfigStub.withArgs('tenantId2').resolves(tenantUiConfigMap.tenantId2);
      stubs.push(getTenantUiConfigStub);
      const listIapSettingsStub = sinon.stub(iap.IapSettingsHandler.prototype, 'listIapSettings')
        .resolves(iapSettings);
      stubs.push(listIapSettingsStub);

      return authServer.start().then(() => {
        return request(authServer.server)
          .get('/config')
          .set('Host', 'evil.example')
          .set('X-Forwarded-Host', 'custom-only.example.org')
          .expect(200)
          .then((response) => {
            expect(JSON.parse(response.text)).to.deep.equal(expectedUiConfig);
          });
      });
    });

    it('ignores non-HTTPS, non-default port, disallowed, and malformed loginPageUri values', () => {
      const mixedIapSettings = [
        {
          name: 'RESOURCE_HTTP',
          accessSettings: {
            gcipSettings: {
              tenantIds: [`_${PROJECT_NUMBER}`],
              loginPageUri: 'http://insecure.example.com/login',
            },
          },
        },
        {
          name: 'RESOURCE_PORT',
          accessSettings: {
            gcipSettings: {
              tenantIds: ['tenantId1'],
              loginPageUri: 'https://port.example.com:8443/login',
            },
          },
        },
        {
          name: 'RESOURCE_MALFORMED',
          accessSettings: {
            gcipSettings: {
              tenantIds: ['tenantId2'],
              loginPageUri: 'not-a-valid-url',
            },
          },
        },
        {
          name: 'RESOURCE_GOOGLEAPIS',
          accessSettings: {
            gcipSettings: {
              tenantIds: ['tenantId2'],
              loginPageUri: 'https://storage.googleapis.com/?apiKey=API_KEY',
            },
          },
        },
        {
          name: 'RESOURCE_BARE_SHARED_SUFFIX',
          accessSettings: {
            gcipSettings: {
              tenantIds: ['tenantId2'],
              loginPageUri: 'https://a.run.app/?apiKey=API_KEY',
            },
          },
        },
        {
          name: 'RESOURCE_VALID_443',
          accessSettings: {
            gcipSettings: {
              tenantIds: ['tenantId2'],
              loginPageUri: 'https://valid.example.com:443/login',
            },
          },
        },
      ];
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      const getProjectIdStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectId')
        .resolves(PROJECT_ID);
      stubs.push(getProjectIdStub);
      const verifyBucketOwnershipStub =
        sinon.stub(storage.CloudStorageHandler.prototype, 'verifyBucketOwnership')
          .resolves();
      stubs.push(verifyBucketOwnershipStub);
      const readFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'readFile')
        .rejects(new Error('Not found'));
      stubs.push(readFileStub);
      const getTenantUiConfigStub = sinon.stub(gcip.GcipHandler.prototype, 'getTenantUiConfig');
      getTenantUiConfigStub.withArgs(`_${PROJECT_NUMBER}`).resolves(tenantUiConfigMap._);
      getTenantUiConfigStub.withArgs('tenantId1').resolves(tenantUiConfigMap.tenantId1);
      getTenantUiConfigStub.withArgs('tenantId2').resolves(tenantUiConfigMap.tenantId2);
      stubs.push(getTenantUiConfigStub);
      const listIapSettingsStub = sinon.stub(iap.IapSettingsHandler.prototype, 'listIapSettings')
        .resolves(mixedIapSettings);
      stubs.push(listIapSettingsStub);
      const expectedValidConfig = new DefaultUiConfigBuilder(
        PROJECT_ID, 'valid.example.com', gcipConfig, tenantUiConfigMap).build();

      return request(authServer.server)
        .get('/config')
        .set('Host', 'insecure.example.com')
        .expect('Content-Type', /json/)
        .expect(200)
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(expectedUiConfig);
          return request(authServer.server)
            .get('/config')
            .set('Host', 'port.example.com')
            .expect('Content-Type', /json/)
            .expect(200);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(expectedUiConfig);
          return request(authServer.server)
            .get('/config')
            .set('Host', 'storage.googleapis.com')
            .set('X-Forwarded-Host', 'storage.googleapis.com')
            .expect('Content-Type', /json/)
            .expect(200);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(expectedUiConfig);
          return request(authServer.server)
            .get('/config')
            .set('Host', 'a.run.app')
            .set('X-Forwarded-Host', 'a.run.app')
            .expect('Content-Type', /json/)
            .expect(200);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(expectedUiConfig);
          return request(authServer.server)
            .get('/config')
            .set('Host', 'valid.example.com')
            .expect('Content-Type', /json/)
            .expect(200);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(expectedValidConfig);
        });
    });

    it('refuses to read config from squatted derived GCS bucket and falls back to default config via nock', () => {
      const bucketName = `gcip-iap-bucket-${K_CONFIGURATION}-${PROJECT_NUMBER}`;
      const attackerProjectNumber = '9999999999';
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      const getProjectIdStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectId')
        .resolves(PROJECT_ID);
      stubs.push(getProjectIdStub);
      const readFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'readFile');
      stubs.push(readFileStub);
      const consoleWarnStub = sinon.stub(console, 'warn');
      stubs.push(consoleWarnStub);
      const getTenantUiConfigStub = sinon.stub(gcip.GcipHandler.prototype, 'getTenantUiConfig');
      getTenantUiConfigStub.withArgs(`_${PROJECT_NUMBER}`).resolves(tenantUiConfigMap._);
      getTenantUiConfigStub.withArgs('tenantId1').resolves(tenantUiConfigMap.tenantId1);
      getTenantUiConfigStub.withArgs('tenantId2').resolves(tenantUiConfigMap.tenantId2);
      stubs.push(getTenantUiConfigStub);
      const listIapSettingsStub = sinon.stub(iap.IapSettingsHandler.prototype, 'listIapSettings')
        .resolves(iapSettings);
      stubs.push(listIapSettingsStub);

      const gcsScope = nock('https://storage.googleapis.com', {
        reqheaders: {
          'Authorization': `Bearer ${METADATA_ACCESS_TOKEN}`,
        },
      }).get(`/storage/v1/b/${bucketName}?fields=projectNumber`)
        .reply(200, {
          projectNumber: attackerProjectNumber,
        });

      return request(authServer.server)
        .get('/config')
        .set('Host', HOST_NAME)
        .expect('Content-Type', /json/)
        .expect(200)
        .then((response) => {
          expect(gcsScope.isDone()).to.be.true;
          expect(readFileStub).to.not.have.been.called;
          expect(consoleWarnStub).to.have.been.calledOnce;
          const warnPayload = JSON.parse(consoleWarnStub.firstCall.args[0]);
          expect(warnPayload.severity).to.equal('WARNING');
          expect(warnPayload.message).to.contain('project ownership verification');
          expect(JSON.parse(response.text)).to.deep.equal(expectedUiConfigWithHostNameAuthDomain);
        });
    });

    it('logs actionable warning and falls back to default config when ownership check returns 403 via nock', () => {
      const bucketName = `gcip-iap-bucket-${K_CONFIGURATION}-${PROJECT_NUMBER}`;
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      const getProjectIdStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectId')
        .resolves(PROJECT_ID);
      stubs.push(getProjectIdStub);
      const readFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'readFile');
      stubs.push(readFileStub);
      const consoleWarnStub = sinon.stub(console, 'warn');
      stubs.push(consoleWarnStub);
      const getTenantUiConfigStub = sinon.stub(gcip.GcipHandler.prototype, 'getTenantUiConfig');
      getTenantUiConfigStub.withArgs(`_${PROJECT_NUMBER}`).resolves(tenantUiConfigMap._);
      getTenantUiConfigStub.withArgs('tenantId1').resolves(tenantUiConfigMap.tenantId1);
      getTenantUiConfigStub.withArgs('tenantId2').resolves(tenantUiConfigMap.tenantId2);
      stubs.push(getTenantUiConfigStub);
      const listIapSettingsStub = sinon.stub(iap.IapSettingsHandler.prototype, 'listIapSettings')
        .resolves(iapSettings);
      stubs.push(listIapSettingsStub);

      const gcsScope = nock('https://storage.googleapis.com', {
        reqheaders: {
          'Authorization': `Bearer ${METADATA_ACCESS_TOKEN}`,
        },
      }).get(`/storage/v1/b/${bucketName}?fields=projectNumber`)
        .reply(403, {
          error: {
            code: 403,
            message: 'Caller does not have storage.buckets.get access.',
          },
        });

      return request(authServer.server)
        .get('/config')
        .set('Host', HOST_NAME)
        .expect('Content-Type', /json/)
        .expect(200)
        .then((response) => {
          expect(gcsScope.isDone()).to.be.true;
          expect(readFileStub).to.not.have.been.called;
          expect(consoleWarnStub).to.have.been.calledOnce;
          const warnPayload = JSON.parse(consoleWarnStub.firstCall.args[0]);
          expect(warnPayload.severity).to.equal('WARNING');
          expect(warnPayload.message).to.contain('storage.buckets.get');
          expect(warnPayload.message).to.contain('another project');
          expect(JSON.parse(response.text)).to.deep.equal(expectedUiConfigWithHostNameAuthDomain);
        });
    });

    it('falls back quietly without warning when derived bucket does not exist (404) via nock', () => {
      const bucketName = `gcip-iap-bucket-${K_CONFIGURATION}-${PROJECT_NUMBER}`;
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      const getProjectIdStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectId')
        .resolves(PROJECT_ID);
      stubs.push(getProjectIdStub);
      const readFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'readFile');
      stubs.push(readFileStub);
      const consoleWarnStub = sinon.stub(console, 'warn');
      stubs.push(consoleWarnStub);
      const getTenantUiConfigStub = sinon.stub(gcip.GcipHandler.prototype, 'getTenantUiConfig');
      getTenantUiConfigStub.withArgs(`_${PROJECT_NUMBER}`).resolves(tenantUiConfigMap._);
      getTenantUiConfigStub.withArgs('tenantId1').resolves(tenantUiConfigMap.tenantId1);
      getTenantUiConfigStub.withArgs('tenantId2').resolves(tenantUiConfigMap.tenantId2);
      stubs.push(getTenantUiConfigStub);
      const listIapSettingsStub = sinon.stub(iap.IapSettingsHandler.prototype, 'listIapSettings')
        .resolves(iapSettings);
      stubs.push(listIapSettingsStub);

      const gcsScope = nock('https://storage.googleapis.com', {
        reqheaders: {
          'Authorization': `Bearer ${METADATA_ACCESS_TOKEN}`,
        },
      }).get(`/storage/v1/b/${bucketName}?fields=projectNumber`)
        .reply(404, {
          error: {
            code: 404,
            message: 'The specified bucket does not exist.',
          },
        });

      return request(authServer.server)
        .get('/config')
        .set('Host', HOST_NAME)
        .expect('Content-Type', /json/)
        .expect(200)
        .then((response) => {
          expect(gcsScope.isDone()).to.be.true;
          expect(readFileStub).to.not.have.been.called;
          expect(consoleWarnStub).to.not.have.been.called;
          expect(JSON.parse(response.text)).to.deep.equal(expectedUiConfigWithHostNameAuthDomain);
        });
    });

    it('suppresses ownership 403 warning when readFile 403s after ownership verification or with GCS_BUCKET_NAME',
        () => {
      const forbiddenError = createError({
        error: {
          code: 403,
          message: 'Caller does not have storage.objects.get access.',
        },
      });
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      const getProjectIdStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectId')
        .resolves(PROJECT_ID);
      stubs.push(getProjectIdStub);
      const verifyBucketOwnershipStub =
        sinon.stub(storage.CloudStorageHandler.prototype, 'verifyBucketOwnership')
          .resolves();
      stubs.push(verifyBucketOwnershipStub);
      const readFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'readFile')
        .rejects(forbiddenError);
      stubs.push(readFileStub);
      const consoleWarnStub = sinon.stub(console, 'warn');
      stubs.push(consoleWarnStub);
      const getTenantUiConfigStub = sinon.stub(gcip.GcipHandler.prototype, 'getTenantUiConfig');
      getTenantUiConfigStub.withArgs(`_${PROJECT_NUMBER}`).resolves(tenantUiConfigMap._);
      getTenantUiConfigStub.withArgs('tenantId1').resolves(tenantUiConfigMap.tenantId1);
      getTenantUiConfigStub.withArgs('tenantId2').resolves(tenantUiConfigMap.tenantId2);
      stubs.push(getTenantUiConfigStub);
      const listIapSettingsStub = sinon.stub(iap.IapSettingsHandler.prototype, 'listIapSettings')
        .resolves(iapSettings);
      stubs.push(listIapSettingsStub);

      // Derived bucket: verifyBucketOwnership succeeds, then readFile returns 403 -> no ownership warning.
      return request(authServer.server)
        .get('/config')
        .set('Host', HOST_NAME)
        .expect('Content-Type', /json/)
        .expect(200)
        .then((response) => {
          expect(verifyBucketOwnershipStub).to.have.been.calledOnce;
          expect(readFileStub).to.have.been.calledOnce;
          expect(consoleWarnStub).to.not.have.been.called;
          expect(JSON.parse(response.text)).to.deep.equal(expectedUiConfigWithHostNameAuthDomain);

          // Explicit GCS_BUCKET_NAME: readFile returns 403 -> skips ownership check and logs no warning.
          authServer.stop();
          app = express();
          process.env.GCS_BUCKET_NAME = 'custom-bucket-name';
          authServer = new AuthServer(app);
          return authServer.start();
        })
        .then(() => {
          return request(authServer.server)
            .get('/config')
            .set('Host', HOST_NAME)
            .expect('Content-Type', /json/)
            .expect(200);
        })
        .then((response) => {
          expect(verifyBucketOwnershipStub).to.have.been.calledOnce;
          expect(readFileStub).to.have.been.calledTwice;
          expect(consoleWarnStub).to.not.have.been.called;
          expect(JSON.parse(response.text)).to.deep.equal(expectedUiConfigWithHostNameAuthDomain);
        });
    });

    it('throttles repeated derived-bucket ownership warnings per reason on an AuthServer instance', () => {
      const forbiddenError = createError({
        error: {
          code: 403,
          message: 'Caller does not have storage.buckets.get access.',
        },
      });
      const requesterPaysError = createError({
        error: {
          code: 400,
          message: 'Bucket is a requester pays bucket but no user project provided.',
        },
      });
      const ownershipError = storage.createBucketOwnershipError();
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      const getProjectIdStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectId')
        .resolves(PROJECT_ID);
      stubs.push(getProjectIdStub);
      const dateNowStub = sinon.stub(Date, 'now').returns(1000000);
      stubs.push(dateNowStub);
      const verifyBucketOwnershipStub =
        sinon.stub(storage.CloudStorageHandler.prototype, 'verifyBucketOwnership');
      verifyBucketOwnershipStub.onCall(0).rejects(ownershipError);
      verifyBucketOwnershipStub.onCall(1).rejects(ownershipError);
      verifyBucketOwnershipStub.onCall(2).rejects(forbiddenError);
      verifyBucketOwnershipStub.onCall(3).rejects(forbiddenError);
      verifyBucketOwnershipStub.onCall(4).rejects(requesterPaysError);
      verifyBucketOwnershipStub.onCall(5).rejects(requesterPaysError);
      verifyBucketOwnershipStub.onCall(6).rejects(ownershipError);
      verifyBucketOwnershipStub.onCall(7).rejects(ownershipError);
      verifyBucketOwnershipStub.onCall(8).rejects(ownershipError);
      stubs.push(verifyBucketOwnershipStub);
      const readFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'readFile');
      stubs.push(readFileStub);
      const consoleWarnStub = sinon.stub(console, 'warn');
      stubs.push(consoleWarnStub);
      const getTenantUiConfigStub = sinon.stub(gcip.GcipHandler.prototype, 'getTenantUiConfig');
      getTenantUiConfigStub.withArgs(`_${PROJECT_NUMBER}`).resolves(tenantUiConfigMap._);
      getTenantUiConfigStub.withArgs('tenantId1').resolves(tenantUiConfigMap.tenantId1);
      getTenantUiConfigStub.withArgs('tenantId2').resolves(tenantUiConfigMap.tenantId2);
      stubs.push(getTenantUiConfigStub);
      const listIapSettingsStub = sinon.stub(iap.IapSettingsHandler.prototype, 'listIapSettings')
        .resolves(iapSettings);
      stubs.push(listIapSettingsStub);

      // Call 1 (t=1000000): ownership mismatch -> logged (count 1).
      return request(authServer.server)
        .get('/config')
        .set('Host', HOST_NAME)
        .expect(200)
        .then(() => {
          expect(consoleWarnStub).to.have.callCount(1);
          // Call 2 (t=1000000 + THROTTLE - 1): ownership mismatch within window -> suppressed (count 1).
          dateNowStub.returns(1000000 + BUCKET_WARNING_THROTTLE_MS - 1);
          return request(authServer.server)
            .get('/config')
            .set('Host', HOST_NAME)
            .expect(200);
        })
        .then(() => {
          expect(consoleWarnStub).to.have.callCount(1);
          // Call 3 (monotonic, same t): ownership 403 -> distinct reason logged independently (count 2).
          return request(authServer.server)
            .get('/config')
            .set('Host', HOST_NAME)
            .expect(200);
        })
        .then(() => {
          expect(consoleWarnStub).to.have.callCount(2);
          // Call 4 (t=1000000 + THROTTLE): ownership 403 within its own window -> suppressed (count 2).
          dateNowStub.returns(1000000 + BUCKET_WARNING_THROTTLE_MS);
          return request(authServer.server)
            .get('/config')
            .set('Host', HOST_NAME)
            .expect(200);
        })
        .then(() => {
          expect(consoleWarnStub).to.have.callCount(2);
          // Call 5 (same t): non-404/non-403 verifyBucketOwnership error -> logged under ownership_error (count 3).
          return request(authServer.server)
            .get('/config')
            .set('Host', HOST_NAME)
            .expect(200);
        })
        .then(() => {
          expect(consoleWarnStub).to.have.callCount(3);
          // Call 6 (t + 1): ownership_error within window -> suppressed (count 3).
          dateNowStub.returns(1000000 + BUCKET_WARNING_THROTTLE_MS + 1);
          return request(authServer.server)
            .get('/config')
            .set('Host', HOST_NAME)
            .expect(200);
        })
        .then(() => {
          expect(consoleWarnStub).to.have.callCount(3);
          // Call 7 (throttle window elapsed for ownership_mismatch) -> logged again (count 4).
          return request(authServer.server)
            .get('/config')
            .set('Host', HOST_NAME)
            .expect(200);
        })
        .then(() => {
          expect(consoleWarnStub).to.have.callCount(4);
          // Call 8 (clock jumps backward below lastLogged) -> logs and resets timestamp to 500000 (count 5).
          dateNowStub.returns(500000);
          return request(authServer.server)
            .get('/config')
            .set('Host', HOST_NAME)
            .expect(200);
        })
        .then(() => {
          expect(consoleWarnStub).to.have.callCount(5);
          // Call 9 (within new throttle window after reset to 500000) -> suppressed (count 5).
          dateNowStub.returns(500000 + BUCKET_WARNING_THROTTLE_MS - 1);
          return request(authServer.server)
            .get('/config')
            .set('Host', HOST_NAME)
            .expect(200);
        })
        .then(() => {
          expect(consoleWarnStub).to.have.callCount(5);
          expect(readFileStub).to.not.have.been.called;
        });
    });

    it('treats whitespace-only GCS_BUCKET_NAME as unset and trims surrounding whitespace', () => {
      const derivedBucketName = `gcip-iap-bucket-${K_CONFIGURATION}-${PROJECT_NUMBER}`;
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      const verifyBucketOwnershipStub =
        sinon.stub(storage.CloudStorageHandler.prototype, 'verifyBucketOwnership')
          .resolves();
      stubs.push(verifyBucketOwnershipStub);
      const readFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'readFile')
        .resolves(expectedUiConfig);
      stubs.push(readFileStub);

      process.env.GCS_BUCKET_NAME = '   \t\n  ';
      return request(authServer.server)
        .get('/config')
        .expect(200)
        .then(() => {
          expect(verifyBucketOwnershipStub).to.have.been.calledOnce
            .and.calledWith(derivedBucketName, PROJECT_NUMBER);
          expect(readFileStub).to.have.been.calledOnce
            .and.calledWith(derivedBucketName, 'config.json');

          // Now restart with padded GCS_BUCKET_NAME -> trimmed and skips ownership check.
          authServer.stop();
          app = express();
          process.env.GCS_BUCKET_NAME = '  custom-bucket-trimmed \n';
          authServer = new AuthServer(app);
          return authServer.start();
        })
        .then(() => {
          return request(authServer.server)
            .get('/config')
            .expect(200);
        })
        .then(() => {
          expect(verifyBucketOwnershipStub).to.have.been.calledOnce;
          expect(readFileStub).to.have.been.calledTwice;
          expect(readFileStub.secondCall).to.have.been.calledWith('custom-bucket-trimmed', 'config.json');
        });
    });
  });

  describe('responds to /get_admin_config', () => {
    const gcipConfig = {
      apiKey: API_KEY,
      authDomain: `${AUTH_SUBDOMAIN}.firebaseapp.com`,
    };
    const iapSettings = [
      {
        name: 'RESOURCE_NAME1',
        accessSettings: {
          gcipSettings: {
            tenantIds: [`_${PROJECT_NUMBER}`],
            loginPageUri: 'https://auth.example.com/login',
          },
        },
      },
      {
        name: 'RESOURCE_NAME2',
        accessSettings: {
          gcipSettings: {
            tenantIds: ['tenantId1', 'tenantId2'],
            loginPageUri: `https://${HOST_NAME}/login`,
          },
        },
      },
      {
        name: 'RESOURCE_NAME3',
        accessSettings: {},
      },
    ];
    const tenantUiConfigMap = {
      _: {
        fullLabel: 'ABCD Portal',
        displayName: 'ABCD',
        signInOptions: [
          {provider: 'facebook.com'},
          {provider: 'twitter.com'},
        ],
      },
      tenantId1: {
        fullLabel: 'Tenant 1',
        displayName: 'Tenant-display-name-1',
        signInOptions: [
          {provider: 'password'},
          {
            provider: 'saml.idp2',
            providerName: 'saml-display-name-2',
          },
        ],
      },
      tenantId2: {
        fullLabel: 'Tenant 2',
        displayName: 'Tenant-display-name-2',
        signInOptions: [
          {provider: 'microsoft.com'},
          {
            provider: 'oidc.idp3',
            providerName: 'oidc-display-name-3',
          },
        ],
      },
    };
    const emptyListBucketsResponse = {
      kind: 'storage#buckets',
      items: [],
    };
    const listBucketsResponse = {
      kind: 'storage#buckets',
      items: [
        {
          kind: 'storage#bucket',
          selfLink: 'https://www.googleapis.com/storage/v1/b/foo-bar-static-files',
          id: 'foo-bar-static-files',
          name: 'foo-bar-static-files',
          projectNumber: PROJECT_NUMBER,
          metageneration: '1',
          location: 'US',
          storageClass: 'STANDARD',
          etag: 'CAE=',
          defaultEventBasedHold: false,
          timeCreated: '2020-04-30T21:28:34.181Z',
          updated: '2020-04-30T21:28:34.181Z',
          iamConfiguration: {
            bucketPolicyOnly: {
              enabled: false
            },
            uniformBucketLevelAccess: {
              enabled: false
            }
          },
          locationType: 'multi-region',
        },
        {
          kind: 'storage#bucket',
          selfLink: 'https://www.googleapis.com/storage/v1/b/hello-world.appspot.com',
          id: 'hello-world.appspot.com',
          name: 'hello-world.appspot.com',
          projectNumber: PROJECT_NUMBER,
          metageneration: '1',
          location: 'US',
          storageClass: 'STANDARD',
          etag: 'CAE=',
          timeCreated: '2019-03-29T01:12:31.813Z',
          updated: '2019-03-29T01:12:31.813Z',
          iamConfiguration: {
            bucketPolicyOnly: {
              enabled: false,
            },
            uniformBucketLevelAccess: {
              enabled: false,
            },
          },
          locationType: 'multi-region',
        },
      ],
    };
    const expectedUiConfig =
        new DefaultUiConfigBuilder(PROJECT_ID, '', gcipConfig, tenantUiConfigMap).build();
    const expectedUiConfigWithHostNameAuthDomain =
        new DefaultUiConfigBuilder(PROJECT_ID, HOST_NAME, gcipConfig, tenantUiConfigMap).build();

    it('returns 404 when ALLOW_ADMIN environment variable is false', () => {
      const personalAccessToken = 'PERSONAL_ACCESS_TOKEN';
      // Restart server with ALLOW_ADMIN variable set to false.
      authServer.stop();
      app = express();
      process.env.ALLOW_ADMIN = 'false';
      authServer = new AuthServer(app);

      return authServer.start().then(() => {
        return request(authServer.server)
          .get('/get_admin_config')
          .set({'Authorization': `Bearer ${personalAccessToken}`})
          .expect('Content-Type', /html/)
          .expect(404);
      });
    });

    it('responds with config file from GCS if found', () => {
      const personalAccessToken = 'PERSONAL_ACCESS_TOKEN';
      const fileName = 'config.json';
      const bucketName = `gcip-iap-bucket-${K_CONFIGURATION}-${PROJECT_NUMBER}`;
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      const getProjectIdStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectId')
        .resolves(PROJECT_ID);
      stubs.push(getProjectIdStub);
      const verifyBucketOwnershipStub =
        sinon.stub(storage.CloudStorageHandler.prototype, 'verifyBucketOwnership')
          .resolves();
      stubs.push(verifyBucketOwnershipStub);
      const readFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'readFile')
        .resolves(expectedUiConfig);
      stubs.push(readFileStub);

      return request(authServer.server)
        .get('/get_admin_config')
        .set({'Authorization': `Bearer ${personalAccessToken}`})
        .expect('Content-Type', /json/)
        .expect(200)
        .then((response) => {
          // Confirm API handlers initialized with MetadataServer.
          // This confirms that API handlers will log operations using MetadataServer#log.
          assertApiHandlerInitializedWithMetadataServer(cloudStorageHandlerSpy, metadataServerSpy);
          // CloudStorageHandler initialized with expected personal OAuth access token.
          expect(cloudStorageHandlerSpy).to.have.been.calledOnce;
          expect(cloudStorageHandlerSpy.getCall(0).args[1].getAccessToken())
            .to.eventually.equal(personalAccessToken);
          // Metadata server initialized with expected OAuth scopes.
          expect(metadataServerSpy).to.have.been.calledOnce
            .and.calledWith(AUTH_SERVER_SCOPES);
          // verifyBucketOwnership called before readFile for derived bucket.
          expect(verifyBucketOwnershipStub).to.have.been.calledOnce
            .and.calledWith(bucketName, PROJECT_NUMBER);
          // readFile called.
          expect(readFileStub).to.have.been.calledOnce.and.calledWith(bucketName, fileName)
            .and.calledAfter(verifyBucketOwnershipStub);
          expect(response.text).to.equal(JSON.stringify(expectedUiConfig));
        });
    });

    it('responds with config file from GCS using environment variable name if found', () => {
      process.env.GCS_BUCKET_NAME = 'custom-bucket-name';
      const personalAccessToken = 'PERSONAL_ACCESS_TOKEN';
      const fileName = 'config.json';
      const bucketName = process.env.GCS_BUCKET_NAME;
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      const getProjectIdStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectId')
        .resolves(PROJECT_ID);
      stubs.push(getProjectIdStub);
      const verifyBucketOwnershipStub =
        sinon.stub(storage.CloudStorageHandler.prototype, 'verifyBucketOwnership');
      stubs.push(verifyBucketOwnershipStub);
      const readFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'readFile')
        .resolves(expectedUiConfig);
      stubs.push(readFileStub);

      return request(authServer.server)
        .get('/get_admin_config')
        .set({'Authorization': `Bearer ${personalAccessToken}`})
        .expect('Content-Type', /json/)
        .expect(200)
        .then((response) => {
          // Confirm API handlers initialized with MetadataServer.
          // This confirms that API handlers will log operations using MetadataServer#log.
          assertApiHandlerInitializedWithMetadataServer(cloudStorageHandlerSpy, metadataServerSpy);
          // CloudStorageHandler initialized with expected personal OAuth access token.
          expect(cloudStorageHandlerSpy).to.have.been.calledOnce;
          expect(cloudStorageHandlerSpy.getCall(0).args[1].getAccessToken())
            .to.eventually.equal(personalAccessToken);
          // Metadata server initialized with expected OAuth scopes.
          expect(metadataServerSpy).to.have.been.calledOnce
            .and.calledWith(AUTH_SERVER_SCOPES);
          // Explicit GCS_BUCKET_NAME skips derived-bucket ownership check.
          expect(verifyBucketOwnershipStub).to.not.have.been.called;
          // readFile called.
          expect(readFileStub).to.have.been.calledOnce.and.calledWith(bucketName, fileName);
          expect(response.text).to.equal(JSON.stringify(expectedUiConfig));
        });
    });

    it('returns sanitized 403 error if GCS read file fails with permission denied', () => {
      const upstreamErrorResponse = {
        error: {
          code: 403,
          status: 'PERMISSION_DENIED',
          message: `user@example.com does not have storage.objects.get access in project ${PROJECT_NUMBER}.`,
        },
      };
      const upstreamError = createError(upstreamErrorResponse);
      const personalAccessToken = 'PERSONAL_ACCESS_TOKEN';
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      const getProjectIdStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectId')
        .resolves(PROJECT_ID);
      stubs.push(getProjectIdStub);
      const verifyBucketOwnershipStub =
        sinon.stub(storage.CloudStorageHandler.prototype, 'verifyBucketOwnership')
          .resolves();
      stubs.push(verifyBucketOwnershipStub);
      const readFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'readFile')
        .rejects(upstreamError);
      stubs.push(readFileStub);

      return request(authServer.server)
        .get('/get_admin_config')
        .set({'Authorization': `Bearer ${personalAccessToken}`})
        .expect('Content-Type', /json/)
        .expect(403)
        .then((response) => {
          expect(response.text).to.equal(JSON.stringify(ERROR_MAP.PERMISSION_DENIED));
          expect(response.text).to.not.contain(PROJECT_NUMBER);
        });
    });

    it('returns expected error if project number is not determined', () => {
      const expectedError = new Error('Project number not determined');
      const expectedResponse = {
        error: {
          code: 500,
          status: 'UNKNOWN',
          message: 'Project number not determined',
        },
      };
      const personalAccessToken = 'PERSONAL_ACCESS_TOKEN';
      const getProjectIdStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectId')
        .resolves(PROJECT_ID);
      stubs.push(getProjectIdStub);
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .rejects(expectedError);
      stubs.push(getProjectNumberStub);

      return request(authServer.server)
        .get('/get_admin_config')
        .set({'Authorization': `Bearer ${personalAccessToken}`})
        .expect('Content-Type', /json/)
        .expect(500)
        .then((response) => {
          expect(response.text).to.equal(JSON.stringify(expectedResponse));
        });
    });

    it('returns expected error if project ID is not determined', () => {
      const expectedError = new Error('Project ID not determined');
      const expectedResponse = {
        error: {
          code: 500,
          status: 'UNKNOWN',
          message: 'Project ID not determined',
        },
      };
      const personalAccessToken = 'PERSONAL_ACCESS_TOKEN';
      const getProjectIdStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectId')
        .rejects(expectedError);
      stubs.push(getProjectIdStub);
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      const verifyBucketOwnershipStub =
        sinon.stub(storage.CloudStorageHandler.prototype, 'verifyBucketOwnership')
          .resolves();
      stubs.push(verifyBucketOwnershipStub);
      const readFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'readFile')
        .rejects(new Error('Not found'));
      stubs.push(readFileStub);

      return request(authServer.server)
        .get('/get_admin_config')
        .set({'Authorization': `Bearer ${personalAccessToken}`})
        .expect('Content-Type', /json/)
        .expect(500)
        .then((response) => {
          expect(response.text).to.equal(JSON.stringify(expectedResponse));
        });
    });

    it('returns expected error if access token is missing', () => {
      // Simulate request with no authorization header.
      return request(authServer.server)
        .get('/get_admin_config')
        .expect('Cache-Control', 'no-store')
        .expect('Vary', 'Authorization, Host, X-Forwarded-Host')
        .expect('Content-Type', /json/)
        .expect(401)
        .then((response) => {
          expect(response.text).to.equal(JSON.stringify(ERROR_MAP.UNAUTHENTICATED));
        });
    });

    it('responds with default config file if readFile 404s', () => {
      // HTTP status code alone should be sufficient to inform that the file is not found.
      const notFoundError = {
        statusCode: 404,
        message: 'Unexpected message',
      };
      const personalAccessToken = 'PERSONAL_ACCESS_TOKEN';
      const fileName = 'config.json';
      const bucketName = `gcip-iap-bucket-${K_CONFIGURATION}-${PROJECT_NUMBER}`;
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      const getProjectIdStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectId')
        .resolves(PROJECT_ID);
      stubs.push(getProjectIdStub);
      const verifyBucketOwnershipStub =
        sinon.stub(storage.CloudStorageHandler.prototype, 'verifyBucketOwnership')
          .resolves();
      stubs.push(verifyBucketOwnershipStub);
      const readFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'readFile')
        .rejects(notFoundError);
      stubs.push(readFileStub);
      const listBucketsStub = sinon.stub(storage.CloudStorageHandler.prototype, 'listBuckets')
        .resolves(listBucketsResponse);
      stubs.push(listBucketsStub);
      const getTenantUiConfigStub = sinon.stub(gcip.GcipHandler.prototype, 'getTenantUiConfig');
      getTenantUiConfigStub.withArgs(`_${PROJECT_NUMBER}`).resolves(tenantUiConfigMap._);
      getTenantUiConfigStub.withArgs('tenantId1').resolves(tenantUiConfigMap.tenantId1);
      getTenantUiConfigStub.withArgs('tenantId2').resolves(tenantUiConfigMap.tenantId2);
      stubs.push(getTenantUiConfigStub);
      const listIapSettingsStub = sinon.stub(iap.IapSettingsHandler.prototype, 'listIapSettings')
        .resolves(iapSettings);
      stubs.push(listIapSettingsStub);

      return request(authServer.server)
        .get('/get_admin_config')
        .set({'Authorization': `Bearer ${personalAccessToken}`, 'Host': HOST_NAME})
        .expect('Content-Type', /json/)
        .expect(200)
        .then((response) => {
          // Confirm API handlers initialized with MetadataServer.
          // This confirms that API handlers will log operations using MetadataServer#log.
          assertApiHandlerInitializedWithMetadataServer(cloudStorageHandlerSpy, metadataServerSpy);
          assertApiHandlerInitializedWithMetadataServer(gcipHandlerSpy, metadataServerSpy);
          assertApiHandlerInitializedWithMetadataServer(iapSettingsHandlerSpy, metadataServerSpy);
          // CloudStorageHandler initialized with expected OAuth access token.
          expect(cloudStorageHandlerSpy).to.have.been.calledOnce;
          expect(cloudStorageHandlerSpy.getCall(0).args[1].getAccessToken())
            .to.eventually.equal(personalAccessToken);
          // gcipHandler and iapSettingsHandler initialized with expected Matadata OAuth access token.
          expect(gcipHandlerSpy).to.have.been.calledOnce;
          expect(gcipHandlerSpy.getCall(0).args[1].getAccessToken())
            .to.eventually.equal(METADATA_ACCESS_TOKEN);
          expect(iapSettingsHandlerSpy).to.have.been.calledOnce;
          expect(iapSettingsHandlerSpy.getCall(0).args[1].getAccessToken())
            .to.eventually.equal(METADATA_ACCESS_TOKEN);
          // Metadata server initialized with expected OAuth scopes.
          expect(metadataServerSpy).to.have.been.calledOnce
            .and.calledWith(AUTH_SERVER_SCOPES);
          // readFile called.
          expect(readFileStub).to.have.been.calledOnce.and.calledWith(bucketName, fileName);
          // listBuckets called.
          expect(listBucketsStub).to.have.been.calledOnce;
          // getGcipConfig called next.
          expect(getGcipConfigStub).to.have.been.calledTwice.and.calledAfter(readFileStub);
          // listIapSettings called next.
          expect(listIapSettingsStub).to.have.been.calledOnce.and.calledAfter(getGcipConfigStub);
          // getTenantUiConfig called thrice.
          expect(getTenantUiConfigStub).to.have.been.calledThrice.and.calledAfter(listIapSettingsStub);
          // Expected default config returned.
          expect(JSON.parse(response.text)).to.deep.equal(expectedUiConfigWithHostNameAuthDomain);
        });
    });

    it('responds with default config file if file not found in GCS', () => {
      const personalAccessToken = 'PERSONAL_ACCESS_TOKEN';
      const fileName = 'config.json';
      const bucketName = `gcip-iap-bucket-${K_CONFIGURATION}-${PROJECT_NUMBER}`;
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      const getProjectIdStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectId')
        .resolves(PROJECT_ID);
      stubs.push(getProjectIdStub);
      const verifyBucketOwnershipStub =
        sinon.stub(storage.CloudStorageHandler.prototype, 'verifyBucketOwnership')
          .resolves();
      stubs.push(verifyBucketOwnershipStub);
      const readFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'readFile')
        .rejects(new Error('Not found'));
      stubs.push(readFileStub);
      const listBucketsStub = sinon.stub(storage.CloudStorageHandler.prototype, 'listBuckets')
        .resolves(listBucketsResponse);
      stubs.push(listBucketsStub);
      const getTenantUiConfigStub = sinon.stub(gcip.GcipHandler.prototype, 'getTenantUiConfig');
      getTenantUiConfigStub.withArgs(`_${PROJECT_NUMBER}`).resolves(tenantUiConfigMap._);
      getTenantUiConfigStub.withArgs('tenantId1').resolves(tenantUiConfigMap.tenantId1);
      getTenantUiConfigStub.withArgs('tenantId2').resolves(tenantUiConfigMap.tenantId2);
      stubs.push(getTenantUiConfigStub);
      const listIapSettingsStub = sinon.stub(iap.IapSettingsHandler.prototype, 'listIapSettings')
        .resolves(iapSettings);
      stubs.push(listIapSettingsStub);

      return request(authServer.server)
        .get('/get_admin_config')
        .set({'Authorization': `Bearer ${personalAccessToken}`, 'Host': HOST_NAME})
        .expect('Content-Type', /json/)
        .expect(200)
        .then((response) => {
          // Confirm API handlers initialized with MetadataServer.
          // This confirms that API handlers will log operations using MetadataServer#log.
          assertApiHandlerInitializedWithMetadataServer(cloudStorageHandlerSpy, metadataServerSpy);
          assertApiHandlerInitializedWithMetadataServer(gcipHandlerSpy, metadataServerSpy);
          assertApiHandlerInitializedWithMetadataServer(iapSettingsHandlerSpy, metadataServerSpy);
          // CloudStorageHandler initialized with expected OAuth access token.
          expect(cloudStorageHandlerSpy).to.have.been.calledOnce;
          expect(cloudStorageHandlerSpy.getCall(0).args[1].getAccessToken())
            .to.eventually.equal(personalAccessToken);
          // gcipHandler and iapSettingsHandler initialized with expected Matadata OAuth access token.
          expect(gcipHandlerSpy).to.have.been.calledOnce;
          expect(gcipHandlerSpy.getCall(0).args[1].getAccessToken())
            .to.eventually.equal(METADATA_ACCESS_TOKEN);
          expect(iapSettingsHandlerSpy).to.have.been.calledOnce;
          expect(iapSettingsHandlerSpy.getCall(0).args[1].getAccessToken())
            .to.eventually.equal(METADATA_ACCESS_TOKEN);
          // Metadata server initialized with expected OAuth scopes.
          expect(metadataServerSpy).to.have.been.calledOnce
            .and.calledWith(AUTH_SERVER_SCOPES);
          // readFile called.
          expect(readFileStub).to.have.been.calledOnce.and.calledWith(bucketName, fileName);
          // listBuckets called.
          expect(listBucketsStub).to.have.been.calledOnce;
          // getGcipConfig called next.
          expect(getGcipConfigStub).to.have.been.calledTwice.and.calledAfter(readFileStub);
          // listIapSettings called next.
          expect(listIapSettingsStub).to.have.been.calledOnce.and.calledAfter(getGcipConfigStub);
          // getTenantUiConfig called thrice.
          expect(getTenantUiConfigStub).to.have.been.calledThrice.and.calledAfter(listIapSettingsStub);
          // Expected default config returned.
          expect(JSON.parse(response.text)).to.deep.equal(expectedUiConfigWithHostNameAuthDomain);
        });
    });

    it('validates Host and X-Forwarded-Host when falling back to default config', () => {
      const personalAccessToken = 'PERSONAL_ACCESS_TOKEN';
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      const getProjectIdStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectId')
        .resolves(PROJECT_ID);
      stubs.push(getProjectIdStub);
      const verifyBucketOwnershipStub =
        sinon.stub(storage.CloudStorageHandler.prototype, 'verifyBucketOwnership')
          .resolves();
      stubs.push(verifyBucketOwnershipStub);
      const readFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'readFile')
        .rejects(new Error('Not found'));
      stubs.push(readFileStub);
      const listBucketsStub = sinon.stub(storage.CloudStorageHandler.prototype, 'listBuckets')
        .resolves(listBucketsResponse);
      stubs.push(listBucketsStub);
      const getAuthorizedDomainsStub = sinon.stub(gcip.GcipHandler.prototype, 'getAuthorizedDomains')
        .returns(['custom-only.example.org']);
      stubs.push(getAuthorizedDomainsStub);
      const getTenantUiConfigStub = sinon.stub(gcip.GcipHandler.prototype, 'getTenantUiConfig');
      getTenantUiConfigStub.withArgs(`_${PROJECT_NUMBER}`).resolves(tenantUiConfigMap._);
      getTenantUiConfigStub.withArgs('tenantId1').resolves(tenantUiConfigMap.tenantId1);
      getTenantUiConfigStub.withArgs('tenantId2').resolves(tenantUiConfigMap.tenantId2);
      stubs.push(getTenantUiConfigStub);
      const listIapSettingsStub = sinon.stub(iap.IapSettingsHandler.prototype, 'listIapSettings')
        .resolves(iapSettings);
      stubs.push(listIapSettingsStub);
      const expectedAuthExampleConfig =
        new DefaultUiConfigBuilder(PROJECT_ID, 'auth.example.com', gcipConfig, tenantUiConfigMap).build();

      return request(authServer.server)
        .get('/get_admin_config')
        .set({
          'Authorization': `Bearer ${personalAccessToken}`,
          'Host': 'evil.example',
          'X-Forwarded-Host': 'custom-only.example.org',
        })
        .expect('Cache-Control', 'no-store')
        .expect('Vary', 'Authorization, Host, X-Forwarded-Host')
        .expect('Content-Type', /json/)
        .expect(200)
        .then((response) => {
          // X-Forwarded-Host matching only authorizedDomains (not loginPageUri) is ignored.
          expect(JSON.parse(response.text)).to.deep.equal(expectedUiConfig);
          return request(authServer.server)
            .get('/get_admin_config')
            .set({
              'Authorization': `Bearer ${personalAccessToken}`,
              'Host': HOST_NAME,
              'X-Forwarded-Host': 'attacker.example',
            })
            .expect('Cache-Control', 'no-store')
            .expect('Vary', 'Authorization, Host, X-Forwarded-Host')
            .expect('Content-Type', /json/)
            .expect(200);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(expectedUiConfigWithHostNameAuthDomain);
          // Exact IAP loginPageUri hostname in X-Forwarded-Host is honored for Host-rewriting proxies.
          return request(authServer.server)
            .get('/get_admin_config')
            .set({
              'Authorization': `Bearer ${personalAccessToken}`,
              'Host': 'custom-only.example.org',
              'X-Forwarded-Host': 'auth.example.com',
            })
            .expect('Cache-Control', 'no-store')
            .expect('Vary', 'Authorization, Host, X-Forwarded-Host')
            .expect('Content-Type', /json/)
            .expect(200);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(expectedAuthExampleConfig);
        });
    });

    it('responds with sanitized 403 if file not found in GCS and user does not have list permission', () => {
      const upstreamErrorResponse = {
        error: {
          code: 403,
          message: `EMAIL does not have storage.buckets.list access to project ${PROJECT_NUMBER}.`,
        },
      };
      const upstreamError = createError(upstreamErrorResponse);
      const personalAccessToken = 'PERSONAL_ACCESS_TOKEN';
      const fileName = 'config.json';
      const bucketName = `gcip-iap-bucket-${K_CONFIGURATION}-${PROJECT_NUMBER}`;
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      const getProjectIdStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectId')
        .resolves(PROJECT_ID);
      stubs.push(getProjectIdStub);
      const verifyBucketOwnershipStub =
        sinon.stub(storage.CloudStorageHandler.prototype, 'verifyBucketOwnership')
          .resolves();
      stubs.push(verifyBucketOwnershipStub);
      const readFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'readFile')
        .rejects(new Error('Not found'));
      stubs.push(readFileStub);
      const listBucketsStub = sinon.stub(storage.CloudStorageHandler.prototype, 'listBuckets')
        .rejects(upstreamError);
      stubs.push(listBucketsStub);
      const getTenantUiConfigStub = sinon.stub(gcip.GcipHandler.prototype, 'getTenantUiConfig');
      getTenantUiConfigStub.withArgs(`_${PROJECT_NUMBER}`).resolves(tenantUiConfigMap._);
      getTenantUiConfigStub.withArgs('tenantId1').resolves(tenantUiConfigMap.tenantId1);
      getTenantUiConfigStub.withArgs('tenantId2').resolves(tenantUiConfigMap.tenantId2);
      stubs.push(getTenantUiConfigStub);
      const listIapSettingsStub = sinon.stub(iap.IapSettingsHandler.prototype, 'listIapSettings')
        .resolves(iapSettings);
      stubs.push(listIapSettingsStub);

      return request(authServer.server)
        .get('/get_admin_config')
        .set({'Authorization': `Bearer ${personalAccessToken}`})
        .expect('Content-Type', /json/)
        .expect(403)
        .then((response) => {
          // Confirm API handlers initialized with MetadataServer.
          // This confirms that API handlers will log operations using MetadataServer#log.
          assertApiHandlerInitializedWithMetadataServer(cloudStorageHandlerSpy, metadataServerSpy);
          assertApiHandlerInitializedWithMetadataServer(gcipHandlerSpy, metadataServerSpy);
          assertApiHandlerInitializedWithMetadataServer(iapSettingsHandlerSpy, metadataServerSpy);
          // CloudStorageHandler initialized with expected OAuth access token.
          expect(cloudStorageHandlerSpy).to.have.been.calledOnce;
          expect(cloudStorageHandlerSpy.getCall(0).args[1].getAccessToken())
            .to.eventually.equal(personalAccessToken);
          // gcipHandler and iapSettingsHandler initialized with expected OAuth access token.
          expect(gcipHandlerSpy).to.have.been.calledOnce;
          expect(gcipHandlerSpy.getCall(0).args[1].getAccessToken())
            .to.eventually.equal(METADATA_ACCESS_TOKEN);
          expect(iapSettingsHandlerSpy).to.have.been.calledOnce;
          expect(iapSettingsHandlerSpy.getCall(0).args[1].getAccessToken())
            .to.eventually.equal(METADATA_ACCESS_TOKEN);
          // Metadata server initialized with expected OAuth scopes.
          expect(metadataServerSpy).to.have.been.calledOnce
            .and.calledWith(AUTH_SERVER_SCOPES);
          // verifyBucketOwnership called before readFile.
          expect(verifyBucketOwnershipStub).to.have.been.calledOnce
            .and.calledWith(bucketName, PROJECT_NUMBER);
          // readFile called.
          expect(readFileStub).to.have.been.calledOnce.and.calledWith(bucketName, fileName)
            .and.calledAfter(verifyBucketOwnershipStub);
          // listBuckets called.
          expect(listBucketsStub).to.have.been.calledOnce;
          // getGcipConfig called next.
          expect(getGcipConfigStub).to.have.been.calledOnce;
          expect(response.text).to.equal(JSON.stringify(ERROR_MAP.PERMISSION_DENIED));
          expect(response.text).to.not.contain(PROJECT_NUMBER);
        });
    });

    it('responds with empty object if file not found in GCS and IAP not enabled', () => {
      const personalAccessToken = 'PERSONAL_ACCESS_TOKEN';
      const fileName = 'config.json';
      const bucketName = `gcip-iap-bucket-${K_CONFIGURATION}-${PROJECT_NUMBER}`;
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      const getProjectIdStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectId')
        .resolves(PROJECT_ID);
      stubs.push(getProjectIdStub);
      const verifyBucketOwnershipStub =
        sinon.stub(storage.CloudStorageHandler.prototype, 'verifyBucketOwnership')
          .resolves();
      stubs.push(verifyBucketOwnershipStub);
      const readFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'readFile')
        .rejects(new Error('Not found'));
      stubs.push(readFileStub);
      const listBucketsStub = sinon.stub(storage.CloudStorageHandler.prototype, 'listBuckets')
        .resolves(emptyListBucketsResponse);
      stubs.push(listBucketsStub);
      const listIapSettingsStub = sinon.stub(iap.IapSettingsHandler.prototype, 'listIapSettings')
        .rejects(new Error('some error'));
      stubs.push(listIapSettingsStub);

      return request(authServer.server)
        .get('/get_admin_config')
        .set({'Authorization': `Bearer ${personalAccessToken}`})
        .expect('Content-Type', /json/)
        .expect(200)
        .then((response) => {
          // Confirm API handlers initialized with MetadataServer.
          // This confirms that API handlers will log operations using MetadataServer#log.
          assertApiHandlerInitializedWithMetadataServer(cloudStorageHandlerSpy, metadataServerSpy);
          assertApiHandlerInitializedWithMetadataServer(gcipHandlerSpy, metadataServerSpy);
          assertApiHandlerInitializedWithMetadataServer(iapSettingsHandlerSpy, metadataServerSpy);
          // CloudStorageHandler initialized with expected OAuth access token.
          expect(cloudStorageHandlerSpy).to.have.been.calledOnce;
          expect(cloudStorageHandlerSpy.getCall(0).args[1].getAccessToken())
            .to.eventually.equal(personalAccessToken);
          // gcipHandler and iapSettingsHandler initialized with expected OAuth access token.
          expect(gcipHandlerSpy).to.have.been.calledOnce;
          expect(gcipHandlerSpy.getCall(0).args[1].getAccessToken())
            .to.eventually.equal(METADATA_ACCESS_TOKEN);
          expect(iapSettingsHandlerSpy).to.have.been.calledOnce;
          expect(iapSettingsHandlerSpy.getCall(0).args[1].getAccessToken())
            .to.eventually.equal(METADATA_ACCESS_TOKEN);
          // Metadata server initialized with expected OAuth scopes.
          expect(metadataServerSpy).to.have.been.calledOnce
            .and.calledWith(AUTH_SERVER_SCOPES);
          // readFile called.
          expect(readFileStub).to.have.been.calledOnce.and.calledWith(bucketName, fileName);
          // listBuckets called.
          expect(listBucketsStub).to.have.been.calledOnce;
          // getGcipConfig called next.
          expect(getGcipConfigStub).to.have.been.calledTwice.and.calledAfter(readFileStub);
          // listIapSettings called next.
          expect(listIapSettingsStub).to.have.been.calledOnce.and.calledAfter(getGcipConfigStub);
          // Expected empty object returned.
          expect(JSON.parse(response.text)).to.deep.equal({});
        });
    });

    it('responds with error if file not found in GCS and getGcipConfig fails', () => {
      const expectedResponse = {
        error: {
          code: 400,
          status: 'INVALID_ARGUMENT',
          message: 'Some error occurred',
        },
      };
      const expectedError = createError(expectedResponse);
      const personalAccessToken = 'PERSONAL_ACCESS_TOKEN';
      const fileName = 'config.json';
      const bucketName = `gcip-iap-bucket-${K_CONFIGURATION}-${PROJECT_NUMBER}`;
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      const getProjectIdStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectId')
        .resolves(PROJECT_ID);
      stubs.push(getProjectIdStub);
      const verifyBucketOwnershipStub =
        sinon.stub(storage.CloudStorageHandler.prototype, 'verifyBucketOwnership')
          .resolves();
      stubs.push(verifyBucketOwnershipStub);
      const readFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'readFile')
        .rejects(new Error('Not found'));
      const listBucketsStub = sinon.stub(storage.CloudStorageHandler.prototype, 'listBuckets')
        .resolves(emptyListBucketsResponse);
      stubs.push(listBucketsStub);
      stubs.push(readFileStub);
      getGcipConfigStub.restore();
      getGcipConfigStub = sinon.stub(gcip.GcipHandler.prototype, 'getGcipConfig')
        .rejects(expectedError);

      return request(authServer.server)
        .get('/get_admin_config')
        .set({'Authorization': `Bearer ${personalAccessToken}`})
        .expect('Content-Type', /json/)
        .expect(400)
        .then((response) => {
          // Confirm API handlers initialized with MetadataServer.
          // This confirms that API handlers will log operations using MetadataServer#log.
          assertApiHandlerInitializedWithMetadataServer(cloudStorageHandlerSpy, metadataServerSpy);
          assertApiHandlerInitializedWithMetadataServer(gcipHandlerSpy, metadataServerSpy);
          assertApiHandlerInitializedWithMetadataServer(iapSettingsHandlerSpy, metadataServerSpy);
          // CloudStorageHandler initialized with expected OAuth access token.
          expect(cloudStorageHandlerSpy).to.have.been.calledOnce;
          expect(cloudStorageHandlerSpy.getCall(0).args[1].getAccessToken())
            .to.eventually.equal(personalAccessToken);
          // gcipHandler and iapSettingsHandler initialized with expected OAuth access token.
          expect(gcipHandlerSpy).to.have.been.calledOnce;
          expect(gcipHandlerSpy.getCall(0).args[1].getAccessToken())
            .to.eventually.equal(METADATA_ACCESS_TOKEN);
          expect(iapSettingsHandlerSpy).to.have.been.calledOnce;
          expect(iapSettingsHandlerSpy.getCall(0).args[1].getAccessToken())
            .to.eventually.equal(METADATA_ACCESS_TOKEN);
          // Metadata server initialized with expected OAuth scopes.
          expect(metadataServerSpy).to.have.been.calledOnce
            .and.calledWith(AUTH_SERVER_SCOPES);
          // readFile called.
          expect(readFileStub).to.have.been.calledOnce.and.calledWith(bucketName, fileName);
          // listBuckets called.
          expect(listBucketsStub).to.have.been.calledOnce;
          // getGcipConfig called next.
          expect(getGcipConfigStub).to.have.been.calledOnce.and.calledAfter(readFileStub);
          expect(response.text).to.equal(JSON.stringify(expectedResponse));
        });
    });

    it('responds with error if file not found in GCS and getTenantUiConfig fails', () => {
      const expectedResponse = {
        error: {
          code: 400,
          status: 'INVALID_ARGUMENT',
          message: 'Some error occurred',
        },
      };
      const expectedError = createError(expectedResponse);
      const personalAccessToken = 'PERSONAL_ACCESS_TOKEN';
      const fileName = 'config.json';
      const bucketName = `gcip-iap-bucket-${K_CONFIGURATION}-${PROJECT_NUMBER}`;
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      const getProjectIdStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectId')
        .resolves(PROJECT_ID);
      stubs.push(getProjectIdStub);
      const verifyBucketOwnershipStub =
        sinon.stub(storage.CloudStorageHandler.prototype, 'verifyBucketOwnership')
          .resolves();
      stubs.push(verifyBucketOwnershipStub);
      const readFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'readFile')
        .rejects(new Error('Not found'));
      stubs.push(readFileStub);
      const listBucketsStub = sinon.stub(storage.CloudStorageHandler.prototype, 'listBuckets')
        .resolves(emptyListBucketsResponse);
      stubs.push(listBucketsStub);
      const getTenantUiConfigStub = sinon.stub(gcip.GcipHandler.prototype, 'getTenantUiConfig');
      getTenantUiConfigStub.withArgs(`_${PROJECT_NUMBER}`).resolves(tenantUiConfigMap._);
      getTenantUiConfigStub.withArgs('tenantId1').resolves(tenantUiConfigMap.tenantId1);
      getTenantUiConfigStub.withArgs('tenantId2').rejects(expectedError);
      stubs.push(getTenantUiConfigStub);
      const listIapSettingsStub = sinon.stub(iap.IapSettingsHandler.prototype, 'listIapSettings')
        .resolves(iapSettings);
      stubs.push(listIapSettingsStub);

      return request(authServer.server)
        .get('/get_admin_config')
        .set({'Authorization': `Bearer ${personalAccessToken}`})
        .expect('Content-Type', /json/)
        .expect(400)
        .then((response) => {
          // Confirm API handlers initialized with MetadataServer.
          // This confirms that API handlers will log operations using MetadataServer#log.
          assertApiHandlerInitializedWithMetadataServer(cloudStorageHandlerSpy, metadataServerSpy);
          assertApiHandlerInitializedWithMetadataServer(gcipHandlerSpy, metadataServerSpy);
          assertApiHandlerInitializedWithMetadataServer(iapSettingsHandlerSpy, metadataServerSpy);
          // CloudStorageHandler initialized with expected OAuth access token.
          expect(cloudStorageHandlerSpy).to.have.been.calledOnce;
          expect(cloudStorageHandlerSpy.getCall(0).args[1].getAccessToken())
            .to.eventually.equal(personalAccessToken);
          // gcipHandler and iapSettingsHandler initialized with expected OAuth access token.
          expect(gcipHandlerSpy).to.have.been.calledOnce;
          expect(gcipHandlerSpy.getCall(0).args[1].getAccessToken())
            .to.eventually.equal(METADATA_ACCESS_TOKEN);
          expect(iapSettingsHandlerSpy).to.have.been.calledOnce;
          expect(iapSettingsHandlerSpy.getCall(0).args[1].getAccessToken())
            .to.eventually.equal(METADATA_ACCESS_TOKEN);
          // Metadata server initialized with expected OAuth scopes.
          expect(metadataServerSpy).to.have.been.calledOnce
            .and.calledWith(AUTH_SERVER_SCOPES);
          // readFile called.
          expect(readFileStub).to.have.been.calledOnce.and.calledWith(bucketName, fileName);
          // listBuckets called.
          expect(listBucketsStub).to.have.been.calledOnce;
          // getGcipConfig called next.
          expect(getGcipConfigStub).to.have.been.calledTwice.and.calledAfter(readFileStub);
          // listIapSettings called next.
          expect(listIapSettingsStub).to.have.been.calledOnce.and.calledAfter(getGcipConfigStub);
          // getTenantUiConfig called.
          expect(getTenantUiConfigStub).to.have.been.called;
          expect(response.text).to.equal(JSON.stringify(expectedResponse));
        });
    });

    it('refuses to read squatted derived bucket and does not fall back to listBuckets via nock', () => {
      const personalAccessToken = 'PERSONAL_ACCESS_TOKEN';
      const bucketName = `gcip-iap-bucket-${K_CONFIGURATION}-${PROJECT_NUMBER}`;
      const attackerProjectNumber = '9999999999';
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      const readFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'readFile');
      stubs.push(readFileStub);
      const listBucketsStub = sinon.stub(storage.CloudStorageHandler.prototype, 'listBuckets');
      stubs.push(listBucketsStub);

      const gcsScope = nock('https://storage.googleapis.com', {
        reqheaders: {
          'Authorization': `Bearer ${personalAccessToken}`,
        },
      }).get(`/storage/v1/b/${bucketName}?fields=projectNumber`)
        .reply(200, {
          projectNumber: attackerProjectNumber,
        });

      return request(authServer.server)
        .get('/get_admin_config')
        .set({'Authorization': `Bearer ${personalAccessToken}`})
        .expect('Content-Type', /json/)
        .expect(403)
        .then((response) => {
          expect(gcsScope.isDone()).to.be.true;
          expect(readFileStub).to.not.have.been.called;
          expect(listBucketsStub).to.not.have.been.called;
          expect(JSON.parse(response.text)).to.deep.equal({
            error: {
              code: 403,
              status: 'PERMISSION_DENIED',
              message: storage.DEFAULT_ERROR_MESSAGE_BUCKET_OWNERSHIP,
            },
          });
          expect(response.text).to.not.contain(PROJECT_NUMBER);
          expect(response.text).to.not.contain(attackerProjectNumber);
        });
    });

    it('falls back to listBuckets and default config when derived bucket does not exist (404) via nock', () => {
      const personalAccessToken = 'PERSONAL_ACCESS_TOKEN';
      const bucketName = `gcip-iap-bucket-${K_CONFIGURATION}-${PROJECT_NUMBER}`;
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      const getProjectIdStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectId')
        .resolves(PROJECT_ID);
      stubs.push(getProjectIdStub);
      const readFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'readFile');
      stubs.push(readFileStub);
      const listBucketsStub = sinon.stub(storage.CloudStorageHandler.prototype, 'listBuckets')
        .resolves(listBucketsResponse);
      stubs.push(listBucketsStub);
      const getTenantUiConfigStub = sinon.stub(gcip.GcipHandler.prototype, 'getTenantUiConfig');
      getTenantUiConfigStub.withArgs(`_${PROJECT_NUMBER}`).resolves(tenantUiConfigMap._);
      getTenantUiConfigStub.withArgs('tenantId1').resolves(tenantUiConfigMap.tenantId1);
      getTenantUiConfigStub.withArgs('tenantId2').resolves(tenantUiConfigMap.tenantId2);
      stubs.push(getTenantUiConfigStub);
      const listIapSettingsStub = sinon.stub(iap.IapSettingsHandler.prototype, 'listIapSettings')
        .resolves(iapSettings);
      stubs.push(listIapSettingsStub);

      const gcsScope = nock('https://storage.googleapis.com', {
        reqheaders: {
          'Authorization': `Bearer ${personalAccessToken}`,
        },
      }).get(`/storage/v1/b/${bucketName}?fields=projectNumber`)
        .reply(404, {
          error: {
            code: 404,
            message: 'The specified bucket does not exist.',
          },
        });

      return request(authServer.server)
        .get('/get_admin_config')
        .set({'Authorization': `Bearer ${personalAccessToken}`, 'Host': HOST_NAME})
        .expect('Content-Type', /json/)
        .expect(200)
        .then((response) => {
          expect(gcsScope.isDone()).to.be.true;
          expect(readFileStub).to.not.have.been.called;
          expect(listBucketsStub).to.have.been.calledOnce;
          expect(JSON.parse(response.text)).to.deep.equal(expectedUiConfigWithHostNameAuthDomain);
        });
    });

    it('sanitizes 403 and preserves 401 from verifyBucketOwnership without reading or listing buckets', () => {
      const personalAccessToken = 'PERSONAL_ACCESS_TOKEN';
      const forbiddenError = createError({
        error: {
          code: 403,
          message: `user@example.com does not have storage.buckets.get access in project ${PROJECT_NUMBER}.`,
        },
      });
      const unauthenticatedResponse = {
        error: {
          code: 401,
          message: 'Invalid Credentials',
        },
      };
      const unauthenticatedError = createError(unauthenticatedResponse);
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      const verifyBucketOwnershipStub =
        sinon.stub(storage.CloudStorageHandler.prototype, 'verifyBucketOwnership');
      verifyBucketOwnershipStub.onFirstCall().rejects(forbiddenError);
      verifyBucketOwnershipStub.onSecondCall().rejects(unauthenticatedError);
      stubs.push(verifyBucketOwnershipStub);
      const readFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'readFile');
      stubs.push(readFileStub);
      const listBucketsStub = sinon.stub(storage.CloudStorageHandler.prototype, 'listBuckets');
      stubs.push(listBucketsStub);

      return request(authServer.server)
        .get('/get_admin_config')
        .set({'Authorization': `Bearer ${personalAccessToken}`})
        .expect('Content-Type', /json/)
        .expect(403)
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(ERROR_MAP.PERMISSION_DENIED);
          expect(response.text).to.not.contain(PROJECT_NUMBER);
          expect(readFileStub).to.not.have.been.called;
          expect(listBucketsStub).to.not.have.been.called;
          return request(authServer.server)
            .get('/get_admin_config')
            .set({'Authorization': `Bearer ${personalAccessToken}`})
            .expect('Content-Type', /json/)
            .expect(401);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(unauthenticatedResponse);
          expect(readFileStub).to.not.have.been.called;
          expect(listBucketsStub).to.not.have.been.called;
        });
    });

    it('sanitizes plain-text 403 error from GCS readFile (?alt=media) via nock without leaking project number', () => {
      const personalAccessToken = 'PERSONAL_ACCESS_TOKEN';
      const bucketName = `gcip-iap-bucket-${K_CONFIGURATION}-${PROJECT_NUMBER}`;
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      const listBucketsStub = sinon.stub(storage.CloudStorageHandler.prototype, 'listBuckets');
      stubs.push(listBucketsStub);

      const gcsMetadataScope = nock('https://storage.googleapis.com', {
        reqheaders: {
          'Authorization': `Bearer ${personalAccessToken}`,
        },
      }).get(`/storage/v1/b/${bucketName}?fields=projectNumber`)
        .reply(200, {
          projectNumber: PROJECT_NUMBER,
        });
      // Plain-text 403 (non-JSON body -> cloudCompliant: false, rawResponse: string, statusCode: 403).
      const gcsReadScope = nock('https://storage.googleapis.com', {
        reqheaders: {
          'Authorization': `Bearer ${personalAccessToken}`,
        },
      }).get(`/storage/v1/b/${bucketName}/o/config.json?alt=media`)
        .reply(403, `user@example.com does not have storage.objects.get access to ${bucketName}/config.json.`);

      return request(authServer.server)
        .get('/get_admin_config')
        .set({'Authorization': `Bearer ${personalAccessToken}`})
        .expect('Content-Type', /json/)
        .expect(403)
        .then((response) => {
          expect(gcsMetadataScope.isDone()).to.be.true;
          expect(gcsReadScope.isDone()).to.be.true;
          expect(listBucketsStub).to.not.have.been.called;
          expect(JSON.parse(response.text)).to.deep.equal(ERROR_MAP.PERMISSION_DENIED);
          expect(response.text).to.not.contain(PROJECT_NUMBER);
        });
    });

    it('does not fall back to listBuckets on non-404 HTTP errors containing "not found"', () => {
      const personalAccessToken = 'PERSONAL_ACCESS_TOKEN';
      const badRequestResponse = {
        error: {
          code: 400,
          status: 'INVALID_ARGUMENT',
          message: 'Resource not found in request.',
        },
      };
      const badRequestError = createError(badRequestResponse);
      const forbiddenWithNotFoundError = createError({
        error: {
          code: 403,
          status: 'PERMISSION_DENIED',
          message: 'Bucket not found or access denied.',
        },
      });
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      const verifyBucketOwnershipStub =
        sinon.stub(storage.CloudStorageHandler.prototype, 'verifyBucketOwnership');
      verifyBucketOwnershipStub.onFirstCall().rejects(badRequestError);
      verifyBucketOwnershipStub.onSecondCall().rejects(forbiddenWithNotFoundError);
      stubs.push(verifyBucketOwnershipStub);
      const readFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'readFile');
      stubs.push(readFileStub);
      const listBucketsStub = sinon.stub(storage.CloudStorageHandler.prototype, 'listBuckets');
      stubs.push(listBucketsStub);

      return request(authServer.server)
        .get('/get_admin_config')
        .set({'Authorization': `Bearer ${personalAccessToken}`})
        .expect('Content-Type', /json/)
        .expect(400)
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(badRequestResponse);
          expect(readFileStub).to.not.have.been.called;
          expect(listBucketsStub).to.not.have.been.called;
          return request(authServer.server)
            .get('/get_admin_config')
            .set({'Authorization': `Bearer ${personalAccessToken}`})
            .expect('Content-Type', /json/)
            .expect(403);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(ERROR_MAP.PERMISSION_DENIED);
          expect(readFileStub).to.not.have.been.called;
          expect(listBucketsStub).to.not.have.been.called;
        });
    });

    it('preserves 401 Invalid Credentials errors from readFile and listBuckets', () => {
      const personalAccessToken = 'PERSONAL_ACCESS_TOKEN';
      const unauthenticatedResponse = {
        error: {
          code: 401,
          message: 'Invalid Credentials',
        },
      };
      const unauthenticatedError = createError(unauthenticatedResponse);
      const notFoundError = createError({
        error: {
          code: 404,
          message: 'Not Found',
        },
      });
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      const verifyBucketOwnershipStub =
        sinon.stub(storage.CloudStorageHandler.prototype, 'verifyBucketOwnership');
      // Call 0: ownership OK -> readFile returns 401.
      verifyBucketOwnershipStub.onCall(0).resolves();
      // Call 1: ownership 404 -> listBuckets returns 401.
      verifyBucketOwnershipStub.onCall(1).rejects(notFoundError);
      // Call 2: ownership OK -> readFile 404 -> listBuckets returns 401.
      verifyBucketOwnershipStub.onCall(2).resolves();
      stubs.push(verifyBucketOwnershipStub);
      const readFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'readFile');
      readFileStub.onCall(0).rejects(unauthenticatedError);
      readFileStub.onCall(1).rejects(notFoundError);
      stubs.push(readFileStub);
      const listBucketsStub = sinon.stub(storage.CloudStorageHandler.prototype, 'listBuckets')
        .rejects(unauthenticatedError);
      stubs.push(listBucketsStub);

      // 401 from readFile passes through unmodified without calling listBuckets.
      return request(authServer.server)
        .get('/get_admin_config')
        .set({'Authorization': `Bearer ${personalAccessToken}`})
        .expect('Content-Type', /json/)
        .expect(401)
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(unauthenticatedResponse);
          expect(readFileStub).to.have.been.calledOnce;
          expect(listBucketsStub).to.not.have.been.called;

          // 401 from listBuckets after verifyBucketOwnership 404 passes through unmodified.
          return request(authServer.server)
            .get('/get_admin_config')
            .set({'Authorization': `Bearer ${personalAccessToken}`})
            .expect('Content-Type', /json/)
            .expect(401);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(unauthenticatedResponse);
          expect(readFileStub).to.have.been.calledOnce;
          expect(listBucketsStub).to.have.been.calledOnce;

          // 401 from listBuckets after readFile 404 passes through unmodified.
          return request(authServer.server)
            .get('/get_admin_config')
            .set({'Authorization': `Bearer ${personalAccessToken}`})
            .expect('Content-Type', /json/)
            .expect(401);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal(unauthenticatedResponse);
          expect(readFileStub).to.have.been.calledTwice;
          expect(listBucketsStub).to.have.been.calledTwice;
        });
    });

    it('preserves plain-text 401 Invalid Credentials from GCS readFile (?alt=media) via nock', () => {
      const personalAccessToken = 'PERSONAL_ACCESS_TOKEN';
      const bucketName = `gcip-iap-bucket-${K_CONFIGURATION}-${PROJECT_NUMBER}`;
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      const listBucketsStub = sinon.stub(storage.CloudStorageHandler.prototype, 'listBuckets');
      stubs.push(listBucketsStub);

      const gcsMetadataScope = nock('https://storage.googleapis.com', {
        reqheaders: {
          'Authorization': `Bearer ${personalAccessToken}`,
        },
      }).get(`/storage/v1/b/${bucketName}?fields=projectNumber`)
        .reply(200, {
          projectNumber: PROJECT_NUMBER,
        });
      // Real GCS ?alt=media returns plain-text 401 ("Invalid Credentials"), which handleError maps
      // to HTTP 500 UNKNOWN with message "Invalid Credentials" (matched by admin-ui.ts reauth flow).
      const gcsReadScope = nock('https://storage.googleapis.com', {
        reqheaders: {
          'Authorization': `Bearer ${personalAccessToken}`,
        },
      }).get(`/storage/v1/b/${bucketName}/o/config.json?alt=media`)
        .reply(401, 'Invalid Credentials');

      return request(authServer.server)
        .get('/get_admin_config')
        .set({'Authorization': `Bearer ${personalAccessToken}`})
        .expect('Content-Type', /json/)
        .expect(500)
        .then((response) => {
          expect(gcsMetadataScope.isDone()).to.be.true;
          expect(gcsReadScope.isDone()).to.be.true;
          expect(listBucketsStub).to.not.have.been.called;
          expect(JSON.parse(response.text)).to.deep.equal({
            error: {
              code: 500,
              status: 'UNKNOWN',
              message: 'Invalid Credentials',
            },
          });
        });
    });

    it('does not treat JSON SyntaxError containing "not found" as 404 and sanitizes verifyBucketOwnership 400s', () => {
      process.env.K_CONFIGURATION = 'Legacy_Upper';
      const personalAccessToken = 'PERSONAL_ACCESS_TOKEN';
      const bucketName = `gcip-iap-bucket-${process.env.K_CONFIGURATION}-${PROJECT_NUMBER}`;
      const syntaxError = new SyntaxError('Unexpected token "not found" is not valid JSON');
      const invalidNameError = createError({
        error: {
          code: 400,
          status: 'INVALID_ARGUMENT',
          message: `Invalid bucket name: '${bucketName}'`,
        },
      });
      const getProjectNumberStub = sinon.stub(metadata.MetadataServer.prototype, 'getProjectNumber')
        .resolves(PROJECT_NUMBER);
      stubs.push(getProjectNumberStub);
      const verifyBucketOwnershipStub =
        sinon.stub(storage.CloudStorageHandler.prototype, 'verifyBucketOwnership');
      verifyBucketOwnershipStub.onCall(0).resolves();
      verifyBucketOwnershipStub.onCall(1).rejects(invalidNameError);
      stubs.push(verifyBucketOwnershipStub);
      const readFileStub = sinon.stub(storage.CloudStorageHandler.prototype, 'readFile')
        .rejects(syntaxError);
      stubs.push(readFileStub);
      const listBucketsStub = sinon.stub(storage.CloudStorageHandler.prototype, 'listBuckets');
      stubs.push(listBucketsStub);

      // 1. Corrupt config.json throwing SyntaxError with "not found" does not fall back to listBuckets.
      return request(authServer.server)
        .get('/get_admin_config')
        .set({'Authorization': `Bearer ${personalAccessToken}`})
        .expect('Content-Type', /json/)
        .expect(500)
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal({
            error: {
              code: 500,
              status: 'UNKNOWN',
              message: syntaxError.message,
            },
          });
          expect(readFileStub).to.have.been.calledOnce;
          expect(listBucketsStub).to.not.have.been.called;

          // 2. Derived verifyBucketOwnership 400 echoing derived bucket name is sanitized.
          return request(authServer.server)
            .get('/get_admin_config')
            .set({'Authorization': `Bearer ${personalAccessToken}`})
            .expect('Content-Type', /json/)
            .expect(400);
        })
        .then((response) => {
          expect(JSON.parse(response.text)).to.deep.equal({
            error: {
              code: 400,
              status: 'INVALID_ARGUMENT',
              message: DEFAULT_ERROR_MESSAGE_ACCESS_DERIVED_BUCKET,
            },
          });
          expect(response.text).to.not.contain(PROJECT_NUMBER);
          expect(response.text).to.not.contain(bucketName);
          expect(readFileStub).to.have.been.calledOnce;
          expect(listBucketsStub).to.not.have.been.called;
        });
    });
  });

  describe('responds to /gcipConfig', () => {

    it('returns expected config on success', () => {
      return request(authServer.server)
        .get('/gcipConfig')
        .expect('Content-Type', /json/)
        .expect(200)
        .then((response) => {
          // Confirm API handlers initialized with MetadataServer.
          // This confirms that API handlers will log operations using MetadataServer#log.
          assertApiHandlerInitializedWithMetadataServer(gcipHandlerSpy, metadataServerSpy);
          // GcipHandler initialized with expected Metadata server OAuth access token.
          expect(gcipHandlerSpy).to.have.been.calledOnce;
          expect(gcipHandlerSpy.getCall(0).args[1].getAccessToken())
            .to.eventually.equal(METADATA_ACCESS_TOKEN);
          // Metadata server initialized with expected OAuth scopes.
          expect(metadataServerSpy).to.have.been.calledOnce
            .and.calledWith(AUTH_SERVER_SCOPES);
          // getGcipConfig called.
          expect(getGcipConfigStub).to.have.been.calledTwice;
          expect(response.text).to.equal(JSON.stringify(CONFIG));
        });
    });

    it('returns expected error if underlying operation fails with non-cloud compliant error', () => {
      const expectedError = new Error('unexpected error');
      const expectedResponse = {
        error: {
          code: 500,
          status: 'UNKNOWN',
          message: 'unexpected error',
        },
      };
      getGcipConfigStub.restore();
      getGcipConfigStub = sinon.stub(gcip.GcipHandler.prototype, 'getGcipConfig')
        .rejects(expectedError);

      return request(authServer.server)
        .get('/gcipConfig')
        .expect('Content-Type', /json/)
        .expect(500)
        .then((response) => {
          // Confirm API handlers initialized with MetadataServer.
          // This confirms that API handlers will log operations using MetadataServer#log.
          assertApiHandlerInitializedWithMetadataServer(gcipHandlerSpy, metadataServerSpy);
          // GcipHandler initialized with expected OAuth access token.
          expect(gcipHandlerSpy).to.have.been.calledOnce;
          expect(gcipHandlerSpy.getCall(0).args[1].getAccessToken())
            .to.eventually.equal(METADATA_ACCESS_TOKEN);
          // Metadata server initialized with expected OAuth scopes.
          expect(metadataServerSpy).to.have.been.calledOnce
            .and.calledWith(AUTH_SERVER_SCOPES);
          // getGcipConfig called.
          expect(getGcipConfigStub).to.have.been.calledOnce;
          expect(response.text).to.equal(JSON.stringify(expectedResponse));
        });
    });

    it('returns expected error if underlying operation fails with cloud compliant error', () => {
      const expectedResponse = {
        error: {
          code: 400,
          status: 'INVALID_ARGUMENT',
          message: 'Some error occurred',
        },
      };
      const expectedError = createError(expectedResponse);
      getGcipConfigStub.restore();
      getGcipConfigStub = sinon.stub(gcip.GcipHandler.prototype, 'getGcipConfig')
        .rejects(expectedError);

      return request(authServer.server)
        .get('/gcipConfig')
        .expect('Content-Type', /json/)
        .expect(400)
        .then((response) => {
          // Confirm API handlers initialized with MetadataServer.
          // This confirms that API handlers will log operations using MetadataServer#log.
          assertApiHandlerInitializedWithMetadataServer(gcipHandlerSpy, metadataServerSpy);
          // GcipHandler initialized with expected OAuth access token.
          expect(gcipHandlerSpy).to.have.been.calledOnce;
          expect(gcipHandlerSpy.getCall(0).args[1].getAccessToken())
            .to.eventually.equal(METADATA_ACCESS_TOKEN);
          // Metadata server initialized with expected OAuth scopes.
          expect(metadataServerSpy).to.have.been.calledOnce
            .and.calledWith(AUTH_SERVER_SCOPES);
          // getGcipConfig called.
          expect(getGcipConfigStub).to.have.been.calledOnce;
          expect(response.text).to.equal(JSON.stringify(expectedResponse));
        });
    });
  });

  it('404 everything else', () => {
    return request(authServer.server)
      .get('/not/found')
      .expect(404);
  });
});
