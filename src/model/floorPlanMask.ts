import { STROKE_KIND } from './floorPlanStrokes'

/*
 * Colors of the detection mask. The mask is stored as an image and read again for the preview and the generation, so its
 * colors are data: everything that writes or reads them does it here. Pure: it runs in the detection worker.
 */

type Rgb = readonly [number, number, number]

const WALL_RGB: Rgb = [239, 68, 68]
const DOORWAY_RGB: Rgb = [249, 115, 22]
const WINDOW_RGB: Rgb = [59, 130, 246]
const REPAIR_RGB: Rgb = [168, 85, 247]
const VIRTUAL_BOUNDARY_RGB: Rgb = [20, 184, 166]
const WALL_OPENING_RGB: Rgb = [234, 179, 8]
const OUTDOOR_BOUNDARY_RGB: Rgb = [132, 204, 22]
const ALPHA = 210
/** The mask is half transparent, so storing it as an image changes its colors a little */
const TOLERANCE = 4

const hasColor = (data: Uint8ClampedArray, index: number, color: Rgb) => {
  const i = index * 4
  return data[i + 3] > 0 && Math.abs(data[i] - color[0]) < TOLERANCE && Math.abs(data[i + 1] - color[1]) < TOLERANCE && Math.abs(data[i + 2] - color[2]) < TOLERANCE
}

export const isDoorCell = (mask: Uint8ClampedArray, index: number) => hasColor(mask, index, DOORWAY_RGB)
const isWindowCell = (mask: Uint8ClampedArray, index: number) => hasColor(mask, index, WINDOW_RGB)
/** An opening without a door that the user painted */
export const isOpeningCell = (mask: Uint8ClampedArray, index: number) => hasColor(mask, index, WALL_OPENING_RGB)
export const isVirtualCell = (mask: Uint8ClampedArray, index: number) => hasColor(mask, index, VIRTUAL_BOUNDARY_RGB)

/** 0: no opening, 1: door, 2: window, 3: opening painted by the user */
export type OpeningKind = 0 | 1 | 2 | 3

export const openingKind = (mask: Uint8ClampedArray, index: number): OpeningKind =>
  isDoorCell(mask, index) ? 1 : isWindowCell(mask, index) ? 2 : isOpeningCell(mask, index) ? 3 : 0

/** By stroke number. Erased cells are no barrier, so they have no color. */
const STROKE_RGB: Partial<Record<number, Rgb>> = {
  [STROKE_KIND.wall]: WALL_RGB,
  [STROKE_KIND.door]: DOORWAY_RGB,
  [STROKE_KIND.window]: WINDOW_RGB,
  [STROKE_KIND.virtual]: VIRTUAL_BOUNDARY_RGB,
  [STROKE_KIND.opening]: WALL_OPENING_RGB,
  [STROKE_KIND.outdoor]: OUTDOOR_BOUNDARY_RGB,
}

interface MaskCells {
  barrier: Uint8Array
  structural: Uint8Array
  windows: Uint8Array
  doorways: Uint8Array
  repairs: Uint8Array
  manual: Uint8Array | null
}

/** Draws the mask: every barrier gets the color of what it is. `windowsFirst` also shows windows that lie in a drawn wall. */
export function paintMask({ barrier, structural, windows, doorways, repairs, manual }: MaskCells, windowsFirst: boolean): Uint8ClampedArray<ArrayBuffer> {
  const mask = new Uint8ClampedArray(barrier.length * 4)
  for (let i = 0; i < barrier.length; i++) {
    if (!barrier[i]) continue
    const painted = manual ? STROKE_RGB[manual[i]] : undefined
    const color = painted
      ?? (structural[i] && !(windowsFirst && windows[i]) ? WALL_RGB
        : windows[i] ? WINDOW_RGB
        : doorways[i] ? DOORWAY_RGB
        : repairs[i] ? REPAIR_RGB
        : WALL_RGB)
    mask[i * 4] = color[0]
    mask[i * 4 + 1] = color[1]
    mask[i * 4 + 2] = color[2]
    mask[i * 4 + 3] = ALPHA
  }
  return mask
}
