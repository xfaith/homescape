import type { HaArea } from '@/ha/types'
import { foldName } from './doors'
import type { DetectedRoom } from './floorPlanDetection'
import { roomTypeOf } from './generate'

/*
 * Home Assistant areas for detected rooms. A room without a choice of the user (`areaId` undefined) gets an area only
 * when there is exactly one good answer: a wrong link shows another room's temperature, a missing one only takes a click.
 */

/** Rooms a home usually has one of: these also match under another name ("Kitchen", "Küche") */
const SINGLE: readonly string[] = ['kitchen', 'living', 'garage']

/** "Living Room", "living-room" and "Livingroom" are the same name */
const plainName = (name: string) => foldName(name).normalize('NFKC').replace(/[^\p{L}\p{N}\p{M}]/gu, '')

export interface AreaLink {
  areaId: string
  /** Found by name, not chosen by the user */
  suggested: boolean
}

/**
 * Areas by room id. `taken` are areas of rooms that exist already: they are never suggested, but the user may choose
 * them. `suggest` is off in the demo, whose areas are not the user's.
 */
export function linkAreas(rooms: DetectedRoom[], areas: HaArea[], taken: ReadonlySet<string>, suggest: boolean): Map<number, AreaLink> {
  const links = new Map<number, AreaLink>()
  const used = new Set(taken)
  const known = new Set(areas.map(area => area.area_id))
  for (const { id, areaId } of rooms) {
    // A choice for an area that no longer exists, or from another home, links nothing
    if (!areaId || !known.has(areaId)) continue
    links.set(id, { areaId, suggested: false })
    used.add(areaId)
  }
  if (!suggest) return links

  const match = (keyOf: (name: string) => string) => {
    const group = <T,>(entries: T[], name: (entry: T) => string) => {
      const groups = new Map<string, T[]>()
      for (const entry of entries) {
        const key = keyOf(name(entry))
        if (key) groups.set(key, [...(groups.get(key) ?? []), entry])
      }
      return groups
    }
    // Rooms and areas that are spoken for still count: with a second kitchen, "the kitchen" says nothing
    const byArea = group(areas, area => area.name)
    for (const [key, same] of group(rooms, room => room.name ?? '')) {
      const found = byArea.get(key)
      if (same.length !== 1 || found?.length !== 1) continue
      const [room] = same, { area_id: areaId } = found[0]
      if (room.areaId !== undefined || links.has(room.id) || used.has(areaId)) continue
      links.set(room.id, { areaId, suggested: true })
      used.add(areaId)
    }
  }
  match(plainName)
  match(name => {
    const type = name ? roomTypeOf(name) : ''
    return SINGLE.includes(type) ? type : ''
  })
  return links
}
