import { create } from 'zustand'
import { t } from '@/i18n'
import { useFloorPlanEditor } from './floorPlanEditor'
import type { Point2 } from './floorPlanCoordinates'
import { uid } from './ids'

/** A line drawn on the image (normalized points) and its real length in metres; null until it is typed */
export interface ScaleMeasurement {
  id: string
  a: Point2
  b: Point2
  distance: number | null
}

/** Where the scale comes from. 'none': still the placeholder width, so nothing may be detected with it. */
export type ScaleSource = 'none' | 'estimated' | 'typed' | 'measured'

/** Allowed width of a reference image in metres, and the placeholder of a new one */
export const MIN_REFERENCE_WIDTH = 0.5
export const MAX_REFERENCE_WIDTH = 100
const DEFAULT_REFERENCE_WIDTH = 10

export interface ReferencePlan {
  /** New for every uploaded image, even one with the same file name */
  id: string
  image: HTMLCanvasElement
  name: string
  aspect: number

  /** Physical image width in meters */
  width: number
  scaleSource: ScaleSource
  measurements: ScaleMeasurement[]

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

  load: (key: string, file: File) => Promise<void>
  update: (key: string, patch: ReferenceSettings) => void
  remove: (key: string) => void
}

const MAX_FILE_SIZE = 10 * 1024 * 1024
export const MAX_TEXTURE_SIZE = 2048
/**
 * Decoding happens at full size before the image is scaled down, so a small, highly compressed file of huge pixel
 * dimensions can take gigabytes. 40 megapixels (about 160 MB decoded) is far beyond any useful floor plan.
 */
const MAX_PIXELS = 40_000_000
const MAX_SIDE = 16_384

/** Pixel size from a PNG or JPEG header, read without decoding the image; null when it cannot be found. */
export function imageHeaderSize(bytes: Uint8Array): { width: number; height: number } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  // PNG: signature, then the IHDR chunk with width and height as big-endian 32-bit numbers
  if (bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return { width: view.getUint32(16), height: view.getUint32(20) }
  }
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

export const referenceKey = (
  homeId: string,
  levelId: string,
) => `${homeId}:${levelId}`

export const useReferencePlan = create<ReferenceState>(
  (set) => ({
    plans: {},

    load: async (key, file) => {
      if (
        !['image/png', 'image/jpeg'].includes(file.type) ||
        file.size > MAX_FILE_SIZE
      ) {
        throw new Error(t('Unable to load reference image. Use PNG or JPEG under 10 MB.'))
      }

      const size = imageHeaderSize(new Uint8Array(await file.arrayBuffer()))
      if (!size || !size.width || !size.height) throw new Error(t('This file is not a readable PNG or JPEG image.'))
      if (size.width > MAX_SIDE || size.height > MAX_SIDE || size.width * size.height > MAX_PIXELS) {
        throw new Error(t('The image is too large ({width} × {height} pixels). Use an image under 40 megapixels.', { width: size.width, height: size.height }))
      }

      const bitmap = await createImageBitmap(file)

      try {
        if (!bitmap.width || !bitmap.height) {
          throw new Error(t('This file is not a readable PNG or JPEG image.'))
        }

        const scale = Math.min(
          1,
          MAX_TEXTURE_SIZE /
            Math.max(bitmap.width, bitmap.height),
        )

        const canvas = document.createElement('canvas')

        canvas.width = Math.max(
          1,
          Math.round(bitmap.width * scale),
        )

        canvas.height = Math.max(
          1,
          Math.round(bitmap.height * scale),
        )

        const ctx = canvas.getContext('2d')

        if (!ctx) {
          throw new Error(t('Unable to load reference image. Use PNG or JPEG under 10 MB.'))
        }

        ctx.drawImage(
          bitmap,
          0,
          0,
          canvas.width,
          canvas.height,
        )

        const plan: ReferencePlan = {
          id: uid('ref'),
          image: canvas,
          name: file.name,
          aspect: bitmap.width / bitmap.height,
          width: DEFAULT_REFERENCE_WIDTH,
          scaleSource: 'none',
          measurements: [],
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
      } finally {
        bitmap.close()
      }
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
  }),
)