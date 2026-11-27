import type { FloorPlanImport, OpeningDiagnosticReason } from './floorPlanImport'
import type { Item, Rect } from './types'
import { rectsOf, wallRuns } from './geometry'
import { checkItem } from './rules'
import { t } from '@/i18n'
import { STANDARD_DOOR_WALL_MIN } from './catalog'

export type FloorPlanValidationCode =
  | 'no-rooms'
  | 'room-overlap'
  | 'invalid-door-placement'
  | 'short-shared-wall'
  | 'unmatched-virtual-boundary'
  | Exclude<OpeningDiagnosticReason, 'accepted'>

export interface FloorPlanValidationIssue {
  code: FloorPlanValidationCode
  severity: 'error' | 'warning'
  count: number
}

export type GeneratedDoorPatch = Partial<Pick<Item, 'hinge' | 'swing' | 'len' | 'len2' | 'variant'>>

export type GeneratedDoorUpdate =
  | { ok: true; preview: FloorPlanImport }
  | { ok: false; reason: string }

const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w - .01 && a.x + a.w > b.x + .01 && a.z < b.z + b.d - .01 && a.z + a.d > b.z + .01

/**
 * Applies a generated-door edit through the native placement validator. The
 * preview remains immutable, so a rejected edit cannot partly change the plan.
 */
export function updateGeneratedDoor(preview: FloorPlanImport, id: string, patch: GeneratedDoorPatch): GeneratedDoorUpdate {
  const current = preview.items.find(item => item.id === id)
  if (!current || current.kind !== 'door') return { ok: false, reason: t('The selected generated door no longer exists.') }
  const next: Item = { ...current, ...patch }
  const level = { id: 'import-preview', name: '', rooms: preview.rooms, items: preview.items }
  const check = checkItem(level, next, current.id)
  if (!check.ok) return { ok: false, reason: check.reason ?? t('This door setting does not fit.') }
  return { ok: true, preview: { ...preview, items: preview.items.map(item => item.id === id ? next : item) } }
}

/** Produces a stable, grouped readiness report for the pre-generation UI. */
export function validateFloorPlanImport(preview: FloorPlanImport): FloorPlanValidationIssue[] {
  const issues: FloorPlanValidationIssue[] = []
  if (!preview.rooms.length) issues.push({ code: 'no-rooms', severity: 'error', count: 1 })

  let overlapsCount = 0
  for (let i = 0; i < preview.rooms.length; i++) {
    for (let j = i + 1; j < preview.rooms.length; j++) {
      if (rectsOf(preview.rooms[i]).some(a => rectsOf(preview.rooms[j]).some(b => overlaps(a, b)))) overlapsCount++
    }
  }
  if (overlapsCount) issues.push({ code: 'room-overlap', severity: 'error', count: overlapsCount })

  const level = { id: 'import-preview', name: '', rooms: preview.rooms, items: preview.items }
  const invalidDoors = preview.items.filter(item => item.kind === 'door' && !checkItem(level, item, item.id).ok).length
  if (invalidDoors) issues.push({ code: 'invalid-door-placement', severity: 'error', count: invalidDoors })
  const shortSharedWalls = new Set<string>()
  for (const room of preview.rooms) {
    for (const run of wallRuns(room, preview.rooms, 'walls', true)) {
      if (!run.interior || !run.neighbor || run.a1 - run.a0 >= STANDARD_DOOR_WALL_MIN - .005) continue
      const pair = [room.id, run.neighbor].sort().join(':')
      shortSharedWalls.add(`${pair}:${run.horizontal ? 'h' : 'v'}:${run.line.toFixed(3)}:${run.a0.toFixed(3)}:${run.a1.toFixed(3)}`)
    }
  }
  if (shortSharedWalls.size) issues.push({ code: 'short-shared-wall', severity: 'warning', count: shortSharedWalls.size })
  if (preview.unresolvedVirtualBoundary) issues.push({ code: 'unmatched-virtual-boundary', severity: 'warning', count: 1 })

  const diagnostics = preview.openingDiagnostics ?? []
  for (const code of ['invalid-shape', 'strict-filter', 'no-wall', 'overlap', 'blocked'] as const) {
    const count = diagnostics.filter(entry => entry.reason === code).length
    if (count) issues.push({ code, severity: 'warning', count })
  }
  return issues
}
