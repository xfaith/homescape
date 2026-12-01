import { useMemo, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { t, tn } from '@/i18n'
import { applyReferenceScale } from '@/model/floorPlanCalibration'
import { keepBeforeRemoving, useDraftStatus } from '@/model/floorPlanDrafts'
import { useFloorPlanEditor } from '@/model/floorPlanEditor'
import { activeHomeId, activeLevel, useLayout } from '@/model/layoutStore'
import { MAX_REFERENCE_WIDTH, MIN_REFERENCE_WIDTH, referenceKey, useReferencePlan, type ReferencePlan } from '@/model/referencePlan'
import { formatLength, useUnits } from '@/model/units'
import { useView } from '@/scene/camera'
import { useNight } from '@/scene/useNight'
import { FloorPlanDetection } from './FloorPlanDetection'
import { DraftStatusLine, DraftStorageNote, OtherDrafts, SaveProject } from './FloorPlanDraft'
import { FloorCheck, GuideSteps } from './FloorPlanGuide'
import { PdfPagePicker } from './PdfPagePicker'
import { PlanDropZone, PlanIntro, PlanUpload, PlanUploadMessages } from './PlanUpload'
import { WIDE_PX } from './panelState'
import { openStep } from './useFloorPlanGuide'
import { usePlanUpload } from './usePlanUpload'
import { LengthField, UnitPicker } from './LengthField'
import { ReferenceImageEditor } from './ReferenceImageEditor'
import { ScaleCalibration } from './ScaleCalibration'

/** Reference images can be moved this far from the center (m) */
const MAX_OFFSET = 200
const primary = 'min-h-10 w-full rounded-lg bg-brand px-3 text-sm font-semibold text-white'
const secondary = 'min-h-10 w-full rounded-lg border border-line px-3 text-[12px]'

function scaleText(plan: ReferencePlan) {
  switch (plan.scaleSource) {
    case 'none': return t('Scale not set')
    case 'estimated': return t('Estimated scale')
    case 'typed': return t('Scale from the typed width')
    case 'measured': return tn(plan.measurements.length, 'Scale from {count} measurement', 'Scale from {count} measurements')
  }
}

function ScalePanel({ planKey, plan }: { planKey: string; plan: ReferencePlan }) {
  const units = useUnits()
  const unsure = plan.scaleSource === 'none' || plan.scaleSource === 'estimated'
  return (
    <div data-step-panel="scale" data-scale-source={plan.scaleSource} className={`grid grid-cols-1 gap-3 rounded-lg border p-2 ${plan.scaleSource === 'none' ? 'border-warn/60' : 'border-line'}`}>
      <div className="grid gap-1 text-[12px]">
        <span className={`font-semibold ${unsure ? 'text-warn' : 'text-ink'}`}>{scaleText(plan)}</span>
        {unsure && <span className="text-ink-3">{t('Room sizes and the detection of walls, doors and windows depend on the scale.')}</span>}
      </div>
      {!plan.open && <button type="button" onClick={() => openStep(planKey, 'scale')} className={plan.scaleSource === 'none' ? primary : secondary}>{t('Calibrate scale')}</button>}
      {plan.scaleSource === 'none' && <button type="button" data-scale-estimate className={secondary}
        onClick={() => applyReferenceScale(planKey, { width: plan.width, scaleSource: 'estimated' })}>
        {t('Use estimated scale ({width} wide)', { width: formatLength(plan.width, units) })}
      </button>}
      {/* Applied on Enter or when leaving the field: typing "12" must not pass through 1 */}
      <LengthField key={plan.id} id="reference-width" label={t('Reference width')} value={plan.width} min={MIN_REFERENCE_WIDTH} max={MAX_REFERENCE_WIDTH}
        onCommit={width => applyReferenceScale(planKey, { width, scaleSource: 'typed' })} />
      <UnitPicker />
      {plan.scaleSource === 'none'
        ? <p className="text-[11px] text-ink-3">{t('Calibrate the scale or choose the estimated one first.')}</p>
        : <button type="button" data-continue-detect onClick={() => openStep(planKey, 'detect')} className={primary}>{t('Continue to detection')}</button>}
    </div>
  )
}

/** Where and how the image lies under the 3D plan; generated rooms follow it */
function Alignment({ planKey, plan }: { planKey: string; plan: ReferencePlan }) {
  const update = useReferencePlan.getState().update
  return (
    <details data-alignment className="rounded-lg border border-line p-2 text-[12px]">
      <summary className="cursor-pointer font-semibold text-ink-2">{t('Alignment')}</summary>
      <div className="mt-2 grid grid-cols-1 gap-3">
        <label className="grid gap-1.5">
          <span className="flex justify-between font-semibold text-ink-2">{t('Opacity')}<span className="font-mono">{Math.round(plan.opacity * 100)}%</span></span>
          <input type="range" min={0.1} max={1} step={0.05} value={plan.opacity} onChange={event => update(planKey, { opacity: Number(event.target.value) })} />
        </label>
        <div className="grid grid-cols-2 gap-2">
          <LengthField key={`x:${plan.id}`} signed label="X" value={plan.x} max={MAX_OFFSET} onCommit={x => update(planKey, { x })} />
          <LengthField key={`z:${plan.id}`} signed label="Z" value={plan.z} max={MAX_OFFSET} onCommit={z => update(planKey, { z })} />
        </div>
        {/* Rooms can only be generated at right angles; other angles are straightened in the Image step */}
        <div className="grid gap-1.5">
          <span className="font-semibold text-ink-2">{t('Rotation')}</span>
          <div role="group" aria-label={t('Rotation')} className="flex gap-1 rounded-lg border border-line bg-surface p-1">
            {[0, 90, 180, 270].map(angle => <button key={angle} type="button" data-rotation={angle} aria-pressed={plan.rotation === angle} onClick={() => update(planKey, { rotation: angle })}
              className={`min-h-9 flex-1 rounded text-xs ${plan.rotation === angle ? 'bg-brand text-white' : 'text-ink-2'}`}>{angle}°</button>)}
          </div>
        </div>
        <button type="button" className={secondary} onClick={() => {
          update(planKey, { visible: !plan.visible })
          if (!plan.visible) useView.getState().setPlan(true)
        }}>{plan.visible ? t('Hide') : t('Show')}</button>
      </div>
    </details>
  )
}

/** Removes the floor plan after keeping a copy. Without one (full storage, for example) the user decides again. */
function RemovePlan({ planKey }: { planKey: string }) {
  const [state, setState] = useState<'idle' | 'armed' | 'busy' | 'no-copy'>('idle')
  const remove = () => {
    useFloorPlanEditor.getState().remove(planKey)
    useReferencePlan.getState().remove(planKey)
  }
  return <>
    {state === 'no-copy' && <p role="alert" className="text-[11px] text-miss">{t('A copy of this floor plan could not be kept. Save a project file first if you may need it again.')}</p>}
    <button type="button" data-remove-reference={state} disabled={state === 'busy'} onBlur={() => setState(now => (now === 'armed' ? 'idle' : now))} onClick={() => {
      if (state === 'idle') return setState('armed')
      if (state === 'no-copy') return remove()
      setState('busy')
      keepBeforeRemoving(planKey).then(remove, (error: unknown) => {
        console.warn(error)
        setState('no-copy')
      })
    }} className={`min-h-10 w-full rounded-lg px-2 text-[12px] font-semibold disabled:opacity-40 ${state === 'idle' ? 'bg-miss-50 text-miss' : 'bg-miss text-white'}`}>
      {state === 'idle' ? t('Remove reference') : state === 'no-copy' ? t('Remove without a copy') : t('Remove? A copy is kept. Click again')}
    </button>
  </>
}

/** Reference floor plan of the open floor: a four-step guide from an image to generated rooms */
export function ReferencePlanControls() {
  const planKey = useLayout(s => {
    const level = activeLevel(s)
    return level ? referenceKey(activeHomeId(s), level.id) : ''
  })
  // A new floor starts without the messages of the last one
  return planKey ? <FloorPlanControls key={planKey} planKey={planKey} /> : null
}

const wide = window.matchMedia(`(min-width: ${WIDE_PX}px)`)
const onWidth = (changed: () => void) => {
  wide.addEventListener('change', changed)
  return () => wide.removeEventListener('change', changed)
}

function FloorPlanControls({ planKey }: { planKey: string }) {
  const night = useNight()
  const upload = usePlanUpload(planKey)
  const isWide = useSyncExternalStore(onWidth, () => wide.matches)
  const plan = useReferencePlan(s => s.plans[planKey])
  const status = useDraftStatus(s => s.status[planKey])
  const planImage = plan?.image
  const image = useMemo(() => planImage?.toDataURL('image/png') ?? '', [planImage])
  const planId = plan ? `${planKey}:${plan.id}` : ''

  return (
    <div data-reference-plan className="grid grid-cols-1 gap-3 rounded-xl border border-line p-3">
      <span className="text-[13px] font-semibold text-ink">{t('Reference floor plan')}</span>
      {!plan && <p className="text-[11px] text-ink-3">{t('Turn a floor plan image into rooms: prepare the image, set its scale, detect rooms and review them.')}</p>}
      {/* Until the saved draft was read, an upload could end up in conflict with it */}
      {!plan && status !== 'loading' && <><PlanUpload upload={upload} /><PlanIntro upload={upload} /></>}
      {/* On narrow screens the large surface covers this panel */}
      {isWide || !plan?.open ? <PlanUploadMessages upload={upload} /> : (upload.waiting || upload.failed) && createPortal(
        <div data-night={night} data-upload-notice className="fixed inset-x-3 top-20 z-[60] grid gap-2 rounded-xl border border-line bg-card p-3 text-ink shadow-xl"><PlanUploadMessages upload={upload} /></div>,
        document.body,
      )}
      {upload.pdf && <PdfPagePicker choice={upload.pdf} />}
      {upload.dragging && <PlanDropZone hasPlan={Boolean(plan)} />}

      {plan && <>
        <p className="truncate text-[11px] text-ink-3">{plan.name}</p>
        <GuideSteps planKey={planKey} />
        {!plan.open && <button type="button" data-open-surface onClick={() => openStep(planKey, plan.step)} className={secondary}>{t('Open 2D workspace')}</button>}

        {plan.step === 'image' && <div data-step-panel="image" className="grid grid-cols-1 gap-3">
          <FloorCheck planKey={planKey} />
          <PlanUpload upload={upload} />
          {!plan.open && <button type="button" onClick={() => openStep(planKey, 'scale')} className={primary}>{t('Continue')}</button>}
        </div>}
        {plan.step === 'scale' && <ScalePanel planKey={planKey} plan={plan} />}
        {/* Mounted in every step, so a reviewed preview survives a look at the scale */}
        {plan.scaleSource !== 'none' && <FloorPlanDetection key={planId} sessionKey={planKey} plan={plan} image={image} />}

        {plan.open && plan.step === 'image' && createPortal(<ReferenceImageEditor key={`${planId}:${plan.revision}`} planKey={planKey} plan={plan} image={image} />, document.body)}
        {plan.open && plan.step === 'scale' && createPortal(<ScaleCalibration
          key={`${planId}:${plan.revision}`}
          sessionKey={planKey}
          plan={plan}
          image={image}
          onApply={patch => {
            applyReferenceScale(planKey, { ...patch, scaleSource: 'measured' })
            useReferencePlan.getState().update(planKey, { scaleDraft: null })
            openStep(planKey, 'detect')
          }}
          onCancel={() => useReferencePlan.getState().update(planKey, { scaleDraft: null, open: false })}
        />, document.body)}

        <Alignment planKey={planKey} plan={plan} />
        <SaveProject planKey={planKey} />
        <RemovePlan key={`remove:${planId}`} planKey={planKey} />
      </>}
      <DraftStatusLine planKey={planKey} />
      {plan && <DraftStorageNote />}
      <OtherDrafts planKey={planKey} canOpen={!plan} />
    </div>
  )
}
