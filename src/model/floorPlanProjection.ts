import type { Point2 } from './floorPlanCoordinates'

/**
 * A plane projection (homography), row by row: x' = (a x + b y + c) / w, y' = (d x + e y + f) / w, w = g x + h y + i.
 * Crops and turns have w = 1 everywhere; a photo taken at an angle does not. Where w is zero or negative a point lies on or
 * behind the horizon of the photo and has no image. The overall factor has no meaning, but its sign is kept.
 */
export type Projection = [a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number]

export const IDENTITY: Projection = [1, 0, 0, 0, 1, 0, 0, 0, 1]

/** Parameters in the order of canvas transforms: x' = a x + c y + e, y' = b x + d y + f */
export const affine = (a: number, b: number, c: number, d: number, e: number, f: number): Projection => [a, c, e, b, d, f, 0, 0, 1]

/** Positive in front of the horizon */
export const depthAt = (m: Projection, p: Point2) => m[6] * p.x + m[7] * p.y + m[8]

export function project(m: Projection, p: Point2): Point2 {
  const w = depthAt(m, p)
  return { x: (m[0] * p.x + m[1] * p.y + m[2]) / w, y: (m[3] * p.x + m[4] * p.y + m[5]) / w }
}

/** Keeps the numbers near 1 after several steps; never changes the sign */
function scaled(m: number[]): Projection {
  const size = Math.max(Math.abs(m[6]), Math.abs(m[7]), Math.abs(m[8]))
  return (size > 0 && Number.isFinite(size) ? m.map(value => value / size) : m) as Projection
}

/** First `inner`, then `outer` */
export function compose(outer: Projection, inner: Projection): Projection {
  const result: number[] = []
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 3; col++) result.push(outer[row * 3] * inner[col] + outer[row * 3 + 1] * inner[3 + col] + outer[row * 3 + 2] * inner[6 + col])
  }
  return scaled(result)
}

/** Null when the projection cannot be undone (it flattens the image) */
export function invert([a, b, c, d, e, f, g, h, i]: Projection): Projection | null {
  const A = e * i - f * h, B = f * g - d * i, C = d * h - e * g
  const det = a * A + b * B + c * C
  const size = Math.max(Math.abs(a), Math.abs(b), Math.abs(d), Math.abs(e)) ** 2 * Math.max(Math.abs(g), Math.abs(h), Math.abs(i))
  if (!Number.isFinite(det) || !(Math.abs(det) > size * 1e-9)) return null
  return scaled([A, c * h - b * i, b * f - c * e, B, a * i - c * g, c * d - a * f, C, b * g - a * h, a * e - b * d].map(value => value / det))
}

export const isAffine = (m: Projection) => Math.abs(m[6]) + Math.abs(m[7]) < 1e-9 * Math.abs(m[8])

export const isIdentity = (m: Projection) => m[8] !== 0 && m.every((value, index) => Math.abs(value / m[8] - IDENTITY[index]) < 1e-6)

/** Corners of the unit square: top left, top right, bottom right, bottom left */
export const UNIT_CORNERS: readonly Point2[] = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }]

/** Four corners in this order: top left, top right, bottom right, bottom left */
export type Corners = [Point2, Point2, Point2, Point2]

/** Maps the unit square to four corners (Heckbert's square to quadrilateral); null when they do not form a convex shape */
export function squareToCorners([p0, p1, p2, p3]: Corners): Projection | null {
  const dx1 = p1.x - p2.x, dx2 = p3.x - p2.x, sx = p0.x - p1.x + p2.x - p3.x
  const dy1 = p1.y - p2.y, dy2 = p3.y - p2.y, sy = p0.y - p1.y + p2.y - p3.y
  const det = dx1 * dy2 - dx2 * dy1
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null
  const g = (sx * dy2 - dx2 * sy) / det, h = (dx1 * sy - sx * dy1) / det
  const m: Projection = [p1.x - p0.x + g * p1.x, p3.x - p0.x + h * p3.x, p0.x, p1.y - p0.y + g * p1.y, p3.y - p0.y + h * p3.y, p0.y, g, h, 1]
  return UNIT_CORNERS.every(corner => depthAt(m, corner) > 1e-6) && invert(m) ? m : null
}

/** Farther away than this (in image sizes) the exact place of a point no longer matters */
const FAR = 900

/**
 * Both ends of a straight line through a projection. A part behind the horizon is cut off, since it would come back on the
 * wrong side; null when nothing is left. `whole` refuses lines that would be cut (a measured length needs both ends).
 */
export function projectLine(m: Projection, from: Point2, to: Point2, whole = false): [Point2, Point2] | null {
  const near = 0.02 * Math.max(Math.abs(m[6]), Math.abs(m[7]), Math.abs(m[8]))
  const w0 = depthAt(m, from), w1 = depthAt(m, to)
  const visible = [w0 >= near, w1 >= near]
  if (!visible[0] && !visible[1]) return null
  if (whole && !(visible[0] && visible[1])) return null
  // Depth changes evenly along the line, so this is where it reaches the nearest visible depth
  const t = visible[0] === visible[1] ? 0 : (near - w0) / (w1 - w0)
  const cut = { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t }
  const place = (p: Point2) => {
    const q = project(m, p)
    return { x: Math.max(-FAR, Math.min(FAR, q.x)), y: Math.max(-FAR, Math.min(FAR, q.y)) }
  }
  return [place(visible[0] ? from : cut), place(visible[1] ? to : cut)]
}

/** Focal length of a usual phone camera, in long sides of the photo: used when the corners do not tell it */
const USUAL_FOCAL = 0.8
const MIN_FOCAL = 0.4
const MAX_FOCAL = 3
/** Opposite sides closer to parallel than this do not tell the focal length */
const MIN_PERSPECTIVE = 0.03

/**
 * Width to height ratio of a flat rectangle seen in a photo (Zhang and He, "Whiteboard scanning and image enhancement").
 * Corners are relative to the center of the photo, in long sides of it. Average side lengths would be wrong by a third for
 * a photo taken from a low angle, because the far part looks shorter. Still an estimate: lens, crop and flatness matter.
 */
export function rectangleAspect([tl, tr, br, bl]: Corners): number {
  const cross = (p: Point2, q: Point2) => [p.y - q.y, q.x - p.x, p.x * q.y - p.y * q.x]
  const dot = (v: number[], p: Point2) => v[0] * p.x + v[1] * p.y + v[2]
  const sides = (Math.hypot(tr.x - tl.x, tr.y - tl.y) + Math.hypot(br.x - bl.x, br.y - bl.y)) / (Math.hypot(bl.x - tl.x, bl.y - tl.y) + Math.hypot(br.x - tr.x, br.y - tr.y))
  const diagonal = cross(tl, br)
  const k2 = dot(diagonal, bl) / dot(cross(tr, br), bl)
  const k3 = dot(diagonal, tr) / dot(cross(bl, br), tr)
  const n2 = [k2 * tr.x - tl.x, k2 * tr.y - tl.y, k2 - 1]
  const n3 = [k3 * bl.x - tl.x, k3 * bl.y - tl.y, k3 - 1]
  let focal = USUAL_FOCAL
  if (Math.abs(n2[2]) > MIN_PERSPECTIVE && Math.abs(n3[2]) > MIN_PERSPECTIVE) {
    const found = Math.sqrt(-(n2[0] * n3[0] + n2[1] * n3[1]) / (n2[2] * n3[2]))
    if (found >= MIN_FOCAL && found <= MAX_FOCAL) focal = found
  }
  const length = (n: number[]) => Math.hypot(n[0] / focal, n[1] / focal, n[2])
  const aspect = length(n2) / length(n3)
  // A result this far from what the sides show comes from badly placed corners
  return Number.isFinite(aspect) && aspect > sides / 4 && aspect < sides * 4 ? aspect : sides
}
