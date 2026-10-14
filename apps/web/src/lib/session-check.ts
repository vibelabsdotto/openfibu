/**
 * Shared transport for the client-side owner checks (Konto-/Mandantenwechsel).
 *
 * Every check still reads the session freshly from the server; nothing is
 * cached across time. Checks requested in the same tick share one request.
 * That request is dispatched only after the current synchronous work, so it
 * is never older than any data request a caller dispatched before asking.
 * Callers that need to verify a read therefore dispatch the read first and
 * the check right after it, instead of waiting for a separate check before
 * and after the read.
 */
export function createSessionReader<T>(
  load: () => Promise<T>,
): (signal?: AbortSignal) => Promise<T> {
  let batch: Promise<T> | null = null
  return (signal) => {
    signal?.throwIfAborted()
    if (!batch) {
      const current: Promise<T> = Promise.resolve().then(() => {
        // Later callers start a new request: this one is dispatched now.
        if (batch === current) batch = null
        return load()
      })
      batch = current
    }
    return withSignal(batch, signal)
  }
}

function withSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason)
    if (signal.aborted) return abort()
    signal.addEventListener("abort", abort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener("abort", abort)
        resolve(value)
      },
      (error: unknown) => {
        signal.removeEventListener("abort", abort)
        reject(error)
      },
    )
  })
}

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
