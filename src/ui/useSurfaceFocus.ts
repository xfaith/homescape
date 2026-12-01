import { useEffect, useRef } from 'react'

/** The focused element is gone, such as the button that opened or closed a surface: Tab would start at the top of the page */
const lost = () => !document.activeElement || document.activeElement === document.body

/**
 * Keyboard focus for a large surface (give it tabIndex -1). It takes the focus only when that would be lost, so work in
 * the side panel goes on. When it closes, the focus goes back to where it was, else to the button that opens it again.
 */
export function useSurfaceFocus<T extends HTMLElement>() {
  const surface = useRef<T>(null)
  useEffect(() => {
    const before = document.activeElement
    const opened = requestAnimationFrame(() => { if (lost()) surface.current?.focus({ preventScroll: true }) })
    return () => {
      cancelAnimationFrame(opened)
      // One frame later than a surface that opens in the same step, which then has the focus already
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (!lost()) return
        const target = before instanceof HTMLElement && before !== document.body && before.isConnected ? before : document.querySelector<HTMLElement>('[data-open-surface]')
        target?.focus({ preventScroll: true })
      }))
    }
  }, [])
  return surface
}
