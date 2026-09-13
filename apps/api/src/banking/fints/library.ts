import type { Library } from './engine';

/** Native import remains native in the API's NodeNext/CommonJS output. */
export async function loadLibrary(): Promise<Library> {
  return import('lib-fints');
}
