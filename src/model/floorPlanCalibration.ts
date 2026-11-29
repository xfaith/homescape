import { positive, type Point2 } from './floorPlanCoordinates'
import { rescaleSession, useFloorPlanEditor } from './floorPlanEditor'
import { MAX_REFERENCE_WIDTH, MAX_TEXTURE_SIZE, MIN_REFERENCE_WIDTH, useReferencePlan, type ReferencePlan, type ScaleMeasurement } from './referencePlan'

/*
 * Scale of a reference image from one to five measured lines. The scale is one number, so one line is enough; more lines
 * show a misclick, a typing mistake or a stretched image that a single line cannot reveal.
 */

export const MAX_MEASUREMENTS = 5
/** Lines shorter than this many image pixels say more about the click than about the plan */
export const MIN_LINE_PX = 5
/** Largest error of any line: up to GOOD it is within clicking accuracy, above BAD something is wrong */
export const GOOD_ERROR = 0.02
export const BAD_ERROR = 0.05
/** Horizontal and vertical scales further apart than this suggest a stretched image... */
const STRETCH_MIN = 0.03
/** ...but a larger difference than this is far more likely a wrong length */
const STRETCH_MAX = 0.25
/** A line counts as horizontal or vertical within 15 degrees */
const AXIS_SLOPE = Math.tan((15 * Math.PI) / 180)
/** While drawing, lines this close to straight (4 degrees, under 0.3% of the length) become straight */
const SOFT_SLOPE = Math.tan((4 * Math.PI) / 180)

type Frame = Pick<ReferencePlan, 'aspect'>

/** Vector between two image points in image widths, the same proportions as the image-to-world transform */
const vector = (plan: Frame, a: Point2, b: Point2) => ({ x: b.x - a.x, y: (b.y - a.y) / positive(plan.aspect) })
const span = (plan: Frame, line: Pick<ScaleMeasurement, 'a' | 'b'>) => {
  const v = vector(plan, line.a, line.b)
  return Math.hypot(v.x, v.y)
}

export const linePixels = (plan: Pick<ReferencePlan, 'aspect' | 'image'>, line: Pick<ScaleMeasurement, 'a' | 'b'>) => span(plan, line) * plan.image.width

export function lineAxis(plan: Frame, line: Pick<ScaleMeasurement, 'a' | 'b'>): 'horizontal' | 'vertical' | null {
  const v = vector(plan, line.a, line.b)
  const x = Math.abs(v.x), y = Math.abs(v.y)
  if (y <= x * AXIS_SLOPE) return 'horizontal'
  return x <= y * AXIS_SLOPE ? 'vertical' : null
}

/** Straightens the end of a line that is nearly horizontal or vertical (always with `force`, the Shift key) */
export function straighten(plan: Frame, from: Point2, to: Point2, force: boolean): Point2 {
  const v = vector(plan, from, to)
  const x = Math.abs(v.x), y = Math.abs(v.y)
  if (x >= y) return force || y <= x * SOFT_SLOPE ? { x: to.x, y: from.y } : to
  return force || x <= y * SOFT_SLOPE ? { x: from.x, y: to.y } : to
}

type Measured = ScaleMeasurement & { distance: number }

/** Best fit through the origin (least squares): longer lines weigh more, since a click is off by the same few pixels on any line */
function fit(plan: Frame, lines: Measured[]): number {
  let du = 0, uu = 0
  for (const line of lines) {
    const u = span(plan, line)
    du += line.distance * u
    uu += u * u
  }
  return du / uu
}

const worst = (plan: Frame, lines: Measured[], width: number) => Math.max(0, ...lines.map((line) => Math.abs((width * span(plan, line)) / line.distance - 1)))

export type CalibrationProblem =
  | { code: 'no-lines' }
  | { code: 'no-distance' | 'too-short'; line: number }
  | { code: 'out-of-range'; width: number }

export interface CalibrationFit {
  /** Width of the whole image in metres */
  width: number
  /** Per line: how far its length at this scale is from the typed length (0.014 = 1.4% too long) */
  errors: number[]
  maxError: number
  /** One line cannot be checked against anything */
  quality: 'single' | 'good' | 'check' | 'bad'
  /** Index of the one line that disagrees while all others agree (three lines or more) */
  suspect: number | null
  /** The image is stretched: scale along each axis and the proportions the image should have */
  stretch: { difference: number; width: number; aspect: number } | null
}

export type CalibrationResult = { ok: true; fit: CalibrationFit } | { ok: false; problem: CalibrationProblem }

const inRange = (width: number) => Number.isFinite(width) && width >= MIN_REFERENCE_WIDTH && width <= MAX_REFERENCE_WIDTH
const toMillimetre = (m: number) => Math.round(m * 1000) / 1000

export function calibrate(plan: Pick<ReferencePlan, 'aspect' | 'image'>, lines: readonly ScaleMeasurement[]): CalibrationResult {
  if (!lines.length) return { ok: false, problem: { code: 'no-lines' } }
  const measured: Measured[] = []
  for (const [line, entry] of lines.entries()) {
    if (!(linePixels(plan, entry) >= MIN_LINE_PX)) return { ok: false, problem: { code: 'too-short', line } }
    const { distance } = entry
    if (distance === null || !Number.isFinite(distance) || distance <= 0) return { ok: false, problem: { code: 'no-distance', line } }
    measured.push({ ...entry, distance })
  }
  const width = toMillimetre(fit(plan, measured))
  if (!inRange(width)) return { ok: false, problem: { code: 'out-of-range', width } }

  const errors = measured.map((line) => (width * span(plan, line)) / line.distance - 1)
  const maxError = Math.max(...errors.map(Math.abs))
  const quality = measured.length === 1 ? 'single' : maxError <= GOOD_ERROR ? 'good' : maxError <= BAD_ERROR ? 'check' : 'bad'
  const stretch = findStretch(plan, measured)
  return { ok: true, fit: { width, errors, maxError, quality, suspect: stretch || maxError <= GOOD_ERROR ? null : findSuspect(plan, measured), stretch } }
}

function findStretch(plan: Frame, lines: Measured[]): CalibrationFit['stretch'] {
  const along = (axis: 'horizontal' | 'vertical') => lines.filter((line) => lineAxis(plan, line) === axis)
  const horizontal = along('horizontal'), vertical = along('vertical')
  if (!horizontal.length || !vertical.length) return null
  const h = fit(plan, horizontal), v = fit(plan, vertical)
  // Lines of one direction that disagree with each other point to a mistake, not to a stretched image
  if (worst(plan, horizontal, h) > GOOD_ERROR || worst(plan, vertical, v) > GOOD_ERROR) return null
  const difference = Math.abs(v / h - 1)
  const width = toMillimetre(h)
  if (difference < STRETCH_MIN || difference > STRETCH_MAX || !inRange(width)) return null
  return { difference, width, aspect: (positive(plan.aspect) * h) / v }
}

function findSuspect(plan: Frame, lines: Measured[]): number | null {
  if (lines.length < 3) return null
  const found = lines.flatMap((_, index) => {
    const rest = lines.filter((__, i) => i !== index)
    return worst(plan, rest, fit(plan, rest)) <= GOOD_ERROR ? [index] : []
  })
  return found.length === 1 ? found[0] : null
}

/** The image redrawn with other proportions. Normalized coordinates stay valid, so lines and corrections still fit. */
export function reshapeImage(image: HTMLCanvasElement, aspect: number): HTMLCanvasElement | null {
  const ratio = positive(aspect)
  const scale = Math.min(1, (MAX_TEXTURE_SIZE * ratio) / image.width)
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(image.width * scale))
  canvas.height = Math.max(1, Math.round(canvas.width / ratio))
  const context = canvas.getContext('2d')
  if (!context) return null
  context.drawImage(image, 0, 0, canvas.width, canvas.height)
  return canvas
}

/**
 * The only way to change a reference's scale: brings the metric sizes of its correction session along in the same step,
 * so detected rooms, undo steps and painted strokes keep their place and thickness on the image.
 */
export function applyReferenceScale(key: string, patch: Pick<ReferencePlan, 'width' | 'scaleSource'> & Partial<Pick<ReferencePlan, 'aspect' | 'image' | 'measurements'>>) {
  const plan = useReferencePlan.getState().plans[key]
  if (!plan || !inRange(patch.width)) return
  const editor = useFloorPlanEditor.getState()
  const session = editor.sessions[key]
  if (session) editor.save(key, rescaleSession(session, plan, { width: patch.width, aspect: patch.aspect ?? plan.aspect }))
  useReferencePlan.getState().update(key, patch)
}
