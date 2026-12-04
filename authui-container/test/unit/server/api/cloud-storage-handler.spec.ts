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
import {expect} from 'chai';
import * as nock from 'nock';
import * as sinon from 'sinon';
import {AccessTokenManager} from '../../../../server/api/token-manager';
import {ApplicationData} from '../../../../server/api/metadata-server';
import {
  CloudStorageHandler,
  DEFAULT_ERROR_MESSAGE_BUCKET_OWNERSHIP,
  isBucketOwnershipError,
} from '../../../../server/api/cloud-storage-handler';

describe('CloudStorageHandler', () => {
  let stubs: sinon.SinonStub[] = [];
  const PROJECT_ID = 'awesome-app';
  const PROJECT_NUMBER = '1029384756';
  const ZONE = 'us-east1';
  const ACCESS_TOKEN = 'ACCESS_TOKEN';
  let accessTokenManager: AccessTokenManager;
  let app: ApplicationData;
  let cloudStorageHandler: CloudStorageHandler
  let mockedRequests: nock.Scope[] = [];
  const expectedResponse = {
    foo: 'bar',
    success: true,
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

  beforeEach(() => {
    accessTokenManager = {
      getAccessToken: () => Promise.resolve(ACCESS_TOKEN),
    };
    app = {
      getProjectId: () => Promise.resolve(PROJECT_ID),
      getProjectNumber: () => Promise.resolve(PROJECT_NUMBER),
      getZone: () => Promise.resolve(ZONE),
      log: sinon.stub(),
    };
    cloudStorageHandler = new CloudStorageHandler(app, accessTokenManager);
  });

  afterEach(() => {
    _.forEach(stubs, (stub) => stub.restore());
    stubs = [];
    mockedRequests.forEach((mockedRequest) => mockedRequest.done());
    mockedRequests = [];
    nock.cleanAll();
  });

  describe('verifyBucketOwnership()', () => {
    it('should call expected endpoint and resolve when projectNumber matches', () => {
      const bucketName = 'my-bucket';
      const scope = nock('https://storage.googleapis.com', {
        reqheaders: {
          'Authorization': `Bearer ${ACCESS_TOKEN}`,
        },
      }).get(`/storage/v1/b/${bucketName}?fields=projectNumber`)
        .reply(200, {
          projectNumber: PROJECT_NUMBER,
        });
      mockedRequests.push(scope);

      return cloudStorageHandler.verifyBucketOwnership(bucketName, PROJECT_NUMBER)
        .then(() => {
          expect(app.log).to.have.been.calledTwice;
          expect((app.log as sinon.SinonStub).firstCall).to.be.calledWith(
            `GET to https://storage.googleapis.com/storage/v1/b/${bucketName}?fields=projectNumber`);
          expect((app.log as sinon.SinonStub).secondCall).to.be.calledWith('200 response');
        });
    });

    it('should resolve when projectNumber is returned as a number', () => {
      const bucketName = 'my-bucket';
      const scope = nock('https://storage.googleapis.com', {
        reqheaders: {
          'Authorization': `Bearer ${ACCESS_TOKEN}`,
        },
      }).get(`/storage/v1/b/${bucketName}?fields=projectNumber`)
        .reply(200, {
          projectNumber: Number(PROJECT_NUMBER),
        });
      mockedRequests.push(scope);

      return cloudStorageHandler.verifyBucketOwnership(bucketName, PROJECT_NUMBER);
    });

    it('should URL-encode bucketName in metadata request', () => {
      const bucketName = 'my-bucket/../other';
      const encoded = encodeURIComponent(bucketName);
      const scope = nock('https://storage.googleapis.com', {
        reqheaders: {
          'Authorization': `Bearer ${ACCESS_TOKEN}`,
        },
      }).get(`/storage/v1/b/${encoded}?fields=projectNumber`)
        .reply(200, {
          projectNumber: PROJECT_NUMBER,
        });
      mockedRequests.push(scope);

      return cloudStorageHandler.verifyBucketOwnership(bucketName, PROJECT_NUMBER);
    });

    it('should fail closed with a bucket ownership error when projectNumber does not match', () => {
      const bucketName = 'squatted-bucket';
      const attackerProjectNumber = '9999999999';
      const scope = nock('https://storage.googleapis.com', {
        reqheaders: {
          'Authorization': `Bearer ${ACCESS_TOKEN}`,
        },
      }).get(`/storage/v1/b/${bucketName}?fields=projectNumber`)
        .reply(200, {
          projectNumber: attackerProjectNumber,
        });
      mockedRequests.push(scope);

      return cloudStorageHandler.verifyBucketOwnership(bucketName, PROJECT_NUMBER)
        .then(() => {
          throw new Error('Unexpected success');
        })
        .catch((error) => {
          expect(isBucketOwnershipError(error)).to.be.true;
          expect(error.cloudCompliant).to.be.true;
          expect(error.statusCode).to.equal(403);
          expect(error.message).to.equal(DEFAULT_ERROR_MESSAGE_BUCKET_OWNERSHIP);
          expect(error.rawResponse).to.deep.equal({
            error: {
              code: 403,
              status: 'PERMISSION_DENIED',
              message: DEFAULT_ERROR_MESSAGE_BUCKET_OWNERSHIP,
            },
          });
          expect(JSON.stringify(error.rawResponse)).to.not.contain(PROJECT_NUMBER);
          expect(JSON.stringify(error.rawResponse)).to.not.contain(attackerProjectNumber);
        });
    });

    it('should fail closed with a bucket ownership error for missing, null, non-numeric, or array projectNumber',
        () => {
      const bucketName = 'malformed-bucket';
      const invalidPayloads: any[] = [
        {},
        {projectNumber: null},
        {projectNumber: ''},
        {projectNumber: 'not-a-number'},
        {projectNumber: [PROJECT_NUMBER]},
      ];
      let chain = Promise.resolve();
      invalidPayloads.forEach((payload) => {
        chain = chain.then(() => {
          const scope = nock('https://storage.googleapis.com', {
            reqheaders: {
              'Authorization': `Bearer ${ACCESS_TOKEN}`,
            },
          }).get(`/storage/v1/b/${bucketName}?fields=projectNumber`)
            .reply(200, payload);
          mockedRequests.push(scope);

          return cloudStorageHandler.verifyBucketOwnership(bucketName, PROJECT_NUMBER)
            .then(() => {
              throw new Error('Unexpected success');
            })
            .catch((error) => {
              expect(isBucketOwnershipError(error)).to.be.true;
              expect(error.statusCode).to.equal(403);
            });
        });
      });
      return chain;
    });

    it('should fail closed with a bucket ownership error when response body is invalid JSON', () => {
      const bucketName = 'invalid-json-bucket';
      const scope = nock('https://storage.googleapis.com', {
        reqheaders: {
          'Authorization': `Bearer ${ACCESS_TOKEN}`,
        },
      }).get(`/storage/v1/b/${bucketName}?fields=projectNumber`)
        .reply(200, 'not-valid-json');
      mockedRequests.push(scope);

      return cloudStorageHandler.verifyBucketOwnership(bucketName, PROJECT_NUMBER)
        .then(() => {
          throw new Error('Unexpected success');
        })
        .catch((error) => {
          expect(isBucketOwnershipError(error)).to.be.true;
          expect(error.statusCode).to.equal(403);
        });
    });

    it('should fail closed without HTTP request when bucketName or expectedProjectNumber is invalid', () => {
      const getAccessTokenStub = sinon.stub(accessTokenManager, 'getAccessToken')
        .resolves(ACCESS_TOKEN);
      stubs.push(getAccessTokenStub);
      const invalidCases: [string, string][] = [
        ['', PROJECT_NUMBER],
        ['   ', PROJECT_NUMBER],
        ['my-bucket', ''],
        ['my-bucket', 'not-numeric'],
      ];
      let chain = Promise.resolve();
      invalidCases.forEach(([bucketName, expectedProjectNumber]) => {
        chain = chain.then(() => {
          return cloudStorageHandler.verifyBucketOwnership(bucketName, expectedProjectNumber)
            .then(() => {
              throw new Error('Unexpected success');
            })
            .catch((error) => {
              expect(isBucketOwnershipError(error)).to.be.true;
              expect(error.statusCode).to.equal(403);
            });
        });
      });
      return chain.then(() => {
        expect(getAccessTokenStub).to.not.have.been.called;
        expect(app.log).to.not.have.been.called;
      });
    });

    it('should propagate 404, 403, and 401 errors without wrapping as a bucket ownership error', () => {
      const bucketName = 'my-bucket';
      const cases = [
        {
          code: 404,
          body: {
            error: {
              code: 404,
              message: 'The specified bucket does not exist.',
            },
          },
        },
        {
          code: 403,
          body: {
            error: {
              code: 403,
              message: 'Caller does not have storage.buckets.get access.',
            },
          },
        },
        {
          code: 401,
          body: {
            error: {
              code: 401,
              message: 'Invalid Credentials',
            },
          },
        },
      ];
      let chain = Promise.resolve();
      cases.forEach(({code, body}) => {
        chain = chain.then(() => {
          const scope = nock('https://storage.googleapis.com', {
            reqheaders: {
              'Authorization': `Bearer ${ACCESS_TOKEN}`,
            },
          }).get(`/storage/v1/b/${bucketName}?fields=projectNumber`)
            .reply(code, body);
          mockedRequests.push(scope);

          return cloudStorageHandler.verifyBucketOwnership(bucketName, PROJECT_NUMBER)
            .then(() => {
              throw new Error('Unexpected success');
            })
            .catch((error) => {
              expect(isBucketOwnershipError(error)).to.be.false;
              expect(error.statusCode).to.equal(code);
              expect(error.message).to.equal(body.error.message);
            });
        });
      });
      return chain;
    });

    it('should fail with expected error when access token is not determined', () => {
      const expectedError = new Error('Invalid credentials');
      const bucketName = 'my-bucket';
      const stub = sinon.stub(accessTokenManager, 'getAccessToken').rejects(expectedError);
      stubs.push(stub);

      return cloudStorageHandler.verifyBucketOwnership(bucketName, PROJECT_NUMBER)
        .then(() => {
          throw new Error('Unexpected success');
        })
        .catch((error) => {
          expect(error).to.be.equal(expectedError);
        });
    });
  });

  describe('createBucket()', () => {
    it('should call expected endpoint with expected parameters on success', () => {
      const bucketName = 'myBucket';
      const data = {
        name: bucketName,
        location: 'US-EAST1',
        storageClass: 'STANDARD',
      };
      const scope = nock('https://storage.googleapis.com', {
        reqheaders: {
          'Authorization': `Bearer ${ACCESS_TOKEN}`,
        },
      }).post(`/storage/v1/b?project=${PROJECT_ID}`, data)
        .reply(200, expectedResponse);
      mockedRequests.push(scope);

      return cloudStorageHandler.createBucket(bucketName)
        .then(() => {
          expect(app.log).to.have.been.calledThrice;
          expect((app.log as sinon.SinonStub).firstCall).to.be.calledWith(
            `POST to https://storage.googleapis.com/storage/v1/b?project=${PROJECT_ID}`);
          expect((app.log as sinon.SinonStub).secondCall).to.be.calledWith(
            'Request body:', data);
          expect((app.log as sinon.SinonStub).thirdCall).to.be.calledWith('200 response');
        });
    });

    it('should fail with expected error when underlying call fails', () => {
      const bucketName = 'myBucket';
      const data = {
        name: bucketName,
        location: 'US-EAST1',
        storageClass: 'STANDARD',
      };
      const scope = nock('https://storage.googleapis.com', {
        reqheaders: {
          'Authorization': `Bearer ${ACCESS_TOKEN}`,
        },
      }).post(`/storage/v1/b?project=${PROJECT_ID}`, data)
        .reply(400, 'INVALID_ARGUMENT');
      mockedRequests.push(scope);

      return cloudStorageHandler.createBucket(bucketName)
        .then(() => {
          throw new Error('Unexpected success');
        })
        .catch((error) => {
          expect(error.message).to.be.equal('INVALID_ARGUMENT');
        });
    });

    it('should fail with expected error when zone is not determined', () => {
      const expectedError = new Error('Zone not determined');
      const bucketName = 'myBucket';
      const stub = sinon.stub(app, 'getZone').rejects(expectedError);
      stubs.push(stub);

      return cloudStorageHandler.createBucket(bucketName)
        .then(() => {
          throw new Error('Unexpected success');
        })
        .catch((error) => {
          expect(error).to.be.equal(expectedError);
        });
    });

    it('should fail with expected error when project ID is not determined', () => {
      const expectedError = new Error('Project ID not determined');
      const bucketName = 'myBucket';
      const stub = sinon.stub(app, 'getProjectId').rejects(expectedError);
      stubs.push(stub);

      return cloudStorageHandler.createBucket(bucketName)
        .then(() => {
          throw new Error('Unexpected success');
        })
        .catch((error) => {
          expect(error).to.be.equal(expectedError);
        });
    });

    it('should fail with expected error when access token is not determined', () => {
      const expectedError = new Error('Invalid credentials');
      const bucketName = 'myBucket';
      const stub = sinon.stub(accessTokenManager, 'getAccessToken').rejects(expectedError);
      stubs.push(stub);

      return cloudStorageHandler.createBucket(bucketName)
        .then(() => {
          throw new Error('Unexpected success');
        })
        .catch((error) => {
          expect(error).to.be.equal(expectedError);
        });
    });
  });

  describe('readFile()', () => {
    it('should call expected endpoint with expected parameters on success', () => {
      const bucketName = 'myBucket';
      const fileName = 'file.json';
      const scope = nock('https://storage.googleapis.com', {
        reqheaders: {
          'Authorization': `Bearer ${ACCESS_TOKEN}`,
        },
      }).get(`/storage/v1/b/${bucketName}/o/${fileName}?alt=media`)
        .reply(200, expectedResponse);
      mockedRequests.push(scope);

      return cloudStorageHandler.readFile(bucketName, fileName)
        .then((content) => {
          expect(app.log).to.have.been.calledTwice;
          expect((app.log as sinon.SinonStub).firstCall).to.be.calledWith(
            `GET to https://storage.googleapis.com/storage/v1/b/${bucketName}/o/${fileName}?alt=media`);
          expect((app.log as sinon.SinonStub).secondCall).to.be.calledWith('200 response');
          expect(content).to.deep.equal(expectedResponse);
        });
    });

    it('should fail with expected error when underlying call fails', () => {
      const bucketName = 'myBucket';
      const fileName = 'file.json';
      const scope = nock('https://storage.googleapis.com', {
        reqheaders: {
          'Authorization': `Bearer ${ACCESS_TOKEN}`,
        },
      }).get(`/storage/v1/b/${bucketName}/o/${fileName}?alt=media`)
        .reply(400, 'INVALID_ARGUMENT');
      mockedRequests.push(scope);

      return cloudStorageHandler.readFile(bucketName, fileName)
        .then(() => {
          throw new Error('Unexpected success');
        })
        .catch((error) => {
          expect(error.message).to.be.equal('INVALID_ARGUMENT');
        });
    });

    it('should fail with expected error when access token is not determined', () => {
      const expectedError = new Error('Invalid credentials');
      const bucketName = 'myBucket';
      const fileName = 'file.json';
      const stub = sinon.stub(accessTokenManager, 'getAccessToken').rejects(expectedError);
      stubs.push(stub);

      return cloudStorageHandler.readFile(bucketName, fileName)
        .then(() => {
          throw new Error('Unexpected success');
        })
        .catch((error) => {
          expect(error).to.be.equal(expectedError);
        });
    });
  });

  describe('writeFile()', () => {
    it('should call expected endpoint with expected parameters on success', () => {
      const content = {
        a: '1',
        b: 'c',
        c: false,
      };
      const bucketName = 'myBucket';
      const fileName = 'file.json';
      const scope = nock('https://storage.googleapis.com', {
        reqheaders: {
          'Authorization': `Bearer ${ACCESS_TOKEN}`,
        },
      }).post(`/upload/storage/v1/b/${bucketName}/o?uploadType=media&name=${fileName}`, content)
        .reply(200, expectedResponse);
      mockedRequests.push(scope);

      return cloudStorageHandler.writeFile(bucketName, fileName, content)
        .then(() => {
          expect(app.log).to.have.been.calledThrice;
          expect((app.log as sinon.SinonStub).firstCall).to.be.calledWith(
            `POST to https://storage.googleapis.com` +
            `/upload/storage/v1/b/${bucketName}/o?uploadType=media&name=${fileName}`);
          expect((app.log as sinon.SinonStub).secondCall).to.be.calledWith(
            'Request body:', content);
          expect((app.log as sinon.SinonStub).thirdCall).to.be.calledWith('200 response');
        });
    });

    it('should fail with expected error when underlying call fails', () => {
      const content = {
        a: '1',
        b: 'c',
        c: false,
      };
      const bucketName = 'myBucket';
      const fileName = 'file.json';
      const scope = nock('https://storage.googleapis.com', {
        reqheaders: {
          'Authorization': `Bearer ${ACCESS_TOKEN}`,
        },
      }).post(`/upload/storage/v1/b/${bucketName}/o?uploadType=media&name=${fileName}`, content)
        .reply(400, 'INVALID_ARGUMENT');
      mockedRequests.push(scope);

      return cloudStorageHandler.writeFile(bucketName, fileName, content)
        .then(() => {
          throw new Error('Unexpected success');
        })
        .catch((error) => {
          expect(error.message).to.be.equal('INVALID_ARGUMENT');
        });
    });

    it('should fail with expected error when access token is not determined', () => {
      const expectedError = new Error('Invalid credentials');
      const content = {
        a: '1',
        b: 'c',
        c: false,
      };
      const bucketName = 'myBucket';
      const fileName = 'file.json';
      const stub = sinon.stub(accessTokenManager, 'getAccessToken').rejects(expectedError);
      stubs.push(stub);

      return cloudStorageHandler.writeFile(bucketName, fileName, content)
        .then(() => {
          throw new Error('Unexpected success');
        })
        .catch((error) => {
          expect(error).to.be.equal(expectedError);
        });
    });
  });

  describe('listBuckets()', () => {
    it('should call expected endpoint with expected parameters on success', () => {
      const scope = nock('https://storage.googleapis.com', {
        reqheaders: {
          'Authorization': `Bearer ${ACCESS_TOKEN}`,
        },
      }).get(`/storage/v1/b?project=${PROJECT_ID}`)
        .reply(200, listBucketsResponse);
      mockedRequests.push(scope);

      return cloudStorageHandler.listBuckets()
        .then((content) => {
          expect(app.log).to.have.been.calledTwice;
          expect((app.log as sinon.SinonStub).firstCall).to.be.calledWith(
            `GET to https://storage.googleapis.com/storage/v1/b?project=${PROJECT_ID}`);
          expect((app.log as sinon.SinonStub).secondCall).to.be.calledWith('200 response');
          expect(content).to.deep.equal(listBucketsResponse);
        });
    });

    it('should fail with expected error when underlying call fails', () => {
      const errorResponse = {
        error: {
          code: 403,
          message: 'EMAIL does not have storage.buckets.list access to project PROJECT_NUMBER.',
          errors: [
            {
              message: 'EMAIL does not have storage.buckets.list access to project PROJECT_NUMBER.',
              domain: 'global',
              reason: 'forbidden'
            },
          ],
        },
      };
      const scope = nock('https://storage.googleapis.com', {
        reqheaders: {
          'Authorization': `Bearer ${ACCESS_TOKEN}`,
        },
      }).get(`/storage/v1/b?project=${PROJECT_ID}`)
        .reply(403, errorResponse);
      mockedRequests.push(scope);

      return cloudStorageHandler.listBuckets()
        .then(() => {
          throw new Error('Unexpected success');
        })
        .catch((error) => {
          expect(error.message).to.be.equal(errorResponse.error.message);
        });
    });

    it('should fail with expected error when access token is not determined', () => {
      const expectedError = new Error('Invalid credentials');
      const stub = sinon.stub(accessTokenManager, 'getAccessToken').rejects(expectedError);
      stubs.push(stub);

      return cloudStorageHandler.listBuckets()
        .then(() => {
          throw new Error('Unexpected success');
        })
        .catch((error) => {
          expect(error).to.be.equal(expectedError);
        });
    });
  });
});
