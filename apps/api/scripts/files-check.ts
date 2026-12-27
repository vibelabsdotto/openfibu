import {
  checkDocumentStorage,
  DocumentStorageError,
} from '../src/documents/document-storage';

/** Runs before the API of a self-hosted installation. Wrong settings show now
 * instead of at the first document. A provider that is only down must not take
 * the rest of the bookkeeping with it. */
export async function runFilesCheck(): Promise<number> {
  try {
    await checkDocumentStorage();
    return 0;
  } catch (error) {
    if (!(error instanceof DocumentStorageError)) throw error;
    process.stderr.write(`${error.message}\n`);
    return error.temporary ? 0 : 1;
  }
}
// A request that never gets an answer would keep the process open.
if (require.main === module)
  void runFilesCheck().then((code) => process.exit(code));
