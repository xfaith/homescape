import { create } from 'zustand'
import { t } from '@/i18n'
import { useFloorPlanEditor } from './floorPlanEditor'
import type { Point2 } from './floorPlanCoordinates'
import { heifHeader } from './heifHeader'
import { IDENTITY, type Corners, type Projection } from './floorPlanProjection'
import { uid } from './ids'
import { UserError } from './userError'

/** A line drawn on the image (normalized points) and its real length in metres; null until it is typed */
export interface ScaleMeasurement {
  id: string
  a: Point2
  b: Point2
  distance: number | null
}

/** Where the scale comes from. 'none': still the placeholder width, so nothing may be detected with it. */
export type ScaleSource = 'none' | 'estimated' | 'typed' | 'measured'

/** Steps of the floor plan guide (floorPlanGuide.ts) */
export type GuideStep = 'image' | 'scale' | 'detect' | 'review'

/**
 * A pending change of the image: first mirrored left to right, then quarter turns clockwise, then degrees, then a crop
 * normalized to the turned image
 */
export interface ImageAdjustment {
  mirror: boolean
  turns: number
  angle: number
  crop: { x: number; y: number; w: number; h: number }
}

/** Allowed width of a reference image in metres, and the placeholder of a new one */
export const MIN_REFERENCE_WIDTH = 0.5
export const MAX_REFERENCE_WIDTH = 100
const DEFAULT_REFERENCE_WIDTH = 10

export interface ReferencePlan {
  /** New for every uploaded image, even one with the same file name */
  id: string
  /** The image in use: `source` seen through `toSource` (floorPlanImage.ts) */
  image: HTMLCanvasElement
  /** The uploaded image, never changed */
  source: HTMLCanvasElement
  /** Maps normalized coordinates of `image` to those of `source` */
  toSource: Projection
  /** Counts image changes: normalized coordinates of another revision mean another place */
  revision: number
  name: string
  aspect: number

  /** Physical image width in meters */
  width: number
  scaleSource: ScaleSource
  measurements: ScaleMeasurement[]

  /** Guide: the current step, and whether its large surface is open */
  step: GuideStep
  open: boolean
  /** Lines and image changes that are not applied yet: moving between steps keeps them */
  scaleDraft: ScaleMeasurement[] | null
  imageDraft: ImageAdjustment | null
  /** Corners of the plan in a photo taken at an angle, while they are being placed */
  cornerDraft: Corners | null

  /** Center position in world coordinates */
  x: number
  z: number

  /** Rotation in degrees */
  rotation: number

  opacity: number
  visible: boolean
}
type ReferenceSettings = Partial<
  Omit<ReferencePlan, 'id' | 'name'>
>

interface ReferenceState {
  plans: Record<string, ReferencePlan>

  /** `beforeReplace` runs once the new image was opened; when it fails, nothing changes */
  load: (key: string, file: File, beforeReplace?: () => Promise<void>) => Promise<void>
  update: (key: string, patch: ReferenceSettings) => void
  remove: (key: string) => void
  /** Puts a finished plan in place (a reopened draft or project) */
  put: (key: string, plan: ReferencePlan) => void
}

/** Photos of 48 and 50 megapixels have about 10 to 25 MB */
const MAX_FILE_MB = 30
export const MAX_TEXTURE_SIZE = 2048
/**
 * The uploaded image is kept larger than the one in use, so one floor cropped out of a sheet with several keeps its
 * detail. The pixel limit keeps drafts and the memory of phones small (8 megapixels take 32 MB).
 */
export const MAX_SOURCE_SIDE = 4096
export const MAX_SOURCE_PIXELS = 8_000_000
/**
 * Decoding happens at full size before the image is scaled down, so a small, highly compressed file of huge pixel
 * dimensions can take gigabytes. 64 megapixels (about 256 MB decoded) are enough for the photos of current phones.
 */
export const MAX_MEGAPIXELS = 64
const MAX_SIDE = 16_384
export const isTooLarge = ({ width, height }: { width: number; height: number }) => width > MAX_SIDE || height > MAX_SIDE || width * height > MAX_MEGAPIXELS * 1_000_000

/**
 * Pixel size from a WebP header. The size of the whole image comes first in some files, and the decoder then reads the
 * frame's own size: the larger one counts, so a small size cannot hide a huge frame. Animations are refused.
 */
function webpSize(bytes: Uint8Array, view: DataView): { width: number; height: number } | null {
  const uint24 = (at: number) => bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16)
  let width = 0, height = 0
  for (let at = 12; at + 18 <= bytes.length;) {
    const type = String.fromCharCode(...bytes.subarray(at, at + 4))
    const data = at + 8
    if (type === 'VP8X') {
      if (bytes[data] & 2) return null
      width = uint24(data + 4) + 1
      height = uint24(data + 7) + 1
    } else if (type === 'VP8 ') {
      if (bytes[data + 3] !== 0x9d || bytes[data + 4] !== 0x01 || bytes[data + 5] !== 0x2a) return null
      return { width: Math.max(width, view.getUint16(data + 6, true) & 0x3fff), height: Math.max(height, view.getUint16(data + 8, true) & 0x3fff) }
    } else if (type === 'VP8L') {
      if (bytes[data] !== 0x2f) return null
      const size = view.getUint32(data + 1, true)
      return { width: Math.max(width, (size & 0x3fff) + 1), height: Math.max(height, ((size >>> 14) & 0x3fff) + 1) }
    }
    // Chunks are padded to an even length
    const length = view.getUint32(at + 4, true)
    at = data + length + (length % 2)
  }
  return null
}

/** Pixel size from a PNG, JPEG, WebP, AVIF or HEIC header, read without decoding the image; null when it cannot be found. */
export function imageHeaderSize(bytes: Uint8Array): { width: number; height: number } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  // PNG: signature, then the IHDR chunk with width and height as big-endian 32-bit numbers
  if (bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return { width: view.getUint32(16), height: view.getUint32(20) }
  }
  if (bytes.length >= 12 && view.getUint32(0) === 0x52494646 && view.getUint32(8) === 0x57454250) return webpSize(bytes, view)
  const heif = heifHeader(bytes)
  if (heif) return { width: heif.width, height: heif.height }
  // JPEG: walk the segments to the first start-of-frame marker (SOF0-SOF15 except DHT, JPG and DAC)
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let at = 2
    while (at + 9 < bytes.length) {
      if (bytes[at] !== 0xff) { at++; continue }
      const marker = bytes[at + 1]
      if (marker === 0xff) { at++; continue }
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { at += 2; continue }
      const length = view.getUint16(at + 2)
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { height: view.getUint16(at + 5), width: view.getUint16(at + 7) }
      }
      if (length < 2) return null
      at += 2 + length
    }
  }
  return null
}

/** The browser's own message is in its language and says little */
const damagedImage = () => new UserError(t('This image could not be opened. It may be damaged, or too large for this device.'))

/** Decodes an image after checking its size from the header, as large as a source may be */
export async function decodeReference(file: Blob): Promise<{ canvas: HTMLCanvasElement; aspect: number }> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  const size = imageHeaderSize(bytes)
  if (!size || !size.width || !size.height) throw new UserError(t('This file is not a readable PNG, JPEG, WebP, AVIF or SVG image.'))
  if (isTooLarge(size)) {
    throw new UserError(t('The image is too large ({width} × {height} pixels). Use an image under {limit} megapixels.', { width: size.width, height: size.height, limit: MAX_MEGAPIXELS }))
  }
  const bitmap = await createImageBitmap(file).catch((error: unknown) => {
    console.warn(error)
    // Safari opens them, most other browsers do not
    if (heifHeader(bytes)?.format === 'heic') throw new UserError(t('This browser cannot open this HEIC photo. Save it as JPEG or PNG and use that instead.'))
    throw damagedImage()
  })
  try {
    if (!bitmap.width || !bitmap.height) throw damagedImage()
    const canvas = scaledCanvas(bitmap, Math.min(1, MAX_SOURCE_SIDE / Math.max(bitmap.width, bitmap.height), Math.sqrt(MAX_SOURCE_PIXELS / (bitmap.width * bitmap.height))))
    if (!canvas) throw damagedImage()
    return { canvas, aspect: bitmap.width / bitmap.height }
  } finally {
    bitmap.close()
  }
}

function scaledCanvas(image: HTMLCanvasElement | ImageBitmap, scale: number): HTMLCanvasElement | null {
  const canvas = document.createElement('canvas')
  // Rounded down: rounding up could pass a limit by a few pixels, and the image would shrink again when it is reopened
  canvas.width = Math.max(1, Math.floor(image.width * scale + 1e-6))
  canvas.height = Math.max(1, Math.floor(image.height * scale + 1e-6))
  const context = canvas.getContext('2d')
  if (!context) return null
  context.imageSmoothingQuality = 'high'
  context.drawImage(image, 0, 0, canvas.width, canvas.height)
  return canvas
}

/** The whole source as an image to work with: the source itself unless it is too large for a texture */
export function workingImage(source: HTMLCanvasElement): HTMLCanvasElement | null {
  const scale = MAX_TEXTURE_SIZE / Math.max(source.width, source.height)
  return scale < 1 ? scaledCanvas(source, scale) : source
}

export const referenceKey = (
  homeId: string,
  levelId: string,
) => `${homeId}:${levelId}`

export const useReferencePlan = create<ReferenceState>(
  (set) => ({
    plans: {},

    load: async (key, file, beforeReplace) => {
      // The kind of image comes from its content: some systems give files no type
      if (file.size > MAX_FILE_MB * 1024 * 1024) throw new UserError(t('The file is too large. Use an image under {size} MB.', { size: MAX_FILE_MB }))

      const { canvas, aspect } = await decodeReference(file)
      const image = workingImage(canvas)
      if (!image) throw damagedImage()
      await beforeReplace?.()
      const plan: ReferencePlan = {
        id: uid('ref'),
        image,
        source: canvas,
        toSource: IDENTITY,
        revision: 0,
        name: file.name,
        aspect,
        width: DEFAULT_REFERENCE_WIDTH,
        scaleSource: 'none',
        measurements: [],
        step: 'image',
        open: true,
        scaleDraft: null,
        imageDraft: null,
        cornerDraft: null,
        x: 0,
        z: 0,
        rotation: 0,
        opacity: 0.65,
        visible: true,
      }

      // A new image is a different coordinate frame: the old corrections go in the same step, only after decoding
      // succeeded, so they can never be applied to the new image.
      useFloorPlanEditor.getState().remove(key)

      set((s) => ({
        plans: {
          ...s.plans,
          [key]: plan,
        },
      }))
    },

    update: (key, patch) =>
      set((s) => {
        const plan = s.plans[key]

        if (!plan) return s

        return {
          plans: {
            ...s.plans,
            [key]: {
              ...plan,
              ...patch,
            },
          },
        }
      }),

    remove: (key) =>
      set((s) => {
        const plans = { ...s.plans }
        delete plans[key]

        return { plans }
      }),

    put: (key, plan) => set((s) => ({ plans: { ...s.plans, [key]: plan } })),
  }),
)

/** Moves a reference and its corrections to another floor */
export function moveReference(from: string, to: string) {
  const plan = useReferencePlan.getState().plans[from]
  if (!plan || from === to) return
  const editor = useFloorPlanEditor.getState()
  const session = editor.sessions[from]
  if (session) editor.save(to, session)
  useReferencePlan.getState().put(to, plan)
  editor.remove(from)
  useReferencePlan.getState().remove(from)
}