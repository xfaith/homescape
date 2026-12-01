import { useSyncExternalStore } from 'react'
import { WIDE_PX } from './panelState'

const wide = window.matchMedia(`(min-width: ${WIDE_PX}px)`)
const subscribe = (changed: () => void) => {
  wide.addEventListener('change', changed)
  return () => wide.removeEventListener('change', changed)
}

/** Whether the panel is a column on the right; on narrow screens it is a sheet at the bottom */
export const useWide = () => useSyncExternalStore(subscribe, () => wide.matches)
