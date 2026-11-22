import { create } from 'zustand'

export interface ReferencePlan {
  image: HTMLCanvasElement
  name: string
  aspect: number

  /** Physical image width in meters */
  width: number

  /** Center position in world coordinates */
  x: number
  z: number

  /** Rotation in degrees */
  rotation: number

  opacity: number
  visible: boolean
}
export interface CalibrationPoint {
  x: number
  y: number
}

export function calibratedReferenceWidth(
  plan: ReferencePlan,
  a: CalibrationPoint,
  b: CalibrationPoint,
  distance: number,
): number | null {
  if (!Number.isFinite(distance) || distance <= 0) return null

  const dx = (b.x - a.x) * plan.image.width
  const dy = (b.y - a.y) * plan.image.height

  const pixels = Math.hypot(dx, dy)

  if (pixels < 5) return null

  const width = distance * plan.image.width / pixels

  if (!Number.isFinite(width) || width < 0.5 || width > 100) {
    return null
  }

  return Math.round(width * 100) / 100
}

type ReferenceSettings = Partial<
  Omit<ReferencePlan, 'image' | 'name' | 'aspect'>
>

interface ReferenceState {
  plans: Record<string, ReferencePlan>

  load: (key: string, file: File) => Promise<void>
  update: (key: string, patch: ReferenceSettings) => void
  remove: (key: string) => void
}

const MAX_FILE_SIZE = 10 * 1024 * 1024
const MAX_TEXTURE_SIZE = 2048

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
        throw new Error('Invalid reference image')
      }

      const bitmap = await createImageBitmap(file)

      try {
        if (!bitmap.width || !bitmap.height) {
          throw new Error('Invalid image dimensions')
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
          throw new Error('Unable to load image')
        }

        ctx.drawImage(
          bitmap,
          0,
          0,
          canvas.width,
          canvas.height,
        )

        const plan: ReferencePlan = {
          image: canvas,
          name: file.name,
          aspect: bitmap.width / bitmap.height,
          width: 10,
          x: 0,
          z: 0,
          rotation: 0,
          opacity: 0.65,
          visible: true,
        }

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