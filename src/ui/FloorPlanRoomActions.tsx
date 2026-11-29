import { Check, Combine, EyeOff } from 'lucide-react'
import { t } from '@/i18n'
import type { DetectedRoom, DetectedSpaceType } from '@/model/floorPlanDetection'
import { SPACE_LABEL, spaceOf } from './floorPlanLabels'

export interface RoomChanges {
  rename: (id: number, name: string) => void
  setType: (id: number, type: DetectedSpaceType) => void
  exclude: (id: number) => void
  /** The user checked a room marked as unclear */
  confirm: (id: number) => void
  /** Next room that is clicked or chosen joins this one; null stops */
  setMerging: (id: number | null) => void
}

/** Name, type, merge and exclude for one detected room: on the plan next to the room, and in the side panel */
export function RoomActions({ room, canMerge, merging, changes }: { room: DetectedRoom; canMerge: boolean; merging: boolean; changes: RoomChanges }) {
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
      <input key={`${room.id}:${room.name ?? ''}`} aria-label={t('Room name')} defaultValue={room.name ?? ''} placeholder={t('Enter room name')} maxLength={80}
        onBlur={event => rename(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') rename(event.currentTarget.value) }}
        className="min-h-9 w-full min-w-0 rounded-lg border border-line bg-surface px-2" />
      <select aria-label={t('Type')} value={spaceOf(room)} onChange={event => changes.setType(room.id, event.target.value as DetectedSpaceType)} className="min-h-9 w-full min-w-0 rounded-lg border border-line bg-surface px-2">
        {(Object.keys(SPACE_LABEL) as DetectedSpaceType[]).map(type => <option key={type} value={type}>{t(SPACE_LABEL[type])}</option>)}
      </select>
      {spaceOf(room) !== 'indoor' && <p className="text-ink-3">{t('Patio, garden and lawn spaces are generated roofless.')}</p>}
      <div className="grid grid-cols-2 gap-2">
        <button type="button" data-room-merge title={t('Merge rooms')} aria-pressed={merging} disabled={!canMerge} onClick={() => changes.setMerging(merging ? null : room.id)} className={`${button} ${merging ? 'border-brand bg-brand-50 text-brand' : 'border-line'}`}><Combine size={14} className="shrink-0" /><span className="truncate">{t('Merge')}</span></button>
        <button type="button" data-room-exclude onClick={() => changes.exclude(room.id)} className={`${button} border-line`}><EyeOff size={14} className="shrink-0" /><span className="truncate">{t('Exclude')}</span></button>
      </div>
      {merging && <p role="status" className="text-brand">{t('Choose the room to merge with this one, on the plan or in the list.')}</p>}
    </div>
  )
}
