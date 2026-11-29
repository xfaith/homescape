import { applyAffine, composeAffine, IDENTITY, invertAffine, isIdentity, type Affine } from './floorPlanAffine'
import { imageToWorld, positive } from './floorPlanCoordinates'
import { useFloorPlanEditor } from './floorPlanEditor'
import { remapRooms } from './floorPlanRegions'
import { MAX_REFERENCE_WIDTH, MAX_TEXTURE_SIZE, MIN_REFERENCE_WIDTH, useReferencePlan, type ImageAdjustment, type ReferencePlan, type ScaleMeasurement } from './referencePlan'

/*
 * Cropping, turning and straightening a reference image. The uploaded image (`source`) is never changed: the working
 * image is always drawn from it through one map (`toSource`), so repeated changes lose no quality and can be reset.
 */

export const MAX_STRAIGHTEN = 45
/** Smallest crop, as a share of each side */
export const MIN_CROP = 0.1

export const NO_ADJUSTMENT: ImageAdjustment = { turns: 0, angle: 0, crop: { x: 0, y: 0, w: 1, h: 1 } }
export const isAdjusted = (a: ImageAdjustment) => a.turns % 4 !== 0 || a.angle !== 0 || a.crop.x !== 0 || a.crop.y !== 0 || a.crop.w !== 1 || a.crop.h !== 1

/** Bounding box of the turned image, in image widths */
export function turnedFrame(aspect: number, { turns, angle }: Pick<ImageAdjustment, 'turns' | 'angle'>) {
  const theta = ((turns * 90 + angle) * Math.PI) / 180
  const cos = Math.cos(theta), sin = Math.sin(theta)
  const h = 1 / positive(aspect)
  return { cos, sin, w: Math.abs(cos) + h * Math.abs(sin), h: Math.abs(sin) + h * Math.abs(cos) }
}

/** Crop rectangle (normalized to the turned image) after another quarter turn clockwise */
export const turnCrop = ({ x, y, w, h }: ImageAdjustment['crop']) => ({ x: 1 - y - h, y: x, w: h, h: w })

/** Maps normalized coordinates of the adjusted image to those of the image before the adjustment */
export function adjustmentMatrix(aspect: number, adjustment: ImageAdjustment): Affine {
  const { cos, sin, w, h } = turnedFrame(aspect, adjustment)
  const { crop } = adjustment
  const height = 1 / positive(aspect)
  const ux = crop.w * w, uy = crop.h * h
  const ox = (crop.x - 0.5) * w, oy = (crop.y - 0.5) * h
  return [cos * ux, (-sin * ux) / height, sin * uy, (cos * uy) / height, cos * ox + sin * oy + 0.5, (-sin * ox + cos * oy) / height + 0.5]
}

/** Draws the source through a map from new normalized coordinates to source coordinates; uncovered corners are white */
export function renderImage(source: HTMLCanvasElement, toSource: Affine, width: number, height: number): HTMLCanvasElement | null {
  const fromSource = invertAffine(toSource)
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.min(MAX_TEXTURE_SIZE, Math.round(width)))
  canvas.height = Math.max(1, Math.min(MAX_TEXTURE_SIZE, Math.round(height)))
  const context = canvas.getContext('2d')
  if (!context || !fromSource) return null
  context.fillStyle = '#ffffff'
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.imageSmoothingQuality = 'high'
  context.setTransform(...composeAffine([canvas.width, 0, 0, canvas.height, 0, 0], composeAffine(fromSource, [1 / source.width, 0, 0, 1 / source.height, 0, 0])))
  context.drawImage(source, 0, 0)
  return canvas
}

/** Smallest part of the uploaded image that can be left after several crops, as a share of each side */
const MIN_VIEW = 0.02

const moveLines = (lines: ScaleMeasurement[], map: Affine) => lines.map(line => ({ ...line, a: applyAffine(map, line.a), b: applyAffine(map, line.b) }))

/**
 * Replaces the image with another view of its source. `toOld` maps new to current normalized coordinates. Lines, painted
 * edits and rooms move along (points outside the new image are kept, so resetting the crop brings them back); sizes in
 * metres do not change. Undo steps hold masks of the old image and are dropped, and rooms must be detected again.
 */
function changeView(key: string, toOld: Affine, reset = false): boolean {
  const plan = useReferencePlan.getState().plans[key]
  const toNew = invertAffine(toOld)
  if (!plan || !toNew) return false
  const [a, b, c, d] = toOld
  const right = { x: a * plan.width, y: (b * plan.width) / positive(plan.aspect) }
  const down = { x: c * plan.width, y: (d * plan.width) / positive(plan.aspect) }
  const width = Math.hypot(right.x, right.y), depth = Math.hypot(down.x, down.y)
  const placed = plan.scaleSource !== 'none'
  if (!(width > 0 && depth > 0) || (placed && (width < MIN_REFERENCE_WIDTH || width > MAX_REFERENCE_WIDTH))) return false
  const aspect = width / depth
  const pixels = plan.image.width / plan.width
  const shrink = Math.min(1, MAX_TEXTURE_SIZE / Math.max(width * pixels, depth * pixels))
  const toSource = reset ? IDENTITY : composeAffine(plan.toSource, toOld)
  if (Math.min(Math.hypot(toSource[0], toSource[1]), Math.hypot(toSource[2], toSource[3])) < MIN_VIEW) return false
  // The upload itself when nothing is left to change: no rounded size, no second drawing
  const original = reset && Math.abs((aspect * plan.source.height) / plan.source.width - 1) < 0.005
  const image = original ? plan.source : renderImage(plan.source, toSource, width * pixels * shrink, depth * pixels * shrink)
  if (!image) return false
  // Undoing a straightened image that was corrected for stretching leaves it slightly skewed: no longer an exact scale
  const skewed = Math.abs(right.x * down.x + right.y * down.y) > width * depth * 0.005
  const center = imageToWorld(plan, applyAffine(toOld, { x: 0.5, y: 0.5 }))
  const scale = { width: placed ? width : plan.width, aspect }

  const editor = useFloorPlanEditor.getState()
  const session = editor.sessions[key]
  if (session) {
    editor.save(key, {
      rooms: session.rooms && remapRooms(session.rooms, toOld, scale),
      excluded: remapRooms(session.excluded, toOld, scale),
      edits: session.edits.map(edit => ({ ...edit, from: applyAffine(toNew, edit.from), to: applyAffine(toNew, edit.to) })),
      skipped: [],
      wallMask: '',
      history: [],
    })
  }
  useReferencePlan.getState().update(key, {
    image, toSource, ...scale, x: center.x, z: center.z,
    revision: plan.revision + 1,
    measurements: moveLines(plan.measurements, toNew),
    scaleDraft: plan.scaleDraft && moveLines(plan.scaleDraft, toNew),
    imageDraft: null,
    ...(skewed && placed ? { scaleSource: 'estimated' as const } : {}),
  })
  return true
}

export function applyImageAdjustment(key: string, adjustment: ImageAdjustment): boolean {
  const plan = useReferencePlan.getState().plans[key]
  if (!plan) return false
  if (!isAdjusted(adjustment)) {
    useReferencePlan.getState().update(key, { imageDraft: null })
    return true
  }
  return changeView(key, adjustmentMatrix(plan.aspect, adjustment))
}

export const canResetImage = (plan: Pick<ReferencePlan, 'toSource'>) => !isIdentity(plan.toSource)

/** Back to the whole uploaded image; a stretch correction stays, since the scale depends on it */
export function resetImage(key: string): boolean {
  const plan = useReferencePlan.getState().plans[key]
  const toCurrent = plan && invertAffine(plan.toSource)
  return Boolean(toCurrent && changeView(key, toCurrent, true))
}
