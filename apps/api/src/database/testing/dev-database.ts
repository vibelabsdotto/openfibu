/** Database suites write only into their own schemas of the shared local
 * development database. Every other target is refused, whatever the user name. */
export function devTestDatabaseUrl(value = process.env.VA_ISO_DB): string {
  const pattern =
    /^postgres:\/\/[A-Za-z0-9_-]+@127\.0\.0\.1:55436\/vibeaccounting_dev$/;
  if (!value || !pattern.test(value)) throw new Error('unsafe_test_database');
  return value;
}
