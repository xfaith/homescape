import { useId } from 'react'
import { Check, Combine, EyeOff } from 'lucide-react'
import type { HaArea } from '@/ha/types'
import { t } from '@/i18n'
import type { AreaLink } from '@/model/floorPlanAreas'
import { isOutdoorSpace, SPACE_TYPES, spaceOf, type DetectedRoom, type DetectedSpaceType } from '@/model/floorPlanDetection'
import { SPACE_LABEL } from './floorPlanLabels'

export interface RoomChanges {
  rename: (id: number, name: string) => void
  setType: (id: number, type: DetectedSpaceType) => void
  /** Null: no area */
  setArea: (id: number, areaId: string | null) => void
  exclude: (id: number) => void
  /** The user checked a room marked as unclear */
  confirm: (id: number) => void
  /** Next room that is clicked or chosen joins this one; null stops */
  setMerging: (id: number | null) => void
}

export interface RoomAreas {
  areas: HaArea[]
  /** Area of this room, chosen or suggested */
  link?: AreaLink
  /** Names of the rooms that have an area already */
  owners: ReadonlyMap<string, string>
}

/** What becomes of an outdoor space. Under a flat above the street, gardens are down on that street. */
function outdoorHint(space: DetectedSpaceType, aboveStreet: boolean) {
  if (space === 'balcony') return t('Balconies are generated roofless, with a railing.')
  if (!aboveStreet) return t('Patio, garden and lawn spaces are generated roofless.')
  return space === 'patio'
    ? t('In an apartment above the street, patios are generated as terraces with a railing.')
    : t('In an apartment, gardens and lawns are drawn on the street below. For a space on this floor, choose patio or balcony.')
}

/** Name, type, area, merge and exclude for one detected room: on the plan next to the room, and in the side panel */
export function RoomActions({ room, aboveStreet, areas, canMerge, merging, changes }: { room: DetectedRoom; aboveStreet: boolean; areas: RoomAreas; canMerge: boolean; merging: boolean; changes: RoomChanges }) {
  const id = useId()
  const space = spaceOf(room)
  const rename = (value: string) => {
    if (value.trim() !== (room.name ?? '')) changes.rename(room.id, value.trim())
  }
  const button = 'flex min-h-9 min-w-0 items-center justify-center gap-1.5 rounded-lg border px-2 disabled:opacity-40'
  return (
    <div data-room-actions={room.id} className="grid grid-cols-1 gap-2 text-xs">
      {room.unclear && <div className="grid gap-2 rounded-lg border border-warn/60 p-2">
        <p>{t('This region changed a lot in the last detection. Check its name and type.')}</p>
        <button type="button" data-room-confirm onClick={() => changes.confirm(room.id)} className={`${button} border-line`}><Check size={14} />{t('Looks right')}</button>
      </div>}
      <input key={`${room.id}:${room.name ?? ''}`} aria-label={t('Room name')} defaultValue={room.name ?? ''} placeholder={t('Enter room name')} maxLength={80} list={`${id}-areas`}
        onBlur={event => rename(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') rename(event.currentTarget.value) }}
        className="min-h-9 w-full min-w-0 rounded-lg border border-line bg-surface px-2" />
      <datalist id={`${id}-areas`}>{areas.areas.map(area => <option key={area.area_id} value={area.name} />)}</datalist>
      <select aria-label={t('Type')} value={space} onChange={event => changes.setType(room.id, event.target.value as DetectedSpaceType)} className="min-h-9 w-full min-w-0 rounded-lg border border-line bg-surface px-2">
        {SPACE_TYPES.map(type => <option key={type} value={type}>{t(SPACE_LABEL[type])}</option>)}
      </select>
      {isOutdoorSpace(space) && <p data-space-hint className="text-ink-3">{outdoorHint(space, aboveStreet)}</p>}
      {areas.areas.length > 0 && <div className="grid min-w-0 gap-1">
        <label htmlFor={`${id}-area`} className="text-ink-3">{t('Home Assistant area')}</label>
        <select id={`${id}-area`} aria-describedby={areas.link?.suggested ? `${id}-hint` : undefined} data-room-area={areas.link?.suggested ? 'suggested' : areas.link ? 'chosen' : 'none'} value={areas.link?.areaId ?? ''} onChange={event => changes.setArea(room.id, event.target.value || null)} className="min-h-9 w-full min-w-0 rounded-lg border border-line bg-surface px-2">
          <option value="">{t('Not linked')}</option>
          {areas.areas.map(area => {
            const owner = area.area_id === areas.link?.areaId ? undefined : areas.owners.get(area.area_id)
            return <option key={area.area_id} value={area.area_id}>{owner ? t('{area} (linked to {room})', { area: area.name, room: owner }) : area.name}</option>
          })}
        </select>
        {areas.link?.suggested && <span id={`${id}-hint`} className="text-ink-3">{t('Suggested from the room name. Change it here if it is wrong.')}</span>}
      </div>}
      <div className="grid grid-cols-2 gap-2">
        <button type="button" data-room-merge title={t('Merge rooms')} aria-pressed={merging} disabled={!canMerge} onClick={() => changes.setMerging(merging ? null : room.id)} className={`${button} ${merging ? 'border-brand bg-brand-50 text-brand' : 'border-line'}`}><Combine size={14} className="shrink-0" /><span className="truncate">{t('Merge')}</span></button>
        <button type="button" data-room-exclude onClick={() => changes.exclude(room.id)} className={`${button} border-line`}><EyeOff size={14} className="shrink-0" /><span className="truncate">{t('Exclude')}</span></button>
      </div>
      {merging && <p role="status" className="text-brand">{t('Choose the room to merge with this one, on the plan or in the list.')}</p>}
    </div>
  )
}
