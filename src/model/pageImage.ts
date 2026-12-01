import { MAX_SOURCE_PIXELS, MAX_SOURCE_SIDE } from './referencePlan'
import { UserError } from './userError'

/* PDF pages and SVG files have no pixels of their own: they are drawn as an ordinary PNG, as large as a source may be. */

/** Longest side compared with the shortest one */
export const MAX_PAGE_ASPECT = 50

/** The largest scale that a page of this size may be drawn at */
export const pageScale = (width: number, height: number) => Math.min(MAX_SOURCE_SIDE / Math.max(width, height), Math.sqrt(MAX_SOURCE_PIXELS / (width * height)))

/** One color everywhere */
function isBlank(canvas: HTMLCanvasElement): boolean {
  const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height)
  const pixels = new Uint32Array(data.buffer)
  return pixels.every(pixel => pixel === pixels[0])
}

/** The drawn page as a file; `blank` is the message for a page with nothing on it */
export async function pageFile(canvas: HTMLCanvasElement, name: string, blank: string): Promise<File> {
  if (isBlank(canvas)) throw new UserError(blank)
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
  if (!blob) throw new Error('encoding failed')
  return new File([blob], name, { type: 'image/png' })
}
