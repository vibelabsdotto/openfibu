/** Columns that held whole files until 0080. */
export const FILE_KEYS = [
  'finalized_pdf_b64',
  'finalized_xml',
  'content_base64',
  'pdf_b64',
] as const;

/** The value without the files old frozen snapshots carry inside. A snapshot
 * from before 0080 then compares with the books of today; the hashes of the
 * files stay in it, so a changed file still shows. The stored snapshot itself
 * is never rewritten. */
export function withoutFiles<T>(value: T): T {
  if (value === null || typeof value !== 'object' || value instanceof Date)
    return value;
  if (Array.isArray(value)) return value.map(withoutFiles) as T;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !(FILE_KEYS as readonly string[]).includes(key))
      .map(([key, entry]) => [key, withoutFiles(entry)]),
  ) as T;
}
