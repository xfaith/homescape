import type { Point2 } from './floorPlanCoordinates'

/*
 * Walls by a color the user picked in the image, instead of by brightness: gray or colored walls next to darker furniture.
 * Only walls are found this way. Windows and door symbols are thin lines, often in another color, and are still found by
 * brightness. No browser functions apart from `pickWallColor`: the rest also runs in the detection worker.
 */

/** Pixels this much of the way from the wall color to the background still count: the soft edges of walls */
const EDGE = 0.45
/** Limits of that distance (0 to 441): the noise of photos and scans, and colors that are clearly different */
const MIN_DISTANCE = 24
const MAX_DISTANCE = 80
/** Hatched walls are thin lines, which are paler than the color that was picked: the distance may be this much larger */
const HATCHED = 2.2
/** The threshold of the plan type at which the distance is used as it is; the Walls slider changes it */
const USUAL_THRESHOLD = 130
/** A picked color this close to the background would turn the whole image into one wall */
export const MIN_CONTRAST = 40

export type Rgb = readonly [number, number, number]

export const isHexColor = (value: string) => /^#[0-9a-f]{6}$/.test(value)
export const hexToRgb = (hex: string): Rgb => [Number.parseInt(hex.slice(1, 3), 16), Number.parseInt(hex.slice(3, 5), 16), Number.parseInt(hex.slice(5, 7), 16)]
const rgbToHex = (rgb: Rgb) => `#${rgb.map(value => Math.round(value).toString(16).padStart(2, '0')).join('')}`
export const colorDistance = (a: Rgb, b: Rgb) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])

/**
 * Marks the pixels of about the wall color. `threshold` is the one of the plan type: higher finds more. `hatched` is for
 * walls made of thin lines.
 */
export function matchWallColor(pixels: Uint8ClampedArray, wall: Rgb, background: Rgb, threshold: number, hatched: boolean): Uint8Array {
  const share = Math.max(0.6, Math.min(1.4, threshold / USUAL_THRESHOLD))
  const reach = Math.max(MIN_DISTANCE, Math.min(MAX_DISTANCE, colorDistance(wall, background) * EDGE)) * share * (hatched ? HATCHED : 1)
  const limit = reach * reach
  const result = new Uint8Array(pixels.length / 4)
  for (let i = 0; i < result.length; i++) {
    const r = pixels[i * 4] - wall[0], g = pixels[i * 4 + 1] - wall[1], b = pixels[i * 4 + 2] - wall[2]
    if (r * r + g * g + b * b <= limit) result[i] = 1
  }
  return result
}

/**
 * The color at a point of the image (normalized): the middle one of the pixels around it, so a speck, a hatch line or a
 * soft edge next to the pointer does not decide.
 */
export function pickWallColor(image: HTMLCanvasElement, point: Point2): string | null {
  if (!(point.x >= 0 && point.y >= 0 && point.x <= 1 && point.y <= 1)) return null
  const radius = Math.max(1, Math.round(Math.max(image.width, image.height) / 1000))
  const x = Math.min(image.width - 1, Math.floor(point.x * image.width)), y = Math.min(image.height - 1, Math.floor(point.y * image.height))
  const x0 = Math.max(0, x - radius), y0 = Math.max(0, y - radius)
  const w = Math.min(image.width, x + radius + 1) - x0, h = Math.min(image.height, y + radius + 1) - y0
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const context = canvas.getContext('2d')
  if (!context) return null
  // On white, like the detection
  context.fillStyle = '#ffffff'
  context.fillRect(0, 0, w, h)
  context.drawImage(image, x0, y0, w, h, 0, 0, w, h)
  const { data } = context.getImageData(0, 0, w, h)
  const middle = (channel: number) => {
    const values = Array.from({ length: w * h }, (_, i) => data[i * 4 + channel]).sort((a, b) => a - b)
    return values[values.length >> 1]
  }
  return rgbToHex([middle(0), middle(1), middle(2)])
}
