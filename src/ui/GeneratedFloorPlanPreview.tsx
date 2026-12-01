import { useEffect, useState } from 'react'
import { Focus, Minus, Plus, X } from 'lucide-react'
import { msg, t } from '@/i18n'
import { fitFloorPlan, positive, worldToImage } from '@/model/floorPlanCoordinates'
import { CATALOG } from '@/model/catalog'
import type { FloorPlanImport, OpeningDiagnosticReason } from '@/model/floorPlanImport'
import { isAdded } from '@/model/floorPlanSuggestions'
import { stairsSize } from '@/model/stairs'
import { wallRuns } from '@/model/geometry'
import type { ReferencePlan } from '@/model/referencePlan'
import { useNight } from '@/scene/useNight'
import { OPENING_REASON } from './floorPlanLabels'
import { BOARD_WIDTH, isField, useFloorPlanViewport } from './useFloorPlanViewport'
import { useSurfaceFocus } from './useSurfaceFocus'

type PreviewLayer = 'reference' | 'corrected' | 'generated' | 'compare'

const PREVIEW_LAYER_LABEL: Record<PreviewLayer, string> = {
  reference: msg('Reference'),
  corrected: msg('Corrected detection'),
  generated: msg('Generated geometry'),
  compare: msg('Compare'),
}

export function GeneratedGeometrySvg({ plan, preview, className, selectedItemId, onSelectItem, comparison = false }: { plan: ReferencePlan; preview: FloorPlanImport; className?: string; selectedItemId?: string | null; onSelectItem?: (id: string) => void; comparison?: boolean }) {
  const previewHeight = 1000 / positive(plan.aspect)
  const uv = (x: number, z: number) => { const p = worldToImage(plan, { x, z }); return [p.x * 1000, p.y * previewHeight] }
  return <svg data-generated-geometry viewBox={`0 0 1000 ${previewHeight}`} className={className} aria-label={t('Generated room geometry preview')}>
    {preview.rooms.flatMap(room => [room, ...(room.parts ?? [])].map((part, index) => {
      const corners = [uv(part.x, part.z), uv(part.x + part.w, part.z), uv(part.x + part.w, part.z + part.d), uv(part.x, part.z + part.d)]
      return <polygon key={`${room.id}:${index}`} points={corners.map(point => point.join(',')).join(' ')} fill={room.type === 'garden' ? room.floor === 'paving' ? '#e5d3a3' : '#86c96f' : '#a7dfbf'} fillOpacity={comparison ? .58 : 1} />
    }))}
    {preview.rooms.flatMap(room => wallRuns(room, preview.rooms).map((run, index) => {
      const from = run.horizontal ? uv(run.a0, run.line) : uv(run.line, run.a0)
      const to = run.horizontal ? uv(run.a1, run.line) : uv(run.line, run.a1)
      return <line key={`${room.id}:wall:${index}`} x1={from[0]} y1={from[1]} x2={to[0]} y2={to[1]} stroke="#15803d" strokeWidth="2" />
    }))}
    {preview.rooms.flatMap(room => wallRuns(room, preview.rooms, 'open', true).filter(run => run.neighbor).map((run, index) => {
      const from = run.horizontal ? uv(run.a0, run.line) : uv(run.line, run.a0)
      const to = run.horizontal ? uv(run.a1, run.line) : uv(run.line, run.a1)
      return <line key={`${room.id}:virtual:${index}`} x1={from[0]} y1={from[1]} x2={to[0]} y2={to[1]} stroke="#0d9488" strokeWidth="3" strokeDasharray="8 5" />
    }))}
    {preview.suggestions?.filter(entry => entry.fits).map(({ item }) => {
      const { w, l } = stairsSize(item), added = isAdded(preview, item.id)
      const at = (x: number, z: number) => uv(item.x + x * Math.cos(item.rot) + z * Math.sin(item.rot), item.z - x * Math.sin(item.rot) + z * Math.cos(item.rot)).join(' ')
      // They climb toward -z
      return <g key={item.id} data-generated-stairs={added ? 'added' : 'suggested'} fill="none" stroke="#7c3aed" strokeWidth={added ? 4 : 3} strokeDasharray={added ? undefined : '7 5'}>
        <title>{CATALOG[item.kind].label}</title>
        <path d={`M${at(-w / 2, -l / 2)}L${at(w / 2, -l / 2)}L${at(w / 2, l / 2)}L${at(-w / 2, l / 2)}Z`} fill="#7c3aed" fillOpacity={added ? 0.25 : 0.08} />
        <path data-stairs-arrow strokeDasharray="none" d={`M${at(0, l / 2 - 0.3)}L${at(0, -l / 2 + 0.3)}M${at(-0.2, -l / 2 + 0.6)}L${at(0, -l / 2 + 0.3)}L${at(0.2, -l / 2 + 0.6)}`} />
      </g>
    })}
    {preview.items.filter(item => item.kind !== 'stairs').map(item => {
      const width = item.kind === 'window' ? (item.len ?? 1.2) : (item.len ?? 1)
      const cx = item.x - Math.sin(item.rot) * .21, cz = item.z - Math.cos(item.rot) * .21
      const from = uv(cx - Math.cos(item.rot) * width / 2, cz + Math.sin(item.rot) * width / 2)
      const to = uv(cx + Math.cos(item.rot) * width / 2, cz - Math.sin(item.rot) * width / 2)
      if (item.kind !== 'door' || item.variant === 'opening' || item.variant === 'sliding') {
        const line = <line x1={from[0]} y1={from[1]} x2={to[0]} y2={to[1]} stroke={item.variant === 'opening' ? '#eab308' : item.variant === 'sliding' ? '#0ea5e9' : item.kind === 'door' ? '#f97316' : '#3b82f6'} strokeWidth={selectedItemId === item.id ? 10 : 5} strokeDasharray={item.variant === 'sliding' ? '14 4' : undefined} />
        if (item.kind !== 'door') return <g key={item.id}>{line}</g>
        return <g key={item.id} data-generated-door={item.id} role="button" tabIndex={0} className="cursor-pointer" onClick={() => onSelectItem?.(item.id)} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') onSelectItem?.(item.id) }}>
          <title>{t('Select generated door')}</title>
          {line}
        </g>
      }
      const hinge = item.hinge === 'right' ? to : from
      const sign = item.swing === 'out' ? -1 : 1
      const leafEnd = uv(
        (item.hinge === 'right' ? cx + Math.cos(item.rot) * width / 2 : cx - Math.cos(item.rot) * width / 2) + Math.sin(item.rot) * sign * (width - .08),
        (item.hinge === 'right' ? cz - Math.sin(item.rot) * width / 2 : cz + Math.sin(item.rot) * width / 2) + Math.cos(item.rot) * sign * (width - .08),
      )
      return <g key={item.id} data-generated-door={item.id} role="button" tabIndex={0} className="cursor-pointer" onClick={() => onSelectItem?.(item.id)} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') onSelectItem?.(item.id) }}>
        <title>{t('Select generated door')}</title>
        <line x1={from[0]} y1={from[1]} x2={to[0]} y2={to[1]} stroke={selectedItemId === item.id ? '#4f46e5' : '#f97316'} strokeWidth={selectedItemId === item.id ? 10 : 5} />
        <line x1={hinge[0]} y1={hinge[1]} x2={leafEnd[0]} y2={leafEnd[1]} stroke="#c2410c" strokeWidth="3" strokeDasharray="8 4" />
        <circle cx={hinge[0]} cy={hinge[1]} r="5" fill="#9a3412" />
      </g>
    })}
    {preview.openingDiagnostics?.filter(entry=>entry.reason!=='accepted').map((entry,index)=>{
      const x=entry.imageX*1000,y=entry.imageY*previewHeight,color=entry.reason==='strict-filter'?'#f59e0b':'#dc2626'
      const reason = t(OPENING_REASON[entry.reason as Exclude<OpeningDiagnosticReason, 'accepted'>])
      return <g key={`rejected:${index}`} aria-label={reason}>
        <title>{reason}</title>
        <circle cx={x} cy={y} r="10" fill="white" stroke={color} strokeWidth="4" />
        <path d={`M${x-5} ${y-5}L${x+5} ${y+5}M${x+5} ${y-5}L${x-5} ${y+5}`} stroke={color} strokeWidth="3" />
      </g>
    })}
  </svg>
}

/** The generated geometry on the large surface, over the image and the corrected detection */
export function GeneratedFloorPlanPreview({ plan, image, wallMask, preview, selectedItemId, onSelectItem, onClose }: {
  plan: ReferencePlan
  image: string
  wallMask: string
  preview: FloorPlanImport
  selectedItemId: string | null
  onSelectItem: (id: string) => void
  onClose: () => void
}) {
  const night = useNight()
  const surface = useSurfaceFocus<HTMLElement>()
  const [layer, setLayer] = useState<PreviewLayer>('compare')
  // The same board as in the editor: image, mask and geometry keep the image's proportions, so they always line up
  const { viewport, transform, size, boardHeight, boardStyle, handlers, panMode, panning, fit, zoomCenter } = useFloorPlanViewport({
    aspect: plan.aspect, image: plan.image, dragPan: 'all', onPinch: () => {},
  })
  // 100% is the whole plan
  const whole = fitFloorPlan(size, { width: BOARD_WIDTH, height: boardHeight }, 36).scale

  useEffect(() => {
    const down = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !isField(event.target)) onClose()
    }
    window.addEventListener('keydown', down)
    return () => window.removeEventListener('keydown', down)
  }, [onClose])

  return (
        <section ref={surface} tabIndex={-1} style={{ outline: 'none' }} data-night={night} className="pointer-events-auto fixed bottom-0 left-0 top-16 z-[26] flex flex-col bg-ground/98 text-ink lg:right-(--panel)" aria-label={t('Generated room geometry preview')}>
          <header className="flex flex-wrap items-center gap-2 border-b border-line bg-card px-4 py-3 shadow">
            <strong className="text-sm">{t('Preview 3D floor plan')}</strong>
            <div className="ml-auto flex rounded-lg border border-line bg-surface p-1" aria-label={t('Preview layers')}>
              {(Object.keys(PREVIEW_LAYER_LABEL) as PreviewLayer[]).map(value => <button key={value} type="button" aria-pressed={layer === value} onClick={() => setLayer(value)} className={`rounded px-2 py-1 text-xs ${layer === value ? 'bg-brand text-white' : ''}`}>{t(PREVIEW_LAYER_LABEL[value])}</button>)}
            </div>
            <button type="button" title={t('Fit to view')} onClick={fit} className="rounded-lg border border-line bg-surface p-2"><Focus size={16} /></button>
            <button type="button" title={t('Zoom out')} onClick={() => zoomCenter(1 / 1.25)} className="rounded-lg border border-line bg-surface p-2"><Minus size={16} /></button>
            <span className="w-12 text-center text-xs">{Math.round((transform.scale / whole) * 100)}%</span>
            <button type="button" title={t('Zoom in')} onClick={() => zoomCenter(1.25)} className="rounded-lg border border-line bg-surface p-2"><Plus size={16} /></button>
            <button type="button" title={`${t('Cancel preview')} (Esc)`} aria-label={t('Cancel preview')} onClick={onClose} className="rounded-lg bg-brand p-2 text-white"><X size={16} /></button>
          </header>
          <div ref={viewport} data-generated-preview-viewport className={`relative flex-1 touch-none overflow-hidden ${panning ? 'cursor-grabbing' : panMode ? 'cursor-grab' : ''}`}
            {...handlers} onContextMenu={event => event.preventDefault()}>
            <div data-generated-preview-board className="absolute overflow-hidden bg-white shadow-2xl" style={boardStyle}>
              {(layer === 'reference' || layer === 'corrected' || layer === 'compare') && <img src={image} alt={t('Reference floor plan')} draggable={false} className={`absolute inset-0 h-full w-full ${layer === 'compare' ? 'opacity-40' : ''}`} />}
              {(layer === 'corrected' || layer === 'compare') && wallMask && <img src={wallMask} alt="" aria-hidden="true" draggable={false} className={`pointer-events-none absolute inset-0 h-full w-full ${layer === 'compare' ? 'opacity-30' : ''}`} />}
              {(layer === 'generated' || layer === 'compare') && <GeneratedGeometrySvg plan={plan} preview={preview} selectedItemId={selectedItemId} onSelectItem={onSelectItem} comparison={layer === 'compare'} className="absolute inset-0 h-full w-full" />}
            </div>
          </div>
        </section>
  )
}
