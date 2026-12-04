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
import { deepCopy, deepExtend, deepEqual } from '../../../common/deep-copy';

describe('deepCopy()', () => {
  it('should successfully make a copy of a Date object', () => {
    const source = new Date();
    expect(deepCopy(source)).to.deep.equal(source);
  });

  it('should successfully make a copy of a plain object', () => {
    const source = {a: -0.1, b: 'str', c: false};
    expect(deepCopy(source)).to.deep.equal(source);
  });

  it('should successfully make a copy of an Array', () => {
    const source = ['a', -0.5, true];
    expect(deepCopy(source)).to.deep.equal(source);
  });

  const nonObjects = [null, NaN, 0, 1, true, false, '', 'a', _.noop];
  nonObjects.forEach((nonObject) => {
    it('should successfully make a copy of a scalar: ' + JSON.stringify(nonObject), () => {
      expect(deepCopy(nonObject)).to.deep.equal(nonObject);
    });
  });

  it('should successfully make a copy of nested objects', () => {
    const nullFunction = () => {
      // null function.
    };
    const source = {
      a: -0.1, b: 'str', c: false, d: ['a', -0.5, true], e: {},
      f: {a: -0.1, b: 'str', c: false, d: [{}, 'a', null, undefined]},
      g: nullFunction,
    };
    const sourceCopy = deepCopy(source);
    expect(sourceCopy).to.deep.equal(source);
    expect(sourceCopy.g).to.equal(source.g);
  });

  it('should ignore prototype-polluting keys and not mutate Object.prototype', () => {
    const protoSource = JSON.parse(
      '{"a":1,"__proto__":{"polluted":true},' +
      '"prototype":{"pollutedProto":true},' +
      '"nested":{"__proto__":{"pollutedNested":true},"b":2},' +
      '"toString":{"pollutedToString":true}}');
    const ctorSource = JSON.parse(
      '{"a":2,"constructor":{"prototype":{"pollutedCtor":true}}}');
    const nullProtoSource = JSON.parse('{"__proto__":null,"x":1}');
    try {
      const protoResult = deepCopy(protoSource);
      const ctorResult = deepCopy(ctorSource);
      const nullProtoResult = deepCopy(nullProtoSource);
      expect(({} as any).polluted).to.be.undefined;
      expect(({} as any).pollutedCtor).to.be.undefined;
      expect(({} as any).pollutedProto).to.be.undefined;
      expect(({} as any).pollutedNested).to.be.undefined;
      expect((Object.prototype.toString as any).pollutedToString).to.be.undefined;
      expect(protoResult).to.deep.equal({
        a: 1,
        nested: {b: 2},
        toString: {pollutedToString: true},
      });
      expect(ctorResult).to.deep.equal({a: 2});
      expect(nullProtoResult).to.deep.equal({x: 1});
      expect(Object.getPrototypeOf(protoResult)).to.equal(Object.prototype);
      expect(Object.getPrototypeOf(protoResult.nested)).to.equal(Object.prototype);
      expect(Object.getPrototypeOf(nullProtoResult)).to.equal(Object.prototype);
      expect(Object.prototype.hasOwnProperty.call(ctorResult, 'constructor')).to.be.false;
      expect(Object.prototype.hasOwnProperty.call(protoResult, 'prototype')).to.be.false;
    } finally {
      delete (Object.prototype as any).polluted;
      delete (Object.prototype as any).pollutedCtor;
      delete (Object.prototype as any).pollutedProto;
      delete (Object.prototype as any).pollutedNested;
      delete (Object.prototype.toString as any).pollutedToString;
    }
  });

  it('should safely copy objects with an own hasOwnProperty key', () => {
    const source = JSON.parse('{"hasOwnProperty":"value","a":1}');
    expect(deepCopy(source)).to.deep.equal({hasOwnProperty: 'value', a: 1});
  });
});

describe('deepExtend()', () => {
  const nowTimestamp = new Date().getTime();
  it('should successfully copy a Date object', () => {
    const source = new Date(nowTimestamp);
    const target = {};

    expect(deepExtend(target, source)).to.deep.equal(new Date(nowTimestamp));
  });

  it('should successfully extend a nested object', () => {
    const nullFunction = () => {
      // null function.
    };
    const target = {y: 'overwriteme', z: '1'};
    const source = {
      a: -0.1, b: 'str', c: false, d: ['a', -0.5, true], e: {},
      f: {a: -0.1, b: 'str', c: false, d: [{}, 'a', null, undefined]},
      g: nullFunction, y: 'overwritten',
    };
    const expectedResult = {
      z: '1', a: -0.1, b: 'str', c: false, d: ['a', -0.5, true], e: {},
      f: {a: -0.1, b: 'str', c: false, d: [{}, 'a', null, undefined]},
      g: nullFunction, y: 'overwritten',
    };

    expect(deepExtend(target, source)).to.equal(target);
    expect(target).to.deep.equal(expectedResult);
  });

  it('should recursively merge existing own nested plain objects on target', () => {
    const existingNested = {keep: 1, overwrite: 'old'};
    const target: any = {nested: existingNested, untouched: true};
    const source = {nested: {overwrite: 'new', add: 2}};

    expect(deepExtend(target, source)).to.equal(target);
    expect(target.nested).to.equal(existingNested);
    expect(target).to.deep.equal({
      nested: {keep: 1, overwrite: 'new', add: 2},
      untouched: true,
    });
  });

  it('should successfully extend a function', () => {
    const nullFunction = () => {
      // null function.
    };
    const target = () => {
      const prop = 'target';
      return prop;
    };
    const source = {
      a: -0.1, b: 'str', c: false, d: ['a', -0.5, true], e: {},
      f: {a: -0.1, b: 'str', c: false, d: [{}, 'a', null, undefined]},
      g: nullFunction,
    };

    expect(deepExtend(target, source)).to.equal(target);
    for (const prop in target) {
      if (target.hasOwnProperty(prop)) {
        expect(target[prop]).to.deep.equal(source[prop]);
      }
    }
  });

  it('should ignore prototype-polluting keys and not mutate Object.prototype', () => {
    const target: any = {existing: true};
    const protoSource = JSON.parse(
      '{"__proto__":{"polluted":true},' +
      '"prototype":{"pollutedProto":true},' +
      '"toString":{"pollutedToString":true},' +
      '"safe":42}');
    const ctorSource = JSON.parse(
      '{"constructor":{"prototype":{"pollutedCtor":true}},"fromCtor":true}');
    const nullProtoTarget: any = {};
    const fnTarget: any = function testFn() {
      // Empty function target for prototype guard test.
    };
    try {
      expect(deepExtend(target, protoSource)).to.equal(target);
      expect(deepExtend(target, ctorSource)).to.equal(target);
      expect(deepExtend(nullProtoTarget, JSON.parse('{"__proto__":null,"x":1}')))
        .to.equal(nullProtoTarget);
      expect(deepExtend(fnTarget, JSON.parse('{"prototype":{"pollutedFnProto":true},"ok":1}')))
        .to.equal(fnTarget);
      expect(({} as any).polluted).to.be.undefined;
      expect(({} as any).pollutedCtor).to.be.undefined;
      expect(({} as any).pollutedProto).to.be.undefined;
      expect((Object.prototype.toString as any).pollutedToString).to.be.undefined;
      expect(fnTarget.prototype.pollutedFnProto).to.be.undefined;
      expect(fnTarget.ok).to.equal(1);
      expect(Object.getPrototypeOf(target)).to.equal(Object.prototype);
      expect(Object.getPrototypeOf(nullProtoTarget)).to.equal(Object.prototype);
      expect(target).to.deep.equal({
        existing: true,
        safe: 42,
        fromCtor: true,
        toString: {pollutedToString: true},
      });
      expect(Object.prototype.hasOwnProperty.call(target, 'constructor')).to.be.false;
      expect(Object.prototype.hasOwnProperty.call(target, 'prototype')).to.be.false;
    } finally {
      delete (Object.prototype as any).polluted;
      delete (Object.prototype as any).pollutedCtor;
      delete (Object.prototype as any).pollutedProto;
      delete (Object.prototype.toString as any).pollutedToString;
    }
  });
});

describe('deepEqual()', () => {
  it('should handle primitive type comparison', () => {
    expect(deepEqual('a', 'a')).to.be.true;
    expect(deepEqual(0, 0)).to.be.true;
    expect(deepEqual(-1.03, -1.03)).to.be.true;
    expect(deepEqual(true, true)).to.be.true;
    expect(deepEqual(null, null)).to.be.true;
    expect(deepEqual(undefined, undefined)).to.be.true;

    expect(deepEqual('a', 'b')).to.be.false;
    expect(deepEqual(-1.03, -1.029)).to.be.false;
    expect(deepEqual(true, false)).to.be.false;
    expect(deepEqual(null, undefined)).to.be.false;
    expect(deepEqual(undefined, 0)).to.be.false;
  });

  it('should handle function type comparison', () => {
    const func1 = () => { /* Empty block */ };
    const func2 = () => { /* Empty block */ };

    expect(deepEqual(func1, func1)).to.be.true;
    expect(deepEqual(func2, func2)).to.be.true;
    expect(deepEqual(func1, func2)).to.be.false;
  });

  it('should handle array type comparison', () => {
    const arr1 = ['a', undefined, 0, -1.03, true, false, null];
    const arr2 = ['a', undefined, 0, -1.03, true, false, null];
    const arr3 = ['a', null, 0, -1.03, true, false, undefined];
    const arr4 = ['a', undefined, 0, -1.03, true, false, null, 'extra'];

    expect(deepEqual(arr1, arr2)).to.be.true;
    expect(deepEqual(arr1, arr3)).to.be.false;
    expect(deepEqual(arr1, arr4)).to.be.false;
  });

  it('should handle object type comparison', () => {
    const obj1 = {a: 1, b: 0.04, c: 'str', d: undefined, e: null, f: [], g: ['a', 2], h: false};
    const obj2 = {a: 1, b: 0.04, c: 'str', d: undefined, e: null, f: [], g: ['a', 2], h: false};
    const obj3 = {a: 1, b: 0.04, c: 'str', d: undefined, e: null, f: [], g: ['a', 2, 3], h: false};

    expect(deepEqual({}, {})).to.be.true;
    expect(deepEqual({}, null)).to.be.false;
    expect(deepEqual({}, undefined)).to.be.false;
    expect(deepEqual(obj1, obj2)).to.be.true;
    expect(deepEqual(obj1, obj3)).to.be.false;
  });

  it('should handle nested object comparison', () => {
    const obj1 = {
      a: {
        b: [
          {
            c: {
              d: false,
              e: -0.02,
              f: true,
              g: ['str'],
              h: {
                i: 0,
              },
            },
          },
        ],
      },
    };
    const obj2 = {
      a: {
        b: [
          {
            c: {
              d: false,
              e: -0.02,
              f: true,
              g: ['str'],
              h: {
                i: 0,
              },
            },
          },
        ],
      },
    };
    const obj3 = {
      a: {
        b: [
          {
            c: {
              d: false,
              e: -0.02,
              f: true,
              g: ['str'],
              h: {
                // Deep mismatch.
                i: 1,
              },
            },
          },
        ],
      },
    };

    expect(deepEqual(obj1, obj2)).to.be.true;
    expect(deepEqual(obj1, obj3)).to.be.false;
  });

  it('should safely compare objects with an own hasOwnProperty key', () => {
    const obj1 = JSON.parse('{"hasOwnProperty":"value","a":1}');
    const obj2 = JSON.parse('{"hasOwnProperty":"value","a":1}');
    const obj3 = JSON.parse('{"hasOwnProperty":"other","a":1}');
    const obj4 = {x: 1, a: 1};

    expect(deepEqual(obj1, obj2)).to.be.true;
    expect(deepEqual(obj1, obj3)).to.be.false;
    expect(deepEqual(obj4, obj1)).to.be.false;
    expect(deepEqual(obj1, obj4)).to.be.false;
  });
});
