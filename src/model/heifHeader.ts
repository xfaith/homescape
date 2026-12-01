/*
 * Reads the header of AVIF and HEIC files, which are built from the same boxes: a 32-bit length, four letters and the
 * content. Nothing is decoded.
 */

/** Real files have a few dozen */
const MAX_BOXES = 10_000

interface Box {
  type: string
  start: number
  end: number
}

export interface HeifHeader {
  format: 'avif' | 'heic'
  width: number
  height: number
}

/** The boxes between two places; null when one of them does not fit, or when there are too many */
function boxesIn(bytes: Uint8Array, view: DataView, from: number, to: number): Box[] | null {
  const boxes: Box[] = []
  for (let at = from; at < to;) {
    if (at + 8 > to || boxes.length >= MAX_BOXES) return null
    const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8))
    let length = view.getUint32(at), header = 8
    if (length === 1) {
      if (at + 16 > to) return null
      length = view.getUint32(at + 8) * 2 ** 32 + view.getUint32(at + 12)
      header = 16
    } else if (length === 0) length = to - at
    if (length < header || at + length > to) return null
    boxes.push({ type, start: at + header, end: at + length })
    at += length
  }
  return boxes
}

/**
 * Pixel size and format of an AVIF or HEIC file; null for anything else, for damaged headers and for animations. A file
 * can hold several pictures, such as the tiles of a photo and its preview: the largest size of them counts.
 */
export function heifHeader(bytes: Uint8Array): HeifHeader | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (bytes.length < 16 || view.getUint32(4) !== 0x66747970) return null // 'ftyp'
  const top = boxesIn(bytes, view, 0, bytes.length)
  // Animations keep their frames, with sizes of their own, in a 'moov' box
  if (!top || top.some(box => box.type === 'moov')) return null
  const metas = top.filter(box => box.type === 'meta')
  if (metas.length !== 1) return null
  /** The only box of a type inside another one; `skip` is what comes before its boxes */
  const inside = (box: Box, type: string, skip = 0) => {
    const found = boxesIn(bytes, view, box.start + skip, box.end)?.filter(entry => entry.type === type)
    return found?.length === 1 ? found[0] : null
  }
  const properties = inside(metas[0], 'iprp', 4)
  const container = properties && inside(properties, 'ipco')
  const entries = container && boxesIn(bytes, view, container.start, container.end)
  if (!entries) return null
  const format = entries.some(box => box.type === 'hvcC') ? 'heic' : entries.some(box => box.type === 'av1C') ? 'avif' : null
  let width = 0, height = 0
  for (const { type, start, end } of entries) {
    if (type !== 'ispe') continue
    if (end - start < 12) return null
    width = Math.max(width, view.getUint32(start + 4))
    height = Math.max(height, view.getUint32(start + 8))
  }
  return format && width && height ? { format, width, height } : null
}
