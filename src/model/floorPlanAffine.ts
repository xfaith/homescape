import type { Point2 } from './floorPlanCoordinates'

/** Affine map as in canvas transforms: x' = a x + c y + e, y' = b x + d y + f */
export type Affine = [a: number, b: number, c: number, d: number, e: number, f: number]

export const IDENTITY: Affine = [1, 0, 0, 1, 0, 0]

export const applyAffine = ([a, b, c, d, e, f]: Affine, p: Point2): Point2 => ({ x: a * p.x + c * p.y + e, y: b * p.x + d * p.y + f })

/** First `inner`, then `outer` */
export const composeAffine = (outer: Affine, inner: Affine): Affine => {
  const [a, b, c, d, e, f] = outer
  const [g, h, i, j, k, l] = inner
  return [a * g + c * h, b * g + d * h, a * i + c * j, b * i + d * j, a * k + c * l + e, b * k + d * l + f]
}

/** Null when the map cannot be undone (it flattens the image) */
export function invertAffine([a, b, c, d, e, f]: Affine): Affine | null {
  const det = a * d - b * c
  if (!Number.isFinite(det) || Math.abs(det) < 1e-9) return null
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det]
}

export const isIdentity = (m: Affine) => m.every((value, i) => Math.abs(value - IDENTITY[i]) < 1e-6)
