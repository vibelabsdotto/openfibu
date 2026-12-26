import { lazy, useEffect, useState, type ComponentType } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { quiet } from "@/lib/resources"

type OnDemand<P> = ComponentType<P> & { preload: () => Promise<unknown> }

/**
 * A view whose code loads when it is first needed. Once `preload` has loaded
 * it, the view opens in the same frame: a plain `lazy` would still show its
 * placeholder once, and React keeps a placeholder for 300 ms.
 */
export function onDemand<P extends object>(load: () => Promise<ComponentType<P>>): OnDemand<P> {
  let ready: ComponentType<P> | undefined
  let pending: Promise<{ default: ComponentType<P> }> | undefined
  const preload = () =>
    (pending ??= load().then(
      (view) => ({ default: (ready = view) }),
      (error: unknown) => {
        // The next attempt asks again.
        pending = undefined
        throw error
      },
    ))
  const Waiting = lazy(preload)
  function View(props: P) {
    const [Shown] = useState<ComponentType<P>>(() => ready ?? (Waiting as unknown as ComponentType<P>))
    return <Shown {...props} />
  }
  return Object.assign(View, { preload })
}

/** Work for quiet moments: runs one step after another once the page has its data. */
export function useQuietWork(steps: readonly (() => unknown)[]) {
  const client = useQueryClient()
  const [work] = useState(steps)
  useEffect(() => {
    let stopped = false
    void (async () => {
      for (const step of work) {
        do await new Promise((resolve) => setTimeout(resolve, 100))
        while (!stopped && !quiet(client))
        if (stopped) return
        // What fails here is requested again by the click.
        await Promise.resolve(step()).catch(() => undefined)
      }
    })()
    return () => { stopped = true }
  }, [client, work])
}
