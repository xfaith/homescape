import { msg, t } from '@/i18n'
import { inferredSpaceType, type DetectedRoom, type DetectedSpaceType, type DetectionPreset } from '@/model/floorPlanDetection'
import type { FloorPlanImport, OpeningDiagnosticReason } from '@/model/floorPlanImport'

export const PRESET_LABEL: Record<DetectionPreset, string> = {
  detailed: msg('Detailed black and white'),
  simple: msg('Simple architectural'),
  colored: msg('Colored architectural'),
  blueprint: msg('Architectural blueprint'),
  hatched: msg('Hatched architectural blueprint'),
  furnished: msg('Photorealistic furnished'),
}

export const SPACE_LABEL: Record<DetectedSpaceType, string> = {
  indoor: msg('Room'),
  patio: msg('Patio'),
  garden: msg('Garden'),
  lawn: msg('Lawn'),
}

export const roomLabel = (room: DetectedRoom) => room.name || t('Room {n}', { n: room.id })
export const spaceOf = (room: DetectedRoom) => room.spaceType ?? inferredSpaceType(room.name)

export const OPENING_REASON: Record<Exclude<OpeningDiagnosticReason, 'accepted'>, string> = {
  'invalid-shape': msg('Shape is too short, too thick, or outside the supported size range.'),
  'strict-filter': msg('Strict validation marked the shape as ambiguous.'),
  'no-wall': msg('No compatible generated wall was close enough to this candidate.'),
  overlap: msg('It overlaps another accepted opening on the same wall.'),
  blocked: msg('The wall matched, but native clearance or door-swing checks failed.'),
}

export const OPENING_KIND_LABEL: Record<NonNullable<FloorPlanImport['openingDiagnostics']>[number]['kind'], string> = {
  door: msg('Door'),
  window: msg('Window'),
  'wall-opening': msg('Wall opening'),
}
