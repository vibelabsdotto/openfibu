import { useSyncExternalStore } from "react"

/**
 * Writes that keep their open request in the same storage slot. A form steps
 * aside while its write runs, so the next one can start before the first is
 * through: they run one after another, and a request that is still under way
 * is not reported as an unconfirmed one.
 */
const last = new Map<string, Promise<unknown>>()
const claimed = new Set<string>()
const watching = new Set<() => void>()
const tell = () => watching.forEach((notify) => notify())
const watch = (notify: () => void) => {
  watching.add(notify)
  return () => { watching.delete(notify) }
}

export async function inOrder<T>(slot: string, work: () => Promise<T>): Promise<T> {
  const before = last.get(slot)
  const run = (async () => {
    if (before) await before.catch(() => undefined)
    try { return await work() }
    finally { if (claimed.delete(slot)) tell() }
  })()
  last.set(slot, run)
  try { return await run }
  finally { if (last.get(slot) === run) last.delete(slot) }
}
/** The running write has stored its request; until it ends the slot counts as under way. */
export function claim(slot: string) {
  claimed.add(slot)
  tell()
}
export const underWay = (slot: string) => claimed.has(slot)
export const useUnderWay = (slot: string) => useSyncExternalStore(watch, () => claimed.has(slot), () => false)
