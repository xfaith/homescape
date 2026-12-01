import { imageToWorld, positive, type Point2 } from './floorPlanCoordinates'
import { useFloorPlanEditor } from './floorPlanEditor'
import { imageBackground } from './floorPlanPolarity'
import { affine, compose, depthAt, IDENTITY, invert, isAffine, isIdentity, project, projectLine, rectangleAspect, squareToCorners, UNIT_CORNERS, type Corners, type Projection } from './floorPlanProjection'
import { remapRooms } from './floorPlanRegions'
import { MAX_REFERENCE_WIDTH, MAX_TEXTURE_SIZE, MIN_REFERENCE_WIDTH, useReferencePlan, workingImage, type ImageAdjustment, type ReferencePlan, type ScaleMeasurement } from './referencePlan'

/*
 * Cropping, turning and straightening a reference image, also a photo taken at an angle. The uploaded image (`source`) is never changed: the working
 * image is always drawn from it through one map (`toSource`), so repeated changes lose no quality and can be reset.
 */

export const MAX_STRAIGHTEN = 45
/** Smallest crop, as a share of each side */
export const MIN_CROP = 0.1

export const NO_ADJUSTMENT: ImageAdjustment = { mirror: false, turns: 0, angle: 0, crop: { x: 0, y: 0, w: 1, h: 1 } }
export const isAdjusted = (a: ImageAdjustment) => a.mirror || a.turns % 4 !== 0 || a.angle !== 0 || a.crop.x !== 0 || a.crop.y !== 0 || a.crop.w !== 1 || a.crop.h !== 1

/** Bounding box of the turned image, in image widths */
export function turnedFrame(aspect: number, { turns, angle }: Pick<ImageAdjustment, 'turns' | 'angle'>) {
  const theta = ((turns * 90 + angle) * Math.PI) / 180
  const cos = Math.cos(theta), sin = Math.sin(theta)
  const h = 1 / positive(aspect)
  return { cos, sin, w: Math.abs(cos) + h * Math.abs(sin), h: Math.abs(sin) + h * Math.abs(cos) }
}

/** Crop rectangle (normalized to the turned image) after another quarter turn clockwise */
export const turnCrop = ({ x, y, w, h }: ImageAdjustment['crop']) => ({ x: 1 - y - h, y: x, w: h, h: w })

/**
 * The adjustment with what is on screen mirrored left to right. The mirror comes before the turns, so they go the other
 * way; the crop stays on the same part of the plan.
 */
export const mirrored = ({ mirror, turns, angle, crop }: ImageAdjustment): ImageAdjustment =>
  ({ mirror: !mirror, turns: (4 - turns) % 4, angle: -angle || 0, crop: { ...crop, x: 1 - crop.x - crop.w } })

/** Maps normalized coordinates of the adjusted image to those of the image before the adjustment */
export function adjustmentMatrix(aspect: number, adjustment: ImageAdjustment): Projection {
  const { cos, sin, w, h } = turnedFrame(aspect, adjustment)
  const { crop } = adjustment
  const height = 1 / positive(aspect)
  const ux = crop.w * w, uy = crop.h * h
  const ox = (crop.x - 0.5) * w, oy = (crop.y - 0.5) * h
  const turned = affine(cos * ux, (-sin * ux) / height, sin * uy, (cos * uy) / height, cos * ox + sin * oy + 0.5, (-sin * ox + cos * oy) / height + 0.5)
  return adjustment.mirror ? compose(affine(-1, 0, 0, 1, 1, 0), turned) : turned
}

/**
 * Draws the source through a map from new normalized coordinates to source coordinates. What the source does not cover
 * gets the background color: white corners around a white on blue plan would look like thick walls.
 */
export function renderImage(source: HTMLCanvasElement, toSource: Projection, width: number, height: number): HTMLCanvasElement | null {
  const fromSource = invert(toSource)
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.min(MAX_TEXTURE_SIZE, Math.round(width)))
  canvas.height = Math.max(1, Math.min(MAX_TEXTURE_SIZE, Math.round(height)))
  const context = canvas.getContext('2d')
  if (!context || !fromSource) return null
  const background = imageBackground(source)
  const fill: [number, number, number] = background.dark ? background.color : [255, 255, 255]
  context.fillStyle = `rgb(${fill.join(',')})`
  context.fillRect(0, 0, canvas.width, canvas.height)
  if (!isAffine(toSource)) return drawProjection(source, toSource, canvas, context, fill)
  context.imageSmoothingQuality = 'high'
  const [a, c, e, b, d, f, , , w] = compose(affine(canvas.width, 0, 0, canvas.height, 0, 0), compose(fromSource, affine(1 / source.width, 0, 0, 1 / source.height, 0, 0)))
  context.setTransform(a / w, b / w, c / w, d / w, e / w, f / w)
  context.drawImage(source, 0, 0)
  context.setTransform(1, 0, 0, 1, 0, 0)
  return canvas
}

/** A canvas cannot draw perspective: every pixel is looked up in the source, blended from its four neighbors */
function drawProjection(source: HTMLCanvasElement, toSource: Projection, canvas: HTMLCanvasElement, context: CanvasRenderingContext2D, fill: [number, number, number]) {
  // On the background first, like everywhere else: a transparent PNG has no color of its own
  const flat = document.createElement('canvas')
  flat.width = source.width
  flat.height = source.height
  const flatContext = flat.getContext('2d')
  if (!flatContext) return null
  flatContext.fillStyle = `rgb(${fill.join(',')})`
  flatContext.fillRect(0, 0, flat.width, flat.height)
  flatContext.drawImage(source, 0, 0)
  const from = flatContext.getImageData(0, 0, flat.width, flat.height).data
  const { width, height } = canvas
  const image = context.createImageData(width, height)
  const to = image.data
  const sw = flat.width, sh = flat.height
  const [a, b, c, d, e, f, g, h, i] = toSource
  for (let y = 0, at = 0; y < height; y++) {
    const v = (y + 0.5) / height
    for (let x = 0; x < width; x++, at += 4) {
      const u = (x + 0.5) / width
      const w = g * u + h * v + i
      const sx = ((a * u + b * v + c) / w) * sw - 0.5
      const sy = ((d * u + e * v + f) / w) * sh - 0.5
      to[at + 3] = 255
      if (!(w > 0 && sx > -1 && sy > -1 && sx < sw && sy < sh)) {
        to[at] = fill[0]
        to[at + 1] = fill[1]
        to[at + 2] = fill[2]
        continue
      }
      const x0 = Math.floor(sx), y0 = Math.floor(sy)
      const fx = sx - x0, fy = sy - y0
      const left = Math.max(0, x0), right = Math.min(sw - 1, x0 + 1)
      const top = Math.max(0, y0) * sw, bottom = Math.min(sh - 1, y0 + 1) * sw
      const p00 = (top + left) * 4, p10 = (top + right) * 4, p01 = (bottom + left) * 4, p11 = (bottom + right) * 4
      for (let channel = 0; channel < 3; channel++) {
        to[at + channel] = (from[p00 + channel] * (1 - fx) + from[p10 + channel] * fx) * (1 - fy) + (from[p01 + channel] * (1 - fx) + from[p11 + channel] * fx) * fy
      }
    }
  }
  context.putImageData(image, 0, 0)
  return canvas
}

/** Smallest part of the uploaded image that can be left after several changes, as a share of each side */
const MIN_VIEW = 0.02
/** Largest difference in depth between two corners of a view: beyond it the far side is only a blur */
const MAX_DEPTH_RATIO = 8

/** Lengths of the sides of a view in its source (top, right, bottom, left); null when it is too small or reaches the horizon */
function viewSides(toSource: Projection, source: { width: number; height: number }): number[] | null {
  const depths = UNIT_CORNERS.map(corner => depthAt(toSource, corner))
  if (!(Math.min(...depths) > 0) || Math.max(...depths) > Math.min(...depths) * MAX_DEPTH_RATIO) return null
  const corners = UNIT_CORNERS.map(corner => project(toSource, corner))
  const size = (from: Point2, to: Point2, width: number, height: number) => Math.hypot((to.x - from.x) * width, (to.y - from.y) * height)
  const sides = (width: number, height: number) => corners.map((corner, index) => size(corner, corners[(index + 1) % 4], width, height))
  return Math.min(...sides(1, 1)) >= MIN_VIEW ? sides(source.width, source.height) : null
}

/** Measured lines through a map; a line that would be cut at the horizon has lost its length and goes */
const moveLines = (lines: ScaleMeasurement[], map: Projection) => lines.flatMap(line => {
  const ends = projectLine(map, line.a, line.b, true)
  return ends ? [{ ...line, a: ends[0], b: ends[1] }] : []
})

/**
 * Replaces the image with another view of its source. `toOld` maps new to current normalized coordinates. Lines, painted
 * edits and rooms move along (points outside the new image are kept, so resetting the crop brings them back). Undo steps
 * hold masks of the old image and are dropped, and rooms must be detected again.
 *
 * After a crop or turn sizes in metres stay the same. Straightening a photo (`aspect` gives its new proportions), or
 * undoing that, changes them differently in every place: the scale has to be confirmed again.
 */
function changeView(key: string, toOld: Projection, { reset = false, aspect: straightened }: { reset?: boolean; aspect?: number } = {}): boolean {
  const plan = useReferencePlan.getState().plans[key]
  const toNew = invert(toOld)
  if (!plan || !toNew) return false
  const { source } = plan
  const toSource = reset ? IDENTITY : compose(plan.toSource, toOld)
  const sides = viewSides(toSource, source)
  if (!sides) return false
  const placed = plan.scaleSource !== 'none'
  const rescale = straightened !== undefined || !isAffine(toOld)
  let width = plan.width, aspect = straightened ?? source.width / source.height
  let skewed = false
  if (!rescale) {
    const unit = toOld[8]
    const right = { x: (toOld[0] / unit) * plan.width, y: ((toOld[3] / unit) * plan.width) / positive(plan.aspect) }
    const down = { x: (toOld[1] / unit) * plan.width, y: ((toOld[4] / unit) * plan.width) / positive(plan.aspect) }
    const across = Math.hypot(right.x, right.y), depth = Math.hypot(down.x, down.y)
    if (placed && (across < MIN_REFERENCE_WIDTH || across > MAX_REFERENCE_WIDTH)) return false
    aspect = across / depth
    if (placed) width = across
    // Undoing a straightened image that was corrected for stretching leaves it slightly skewed: no longer an exact scale
    skewed = Math.abs(right.x * down.x + right.y * down.y) > across * depth * 0.005
  }
  if (!(aspect > 0 && Number.isFinite(aspect))) return false
  // Enough pixels for the side that shows the most detail of the upload, however small the image was before
  const pixelWidth = rescale && reset ? source.width : Math.max(sides[0], sides[2], Math.max(sides[1], sides[3]) * aspect)
  const shrink = Math.min(1, MAX_TEXTURE_SIZE / Math.max(pixelWidth, pixelWidth / aspect))
  // The upload itself when nothing is left to change: no rounded size, no second drawing
  const original = reset && Math.abs((aspect * source.height) / source.width - 1) < 0.005
  const image = original ? workingImage(source) : renderImage(source, toSource, pixelWidth * shrink, (pixelWidth / aspect) * shrink)
  if (!image) return false
  const middle = { x: 0.5, y: 0.5 }
  const center = !rescale ? imageToWorld(plan, project(toOld, middle)) : { x: plan.x, z: plan.z }
  const scale = { width, aspect }

  const editor = useFloorPlanEditor.getState()
  const session = editor.sessions[key]
  if (session) {
    editor.save(key, {
      rooms: session.rooms && remapRooms(session.rooms, toOld, scale),
      excluded: remapRooms(session.excluded, toOld, scale),
      edits: session.edits.flatMap(edit => {
        const ends = projectLine(toNew, edit.from, edit.to)
        return ends ? [{ ...edit, from: ends[0], to: ends[1] }] : []
      }),
      skipped: [],
      wallMask: '',
      history: [],
    })
  }
  useReferencePlan.getState().update(key, {
    image, toSource, ...scale, x: center.x, z: center.z,
    revision: plan.revision + 1,
    // The same lines give the new scale: the Scale step opens with them
    measurements: moveLines(plan.measurements, toNew),
    scaleDraft: plan.scaleDraft && moveLines(plan.scaleDraft, toNew),
    imageDraft: null,
    cornerDraft: null,
    ...(rescale ? { scaleSource: 'none' as const } : skewed && placed ? { scaleSource: 'estimated' as const } : {}),
  })
  return true
}

/** Where the corners start: well inside, so every handle can be seen and grabbed */
export const START_CORNERS: Corners = [{ x: 0.12, y: 0.12 }, { x: 0.88, y: 0.12 }, { x: 0.88, y: 0.88 }, { x: 0.12, y: 0.88 }]
/** Smallest area inside the corners, as a share of the image */
const MIN_CORNER_AREA = 0.02

/** Four corners in the right order around a shape that bulges outward and is not too thin */
export function validCorners(corners: Corners): boolean {
  let area = 0
  for (let index = 0; index < 4; index++) {
    const a = corners[index], b = corners[(index + 1) % 4], c = corners[(index + 2) % 4]
    // Clockwise on screen at every corner, so no side crosses another
    if (!((b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x) > 0.001)) return false
    area += a.x * b.y - b.x * a.y
  }
  return area / 2 >= MIN_CORNER_AREA && squareToCorners(corners) !== null
}

/** Kept around the corners, so dimensions written outside the walls stay usable for the scale */
const MARGINS = [0.15, 0.08, 0.03, 0]

/** Turns the shape between four corners into an upright rectangle. False when the corners do not work for that. */
export function straightenPhoto(key: string, corners: Corners): boolean {
  const plan = useReferencePlan.getState().plans[key]
  const square = plan && validCorners(corners) ? squareToCorners(corners) : null
  if (!plan || !square) return false
  // The camera looked at the middle of the uploaded photo, not of a crop
  const { width, height } = plan.source
  const long = Math.max(width, height)
  const inPhoto = corners.map(corner => {
    const p = project(plan.toSource, corner)
    return { x: ((p.x - 0.5) * width) / long, y: ((p.y - 0.5) * height) / long }
  }) as Corners
  const aspect = rectangleAspect(inPhoto)
  for (const margin of MARGINS) {
    const grow = 1 + 2 * margin
    const toOld = compose(square, affine(grow, 0, 0, grow, -margin, -margin))
    if (changeView(key, toOld, { aspect })) return true
  }
  return false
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

/** Back to the whole uploaded image. A stretch correction stays, since the scale depends on it; a straightened photo does not. */
export function resetImage(key: string): boolean {
  const plan = useReferencePlan.getState().plans[key]
  const toCurrent = plan && invert(plan.toSource)
  return Boolean(toCurrent && changeView(key, toCurrent, { reset: true }))
}
