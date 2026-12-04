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

import {isNonNullObject} from './validator';
// tslint:disable-next-line:no-submodule-imports
import { UserCredential, GoogleAuthProvider } from 'firebase/auth';
/**
 * Defines a new read-only property directly on an object and returns the object.
 *
 * @param obj The object on which to define the property.
 * @param prop The name of the property to be defined or modified.
 * @param value The value associated with the property.
 */
export function addReadonlyGetter(obj: object, prop: string, value: any): void {
  Object.defineProperty(obj, prop, {
    value,
    // Make this property read-only.
    writable: false,
    // Include this property during enumeration of obj's properties.
    enumerable: true,
  });
}

/**
 * Removes entries in an object whose values are undefined and returns the same
 * object. This only removes the top-level undefined fields.
 *
 * @param obj The object whose undefined fields are to be removed.
 * @return The same object with undefined fields removed.
 */
export function removeUndefinedFields<T>(obj: T): T {
  // If obj is not a non-null object, return it back.
  if (!isNonNullObject(obj)) {
    return obj;
  }
  for (const key in obj) {
    if (typeof obj[key] === 'undefined') {
      delete obj[key];
    }
  }
  return obj;
}

/**
 * Returns a promise that resolves on DOM readiness.
 *
 * @param doc The document reference.
 * @return A promise that resolves when DOM is ready.
 */
export function onDomReady(doc: Document): Promise<void> {
  return new Promise((resolve) => {
    if (doc.readyState !== 'loading') {
      resolve();
    } else {
      doc.addEventListener('DOMContentLoaded', (event) => {
        resolve();
      });
    }
  });
}

/**
 * Sets the provided CSS URL dynamically to the current document.
 * @param doc The HTML document reference.
 * @param cssUrl The CSS URL to dynamically include.
 */
export function setStyleSheet(doc: Document, cssUrl: string) {
  const head = doc.getElementsByTagName('head')[0];
  const link = doc.createElement('link');
  link.rel = 'stylesheet';
  link.type = 'text/css';
  link.href = cssUrl;
  link.media = 'all';
  head.appendChild(link);
}


export { deepCopy, deepEqual, deepExtend } from '../../common/deep-copy';

/**
 * Selects the content within a text area and copies it to clipboard.
 * @param textAreaElement The text area to select.
 */
export function copyTextAreaContent(textAreaElement: HTMLTextAreaElement) {
  textAreaElement.select();
  document.execCommand('copy');
}

/**
 * Returns the OAuthCredential from the provided authentication result, if not null.
 * Returns null otherwise.
 * @param result  The authentication result to extract the credential from.
 */
export function getCredentialFromResult(result: UserCredential){
    let credential = null;
    if (result){
      credential = GoogleAuthProvider.credentialFromResult(result);
    }
    return credential;
  }