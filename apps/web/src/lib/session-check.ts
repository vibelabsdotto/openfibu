/** Settles a dispatched read and its identity check; a failed check wins. */
export async function confirmedRead<T>(
  read: Promise<T>,
  check: Promise<unknown>,
): Promise<T> {
  const [value, identity] = await Promise.allSettled([read, check])
  if (identity.status === "rejected") throw identity.reason
  if (value.status === "rejected") throw value.reason
  return value.value
}
