/*
 * Light lines on a dark background (a white on blue blueprint, a dark mode drawing). The detector looks for dark walls, so
 * such an image is first turned into dark lines on white. Pure pixel work: it also runs in the detection worker.
 */

/** RGBA pixels, four bytes each */
type Pixels = Uint8ClampedArray

const BIN = 8
const BINS = 256 / BIN
/** The background is one flat color over at least this share of the image... */
const MIN_BACKGROUND = 0.4
/** ...darker than this... */
const MAX_BACKGROUND = 130
/** ...with clearly lighter lines on at least this share of it */
const MIN_CONTRAST = 60
const MIN_LINES = 0.004

export interface Background {
  /** Light lines on a dark background */
  dark: boolean
  /** Average color of the background */
  color: [number, number, number]
  /** Brightness of the background and of the lightest lines (0 to 255) */
  level: number
  lines: number
}

const brightness = (pixels: Pixels, i: number) => pixels[i] * 0.299 + pixels[i + 1] * 0.587 + pixels[i + 2] * 0.114

/**
 * The most common brightness is the background. A photo of a dark floor is spread over many shades and a plan with dark
 * walls has a light background, so neither counts as light on dark.
 */
export function analyzeBackground(pixels: Pixels): Background {
  const total = pixels.length / 4
  const histogram = new Float64Array(BINS)
  for (let i = 0; i < pixels.length; i += 4) histogram[Math.min(BINS - 1, Math.floor(brightness(pixels, i) / BIN))]++
  // A color close to the edge of a bin is split over two: look at three bins together
  let center = 0, share = 0
  for (let bin = 0; bin < BINS; bin++) {
    const sum = (histogram[bin - 1] ?? 0) + histogram[bin] + (histogram[bin + 1] ?? 0)
    if (sum > share) {
      share = sum
      center = bin
    }
  }
  const low = (center - 1) * BIN, high = (center + 2) * BIN
  let count = 0, level = 0
  const color: [number, number, number] = [0, 0, 0]
  for (let i = 0; i < pixels.length; i += 4) {
    const value = brightness(pixels, i)
    if (value < low || value >= high) continue
    count++
    level += value
    for (let c = 0; c < 3; c++) color[c] += pixels[i + c]
  }
  level = count ? level / count : 255
  // Brightness of the lightest 1.5%: the lines, without single bright pixels
  let lines = 255, seen = 0
  for (let bin = BINS - 1; bin >= 0; bin--) {
    seen += histogram[bin]
    if (seen >= total * 0.015 || bin === 0) {
      lines = (bin + 0.5) * BIN
      break
    }
  }
  let light = 0
  for (let bin = Math.ceil((level + MIN_CONTRAST) / BIN); bin < BINS; bin++) light += histogram[bin]
  return {
    dark: total > 0 && share >= total * MIN_BACKGROUND && level < MAX_BACKGROUND && light >= total * MIN_LINES,
    color: count ? [Math.round(color[0] / count), Math.round(color[1] / count), Math.round(color[2] / count)] : [255, 255, 255],
    level,
    // Thin lines cover little of the image, and then the lightest 1.5% are partly background
    lines: Math.max(lines, level + MIN_CONTRAST),
  }
}

/** Dark gray lines on white: the background becomes white, the lightest lines black, whatever their colors were */
export function darkOnLight(pixels: Pixels, { level, lines }: Pick<Background, 'level' | 'lines'>): Pixels {
  const result = new Uint8ClampedArray(pixels.length)
  const range = Math.max(1, lines - level)
  for (let i = 0; i < pixels.length; i += 4) {
    const gray = 255 * (1 - Math.max(0, Math.min(1, (brightness(pixels, i) - level) / range)))
    result[i] = result[i + 1] = result[i + 2] = gray
    result[i + 3] = 255
  }
  return result
}

/** The image with dark walls on a light background, which is what everything else expects */
export const darkWalls = (pixels: Pixels, wallColor: 'dark' | 'light' | undefined, background = analyzeBackground(pixels)): Pixels =>
  (wallColor !== 'dark' && (wallColor === 'light' || background.dark) ? darkOnLight(pixels, background) : pixels)

/** Brightness of every pixel (0 to 255) */
export function brightnessOf(pixels: Pixels): Float32Array {
  const result = new Float32Array(pixels.length / 4)
  for (let i = 0; i < result.length; i++) result[i] = brightness(pixels, i * 4)
  return result
}

const known = new WeakMap<HTMLCanvasElement, Background>()

/** Background of an image, from a small copy; computed once per image */
export function imageBackground(image: HTMLCanvasElement): Background {
  const cached = known.get(image)
  if (cached) return cached
  const scale = Math.min(1, 512 / Math.max(1, image.width, image.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(image.width * scale))
  canvas.height = Math.max(1, Math.round(image.height * scale))
  const context = canvas.getContext('2d')
  if (!context) return { dark: false, color: [255, 255, 255], level: 255, lines: 255 }
  context.fillStyle = '#ffffff'
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.drawImage(image, 0, 0, canvas.width, canvas.height)
  const background = analyzeBackground(context.getImageData(0, 0, canvas.width, canvas.height).data)
  known.set(image, background)
  return background
}
