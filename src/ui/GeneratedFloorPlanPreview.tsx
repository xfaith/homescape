import { useEffect, useRef, useState } from 'react'
import { Focus, Minus, Plus, X } from 'lucide-react'
import { msg, t } from '@/i18n'
import { positive, worldToImage } from '@/model/floorPlanCoordinates'
import type { FloorPlanImport, OpeningDiagnosticReason } from '@/model/floorPlanImport'
import { wallRuns } from '@/model/geometry'
import type { ReferencePlan } from '@/model/referencePlan'
import { useNight } from '@/scene/useNight'
import { OPENING_REASON } from './floorPlanLabels'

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
    {preview.items.map(item => {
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
  const [layer, setLayer] = useState<PreviewLayer>('compare')
  const [scale, setScale] = useState(1)
  const viewport = useRef<HTMLDivElement | null>(null)
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null)
  // React's wheel listeners are passive (preventDefault is ignored and the page zooms): register a real one.
  useEffect(() => {
    const node = viewport.current
    if (!node) return
    const wheel = (event: WheelEvent) => {
      event.preventDefault()
      setScale(previous => Math.max(.25, Math.min(5, previous * Math.exp(-event.deltaY * (event.ctrlKey ? .01 : .0015)))))
    }
    node.addEventListener('wheel', wheel, { passive: false })
    return () => node.removeEventListener('wheel', wheel)
  }, [])

  return (
        <section data-night={night} className="pointer-events-auto fixed bottom-0 left-0 top-16 z-[26] flex flex-col bg-ground/98 text-ink lg:right-(--panel)" aria-label={t('Generated room geometry preview')}>
          <header className="flex items-center gap-2 border-b border-line bg-card px-4 py-3 shadow">
            <strong className="text-sm">{t('Preview 3D floor plan')}</strong>
            <div className="ml-auto flex rounded-lg border border-line bg-surface p-1" aria-label={t('Preview layers')}>
              {(Object.keys(PREVIEW_LAYER_LABEL) as PreviewLayer[]).map(value => <button key={value} type="button" aria-pressed={layer === value} onClick={() => setLayer(value)} className={`rounded px-2 py-1 text-xs ${layer === value ? 'bg-brand text-white' : ''}`}>{t(PREVIEW_LAYER_LABEL[value])}</button>)}
            </div>
            <button type="button" title={t('Fit to view')} onClick={() => {
              setScale(1)
              const node = viewport.current
              if (node) { node.scrollLeft = 0; node.scrollTop = 0 }
            }} className="rounded-lg border border-line bg-surface p-2"><Focus size={16} /></button>
            <button type="button" title={t('Zoom out')} onClick={() => setScale(previous => Math.max(.25, previous / 1.25))} className="rounded-lg border border-line bg-surface p-2"><Minus size={16} /></button>
            <span className="w-12 text-center text-xs">{Math.round(scale * 100)}%</span>
            <button type="button" title={t('Zoom in')} onClick={() => setScale(previous => Math.min(5, previous * 1.25))} className="rounded-lg border border-line bg-surface p-2"><Plus size={16} /></button>
            <button type="button" title={t('Cancel preview')} onClick={onClose} className="rounded-lg bg-brand p-2 text-white"><X size={16} /></button>
          </header>
          <div ref={viewport} data-generated-preview-viewport className="relative flex-1 cursor-grab overflow-auto p-4 active:cursor-grabbing"
            onPointerDown={event => {
              if (event.button !== 0) return
              const node = event.currentTarget
              drag.current = { x: event.clientX, y: event.clientY, left: node.scrollLeft, top: node.scrollTop }
            }}
            onPointerMove={event => {
              const from = drag.current
              if (!from) return
              // Capture only once the pointer really drags: capturing on press sends the click to this viewport
              // instead of the generated door under the pointer, so doors could not be selected here.
              if (!event.currentTarget.hasPointerCapture(event.pointerId)) {
                if (Math.hypot(event.clientX - from.x, event.clientY - from.y) < 4) return
                event.currentTarget.setPointerCapture(event.pointerId)
              }
              event.currentTarget.scrollLeft = from.left - (event.clientX - from.x)
              event.currentTarget.scrollTop = from.top - (event.clientY - from.y)
            }}
            onPointerUp={event => { drag.current = null; if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId) }}
            onPointerCancel={() => { drag.current = null }}>
            <div className="relative mx-auto h-full min-h-[500px] min-w-[700px] overflow-hidden rounded-xl bg-white shadow-2xl" style={{ width: `${scale * 100}%`, height: `${scale * 100}%` }}>
              {(layer === 'reference' || layer === 'corrected' || layer === 'compare') && <img src={image} alt={t('Reference floor plan')} draggable={false} className={`absolute inset-0 h-full w-full ${layer === 'compare' ? 'opacity-40' : ''}`} />}
              {(layer === 'corrected' || layer === 'compare') && wallMask && <img src={wallMask} alt="" aria-hidden="true" draggable={false} className={`pointer-events-none absolute inset-0 h-full w-full ${layer === 'compare' ? 'opacity-30' : ''}`} />}
              {(layer === 'generated' || layer === 'compare') && <GeneratedGeometrySvg plan={plan} preview={preview} selectedItemId={selectedItemId} onSelectItem={onSelectItem} comparison={layer === 'compare'} className="absolute inset-0 h-full w-full" />}
            </div>
          </div>
        </section>
  )
}
