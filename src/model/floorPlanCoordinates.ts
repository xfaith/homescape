import type { ReferencePlan } from './referencePlan'

export interface Point2 {
  x: number
  y: number
}

export interface WorldPoint {
  x: number
  z: number
}

export interface ViewportTransform {
  x: number
  y: number
  scale: number
}

/** A size used as a divisor: finite and positive, else 1, so a broken image or plan never yields Infinity or NaN. */
export const positive = (n: number) => (Number.isFinite(n) && n > 0 ? n : 1)

/** Physical depth of the reference image in metres. */
export const referenceDepth = (plan: Pick<ReferencePlan, 'width' | 'aspect'>) => plan.width / positive(plan.aspect)

/**
 * Maps a normalized image point to the X/Z ground plane. Corrections are kept
 * in image coordinates so viewport pan and zoom can never change generation.
 */
export function imageToWorld(plan: Pick<ReferencePlan, 'width' | 'aspect' | 'x' | 'z' | 'rotation'>, point: Point2): WorldPoint {
  const angle = plan.rotation * Math.PI / 180
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  const localX = (point.x - 0.5) * plan.width
  const localZ = (point.y - 0.5) * referenceDepth(plan)
  return {
    x: plan.x + cos * localX + sin * localZ,
    z: plan.z - sin * localX + cos * localZ,
  }
}

/** Inverse of imageToWorld, used by generated geometry previews and tests. */
export function worldToImage(plan: Pick<ReferencePlan, 'width' | 'aspect' | 'x' | 'z' | 'rotation'>, point: WorldPoint): Point2 {
  const angle = plan.rotation * Math.PI / 180
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  const dx = point.x - plan.x
  const dz = point.z - plan.z
  return {
    x: (cos * dx - sin * dz) / positive(plan.width) + 0.5,
    y: (sin * dx + cos * dz) / positive(referenceDepth(plan)) + 0.5,
  }
}

export function fitFloorPlan(viewport: { width: number; height: number }, image: { width: number; height: number }, padding = 32): ViewportTransform {
  const availableWidth = Math.max(1, viewport.width - padding * 2)
  const availableHeight = Math.max(1, viewport.height - padding * 2)
  const scale = clampScale(Math.min(availableWidth / positive(image.width), availableHeight / positive(image.height)))
  return {
    x: (viewport.width - image.width * scale) / 2,
    y: (viewport.height - image.height * scale) / 2,
    scale,
  }
}

const clampScale = (scale: number) => Math.max(0.05, Math.min(12, Number.isFinite(scale) ? scale : 1))

/** Zooms without moving the image point beneath the cursor. */
export function zoomFloorPlanAt(transform: ViewportTransform, cursor: Point2, scale: number): ViewportTransform {
  const next = clampScale(scale)
  const ratio = next / positive(transform.scale)
  return {
    x: cursor.x - (cursor.x - transform.x) * ratio,
    y: cursor.y - (cursor.y - transform.y) * ratio,
    scale: next,
  }
}

export const imageToViewport = (point: Point2, transform: ViewportTransform, image: { width: number; height: number }): Point2 => ({
  x: transform.x + point.x * image.width * transform.scale,
  y: transform.y + point.y * image.height * transform.scale,
})

export const viewportToImage = (point: Point2, transform: ViewportTransform, image: { width: number; height: number }): Point2 => ({
  x: (point.x - transform.x) / positive(image.width * transform.scale),
  y: (point.y - transform.y) / positive(image.height * transform.scale),
})
