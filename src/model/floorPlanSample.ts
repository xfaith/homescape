import { t } from '@/i18n'
import { formatLength, type Units } from './units'

/*
 * A floor plan to try the import with, drawn here like everything else in Homescape. One length is labeled, so the scale
 * step can be tried too. Positions are in metres from the top left corner of the house.
 */

const PX = 110
const MARGIN = 1.5
const OUTER = 0.3
const INNER = 0.14
/** Size of the house between the outer faces of its walls */
export const SAMPLE_SIZE = { w: 11, d: 8 }

type Box = [x: number, y: number, w: number, h: number]
/** Doors: center and width of the gap, whether the wall is horizontal, and the side of the swing (1 down or right) */
const DOORS: { x: number; y: number; w: number; horizontal: boolean; swing: 1 | -1 }[] = [
  { x: 2.6, y: 4.2, w: 0.9, horizontal: true, swing: -1 },
  { x: 8.6, y: 4.2, w: 0.9, horizontal: true, swing: -1 },
  { x: 1.8, y: 5.6, w: 0.9, horizontal: true, swing: 1 },
  { x: 5.35, y: 5.6, w: 0.8, horizontal: true, swing: 1 },
  { x: 8.7, y: 5.6, w: 0.9, horizontal: true, swing: 1 },
  { x: OUTER / 2, y: 4.9, w: 1, horizontal: false, swing: 1 },
]
const WINDOWS: { x: number; y: number; w: number; horizontal: boolean }[] = [
  { x: 3, y: OUTER / 2, w: 2, horizontal: true },
  { x: 8.6, y: OUTER / 2, w: 1.6, horizontal: true },
  { x: 1.9, y: SAMPLE_SIZE.d - OUTER / 2, w: 1.4, horizontal: true },
  { x: 8.7, y: SAMPLE_SIZE.d - OUTER / 2, w: 1.6, horizontal: true },
]

function drawSamplePlan(units: Units): HTMLCanvasElement | null {
  const { w, d } = SAMPLE_SIZE
  const canvas = document.createElement('canvas')
  canvas.width = Math.round((w + 2 * MARGIN) * PX)
  canvas.height = Math.round((d + 2 * MARGIN) * PX)
  const g = canvas.getContext('2d')
  if (!g) return null
  g.fillStyle = '#ffffff'
  g.fillRect(0, 0, canvas.width, canvas.height)
  g.scale(PX, PX)
  g.translate(MARGIN, MARGIN)

  g.fillStyle = '#15171c'
  const walls: Box[] = [
    [0, 0, w, OUTER], [0, d - OUTER, w, OUTER], [0, 0, OUTER, d], [w - OUTER, 0, OUTER, d],
    [0, 4.2 - INNER / 2, w, INNER], [0, 5.6 - INNER / 2, w, INNER],
    [6.4 - INNER / 2, 0, INNER, 4.2], [4.2 - INNER / 2, 5.6, INNER, d - 5.6], [6.5 - INNER / 2, 5.6, INNER, d - 5.6],
  ]
  for (const wall of walls) g.fillRect(...wall)

  g.strokeStyle = '#15171c'
  g.lineWidth = 0.018
  for (const { x, y, w: width, horizontal, swing } of DOORS) {
    const thick = (horizontal ? INNER : OUTER) + 0.02
    g.fillStyle = '#ffffff'
    if (horizontal) g.fillRect(x - width / 2, y - thick / 2, width, thick)
    else g.fillRect(x - thick / 2, y - width / 2, thick, width)
    // The open leaf and its swing
    const face = (swing * thick) / 2
    g.beginPath()
    if (horizontal) {
      g.moveTo(x - width / 2, y + face)
      g.lineTo(x - width / 2, y + face + swing * width)
      g.arc(x - width / 2, y + face, width, (swing * Math.PI) / 2, 0, swing === 1)
    } else {
      g.moveTo(x + face, y - width / 2)
      g.lineTo(x + face + swing * width, y - width / 2)
      g.arc(x + face, y - width / 2, width, swing === 1 ? 0 : Math.PI, Math.PI / 2, swing !== 1)
    }
    g.stroke()
  }
  for (const { x, y, w: width, horizontal } of WINDOWS) {
    const [bw, bh] = horizontal ? [width, OUTER] : [OUTER, width]
    g.fillStyle = '#ffffff'
    g.fillRect(x - bw / 2, y - bh / 2, bw, bh)
    g.strokeRect(x - bw / 2, y - bh / 2, bw, bh)
    g.beginPath()
    if (horizontal) {
      g.moveTo(x - width / 2, y)
      g.lineTo(x + width / 2, y)
    } else {
      g.moveTo(x, y - width / 2)
      g.lineTo(x, y + width / 2)
    }
    g.stroke()
  }

  // Text in pixels: some browsers cannot draw fonts smaller than one
  g.setTransform(1, 0, 0, 1, 0, 0)
  const write = (text: string, x: number, y: number, size: number) => {
    g.font = `${size}px sans-serif`
    g.fillText(text, (x + MARGIN) * PX, (y + MARGIN) * PX)
  }
  g.textAlign = 'center'
  g.textBaseline = 'middle'
  g.fillStyle = '#6b7280'
  write(t('Living room'), 3.3, 2.1, 30)
  write(t('Kitchen'), 8.6, 2.1, 30)
  write(t('Hallway'), 5.5, 4.9, 26)
  write(t('Bedroom'), 2.2, 6.9, 26)
  write(t('Bathroom'), 5.35, 7.2, 22)
  write(t('Office'), 8.7, 6.9, 26)

  // The labeled length, from outer face to outer face
  g.fillStyle = '#15171c'
  write(formatLength(w, units), w / 2, -0.95, 32)
  g.setTransform(PX, 0, 0, PX, MARGIN * PX, MARGIN * PX)
  g.beginPath()
  g.moveTo(0, -0.6)
  g.lineTo(w, -0.6)
  for (const x of [0, w]) {
    g.moveTo(x, -0.75)
    g.lineTo(x, -0.45)
  }
  g.stroke()
  return canvas
}

/** The sample as a file, so it takes the same way as an upload */
export async function samplePlanFile(units: Units): Promise<File> {
  const canvas = drawSamplePlan(units)
  const blob = await new Promise<Blob | null>(resolve => (canvas ? canvas.toBlob(resolve, 'image/png') : resolve(null)))
  if (!blob) throw new Error('The sample floor plan could not be drawn')
  return new File([blob], t('Sample floor plan'), { type: 'image/png' })
}
