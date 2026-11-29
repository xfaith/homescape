import { create } from 'zustand'
import { formatNumber } from '@/i18n'

/*
 * Units of length. Everything is stored and computed in metres; only what people read and type is converted, so plans,
 * sync and exported files never depend on this setting and changing it never changes a size.
 */

export type Units = 'metric' | 'imperial'
export type UnitChoice = 'auto' | Units

const KEY = 'homescape-units'
const FOOT = 0.3048
const INCH = 0.0254
const CHOICES: readonly string[] = ['auto', 'metric', 'imperial']

/** Regions that measure rooms in feet */
const FEET_REGIONS = new Set(['US', 'LR', 'MM'])

/** Units of the first language tag that names a region ("en-US"); a bare "en" says nothing about the region */
export function regionUnits(tags: readonly string[]): Units {
  for (const tag of tags) {
    try {
      const region = new Intl.Locale(tag).region
      if (region) return FEET_REGIONS.has(region) ? 'imperial' : 'metric'
    } catch {
      /* not a valid tag */
    }
  }
  return 'metric'
}

function readChoice(): UnitChoice {
  try {
    const saved = localStorage.getItem(KEY)
    if (saved && CHOICES.includes(saved)) return saved as UnitChoice
  } catch {
    /* storage unavailable */
  }
  return 'auto'
}

interface UnitsState {
  /** This device's choice */
  choice: UnitChoice
  /** Home Assistant's own setting (its length unit is "km" or "mi"); null when unknown */
  home: Units | null
  setChoice: (choice: UnitChoice) => void
  setHome: (home: Units | null) => void
}

export const useUnitSettings = create<UnitsState>((set) => ({
  choice: readChoice(),
  home: null,
  setChoice: (choice) => {
    try {
      localStorage.setItem(KEY, choice)
    } catch {
      /* storage unavailable: the choice lasts until the reload */
    }
    set({ choice })
  },
  setHome: (home) => set({ home }),
}))

/** Units of a Home Assistant length setting */
export const unitsOfHome = (length: unknown): Units | null => (length === 'mi' ? 'imperial' : length === 'km' ? 'metric' : null)

/** Units to show: the choice, else Home Assistant's setting, else the browser's region */
const resolve = (s: UnitsState): Units => (s.choice !== 'auto' ? s.choice : (s.home ?? regionUnits(navigator.languages ?? [navigator.language])))
export const useUnits = (): Units => useUnitSettings(resolve)
/** Outside components (notices, texts of the catalog); a component that shows such a text calls useUnits() to follow changes */
export const currentUnits = (): Units => resolve(useUnitSettings.getState())

/** Length for display: "3.81 m", or feet and inches to the nearest half inch (12' 6") */
export function formatLength(m: number, units: Units, digits = 2): string {
  if (!Number.isFinite(m)) return '-'
  if (units === 'metric') return `${formatNumber(m, digits, Math.min(2, digits))} m`
  // Round the whole length first, so 11.9 inches becomes the next foot and never 12"
  const halves = Math.round(Math.abs(m) / INCH * 2)
  const sign = m < 0 && halves > 0 ? '-' : ''
  const feet = Math.floor(halves / 24)
  const rest = halves - feet * 24
  const inches = `${rest === 1 ? '' : Math.floor(rest / 2)}${rest % 2 ? '½' : ''}"`
  return feet ? `${sign}${feet}' ${inches}` : `${sign}${inches}`
}

/** Width and depth of a floor area or item: "3 × 3.5 m" or 9' 10" × 11' 6" */
export const formatSize = (w: number, d: number, units: Units, digits = 3, minDigits = 0) =>
  units === 'metric' ? `${formatNumber(w, digits, minDigits)} × ${formatNumber(d, digits, minDigits)} m` : `${formatLength(w, units)} × ${formatLength(d, units)}`

/**
 * Size on a build bar card. Feet and whole inches without spaces (13'1" × 9'10"): a longer text wraps, which makes the
 * whole bar taller and covers more of the scene.
 */
export function formatCardSize(w: number, d: number, units: Units): string {
  if (units === 'metric') return formatSize(w, d, units)
  const short = (m: number) => {
    const inches = Math.round(m / INCH)
    return inches < 12 ? `${inches}"` : `${Math.floor(inches / 12)}'${inches % 12}"`
  }
  return `${short(w)} × ${short(d)}`
}

/** Small sizes such as wall thickness: whole centimetres or tenths of an inch */
export const formatThickness = (m: number, units: Units) => (units === 'metric' ? `${formatNumber(m * 100, 0)} cm` : `${formatNumber(m / INCH, 1, 1)}"`)

export const formatArea = (m2: number, units: Units, digits = 2) =>
  units === 'metric' ? `${formatNumber(m2, digits, digits)} m²` : `${formatNumber(m2 / (FOOT * FOOT), 0)} ft²`

const NUM = String.raw`\d+(?:[.,]\d+)?|[.,]\d+`
const INCHES = String.raw`\d+\s+\d+/\d+|\d+/\d+|${NUM}`
const FEET_MARK = String.raw`(?:'|ft\.?|feet|foot)`
const INCH_MARK = String.raw`(?:"|in\.?|inch|inches)`
const METRIC = new RegExp(String.raw`^(${NUM})\s*(mm|cm|m|meters?|metres?)$`)
const FEET_INCHES = new RegExp(String.raw`^(${NUM})\s*${FEET_MARK}\s*(?:-?\s*(${INCHES})\s*${INCH_MARK}?)?$`)
const ONLY_INCHES = new RegExp(String.raw`^(${INCHES})\s*${INCH_MARK}$`)
const BARE = new RegExp(`^(${NUM})$`)
const FRACTIONS: Record<string, string> = { '½': '1/2', '¼': '1/4', '¾': '3/4', '⅛': '1/8', '⅜': '3/8', '⅝': '5/8', '⅞': '7/8' }

const decimal = (s: string) => Number(s.replace(',', '.'))

/** "6", "6.5", "1/2" or "6 1/2" */
function inchValue(s: string): number {
  const parts = s.trim().split(/\s+/)
  return parts.reduce((sum, part) => {
    if (!part.includes('/')) return sum + decimal(part)
    const [a, b] = part.split('/').map(Number)
    return sum + a / b
  }, 0)
}

/**
 * Reads a typed length as metres: 12' 6", 12ft 6 1/2in, 12.5 ft, 150 in, 3.81 m, 381 cm, 3,81. A typed unit always wins;
 * a bare number is metres or (decimal) feet. Null when it cannot be read: the text is never guessed at.
 */
export function parseLength(text: string, units: Units, signed = false): number | null {
  let s = text.trim().toLowerCase()
  if (!s || s.length > 40) return null
  s = s
    .replace(/[½¼¾⅛⅜⅝⅞]/g, (c) => ` ${FRACTIONS[c]}`)
    .replace(/[″“”]|''|′′/g, '"')
    .replace(/[′’‘]/g, "'")
    .trim()
  let sign = 1
  if (signed && /^[-−]/.test(s)) {
    sign = -1
    s = s.slice(1).trim()
  }
  let m: number | null = null
  let match: RegExpExecArray | null
  if ((match = BARE.exec(s))) m = decimal(match[1]) * (units === 'metric' ? 1 : FOOT)
  else if ((match = METRIC.exec(s))) m = decimal(match[1]) * (match[2] === 'mm' ? 0.001 : match[2] === 'cm' ? 0.01 : 1)
  else if ((match = FEET_INCHES.exec(s))) {
    const feet = decimal(match[1])
    const inches = match[2] ? inchValue(match[2]) : 0
    // 12.5' 6" and 12' 14" are typing mistakes, not lengths
    if (inches >= 12 || (match[2] && !Number.isInteger(feet))) return null
    m = feet * FOOT + inches * INCH
  } else if ((match = ONLY_INCHES.exec(s))) m = inchValue(match[1]) * INCH
  if (m === null || !Number.isFinite(m) || (!signed && m <= 0)) return null
  return m === 0 ? 0 : m * sign
}
