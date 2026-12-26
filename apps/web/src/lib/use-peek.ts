import { useEffect, useMemo, useRef, type PointerEvent, type FocusEvent } from "react"

/** A pointer that only crosses a row on its way does not count. */
const settleMs = 60

/**
 * Reads the content behind a row or tab before the click: when the pointer
 * rests on it, a finger touches it, or the keyboard reaches it.
 */
export function usePeek(selector: string, peek: (element: HTMLElement) => void) {
  const work = useRef(peek)
  useEffect(() => { work.current = peek })
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const last = useRef<Element | null>(null)
  return useMemo(() => {
    const find = (target: EventTarget) => (target instanceof Element ? target.closest<HTMLElement>(selector) : null)
    return {
      onPointerOver: (event: PointerEvent) => {
        const element = find(event.target)
        if (element === last.current) return
        last.current = element
        clearTimeout(timer.current)
        if (element) timer.current = setTimeout(() => work.current(element), settleMs)
      },
      onPointerDown: (event: PointerEvent) => {
        clearTimeout(timer.current)
        const element = find(event.target)
        if (element) work.current(element)
      },
      onPointerLeave: () => {
        last.current = null
        clearTimeout(timer.current)
      },
      onFocus: (event: FocusEvent) => {
        const element = find(event.target)
        if (element) work.current(element)
      },
    }
  }, [selector])
}
