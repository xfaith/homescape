import { useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { LengthField, UnitPicker } from './LengthField'
import { ScaleCalibration } from './ScaleCalibration'
import { FloorPlanDetection } from './FloorPlanDetection'
import { t, tn } from '@/i18n'

import {
  activeHomeId,
  activeLevel,
  useLayout,
} from '@/model/layoutStore'

import {
  MAX_REFERENCE_WIDTH,
  MIN_REFERENCE_WIDTH,
  referenceKey,
  useReferencePlan,
  type ReferencePlan,
} from '@/model/referencePlan'
import { applyReferenceScale } from '@/model/floorPlanCalibration'
import { formatLength, useUnits } from '@/model/units'

import { useView } from '@/scene/camera'
import { useFloorPlanEditor } from '@/model/floorPlanEditor'

/** Reference images can be moved this far from the center (m) */
const MAX_OFFSET = 200

function scaleText(plan: ReferencePlan) {
  switch (plan.scaleSource) {
    case 'none': return t('Scale not set')
    case 'estimated': return t('Estimated scale')
    case 'typed': return t('Scale from the typed width')
    case 'measured': return tn(plan.measurements.length, 'Scale from {count} measurement', 'Scale from {count} measurements')
  }
}

export function ReferencePlanControls() {
  const units = useUnits()
  const homeId = useLayout(activeHomeId)

  const levelId = useLayout(
    (s) => activeLevel(s)?.id,
  )

  const key = levelId
    ? referenceKey(homeId, levelId)
    : ''

  const plan = useReferencePlan(
    (s) => s.plans[key],
  )

  const load = useReferencePlan((s) => s.load)
  const update = useReferencePlan((s) => s.update)
  const remove = useReferencePlan((s) => s.remove)

  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState('')
  // Kept per image: another floor, home or image never opens with them
  const [calibratingId, setCalibratingId] = useState('')
  const [detectingId, setDetectingId] = useState('')
  const planId = plan ? `${key}:${plan.id}` : ''
  const calibrating = planId !== '' && calibratingId === planId
  const detecting = planId !== '' && detectingId === planId
  const planImage = plan?.image
  const image = useMemo(() => planImage?.toDataURL('image/png') ?? '', [planImage])
  const savedDetection = useFloorPlanEditor((s) => Boolean(s.sessions[key]))

  if (!levelId) return null

  return (
    <div className="grid gap-3 rounded-xl border border-line p-3">

      <span className="text-[13px] font-semibold text-ink">
        {t('Reference floor plan')}
      </span>

      <p className="text-[11px] text-ink-3">
        {t('Upload a floor plan image and trace your rooms over it.')}
      </p>

      {/* A different image would discard the lines being drawn */}
      {!calibrating && <input
        type="file"
        accept="image/png,image/jpeg"
        disabled={busy}
        aria-label={t('Upload reference image')}
        className="w-full cursor-pointer rounded-lg border border-line p-2 text-xs
        file:mr-3 file:cursor-pointer file:rounded-lg file:border-0
        file:bg-indigo-600 file:px-4 file:py-2
        file:font-medium file:text-white
        hover:file:bg-indigo-500"
        onChange={async (e) => {
          const file = e.target.files?.[0]

          e.target.value = ''

          if (!file) return

          setBusy(true)
          setFailed('')

          try {
            await load(key, file)
            const current = useLayout.getState()

            if (
              activeLevel(current)?.id === levelId &&
              activeHomeId(current) === homeId
            ) {
              useView.getState().setPlan(true)
            }
          } catch (error) {
            setFailed(error instanceof Error && error.message ? error.message : t('Unable to load reference image. Use PNG or JPEG under 10 MB.'))
          } finally {
            setBusy(false)
          }
        }}
      />}

      {failed && (
        <p className="text-[11px] text-red-500">
          {failed}
        </p>
      )}

      {plan && (
        <>
          <p className="truncate text-[11px] text-ink-3">
            {plan.name}
          </p>

          {calibrating ? <p className="text-[12px] text-ink-2">{t('Set the scale on the large plan, then apply or cancel there.')}</p> : <>
            <div data-scale-source={plan.scaleSource} className={`grid grid-cols-1 gap-3 rounded-lg border p-2 ${plan.scaleSource === 'none' ? 'border-orange-400/60' : 'border-line'}`}>
              <div className="grid gap-1 text-[12px]">
                <span className={`font-semibold ${plan.scaleSource === 'none' || plan.scaleSource === 'estimated' ? 'text-orange-500' : 'text-ink'}`}>{scaleText(plan)}</span>
                {(plan.scaleSource === 'none' || plan.scaleSource === 'estimated') && <span className="text-ink-3">{t('Room sizes and the detection of walls, doors and windows depend on the scale.')}</span>}
              </div>
              <button type="button" onClick={() => setCalibratingId(planId)}
                className={`min-h-10 w-full rounded-lg px-3 text-sm font-medium ${plan.scaleSource === 'none' ? 'bg-indigo-600 text-white hover:bg-indigo-500' : 'border border-line'}`}>
                {t('Calibrate scale')}
              </button>
              {plan.scaleSource === 'none' && <button type="button" data-scale-estimate onClick={() => applyReferenceScale(key, { width: plan.width, scaleSource: 'estimated' })}
                className="min-h-10 w-full rounded-lg border border-line px-3 text-[12px]">
                {t('Use estimated scale ({width} wide)', { width: formatLength(plan.width, units) })}
              </button>}
              {/* Applied on Enter or when leaving the field: typing "12" must not pass through 1 */}
              <LengthField key={planId} id="reference-width" label={t('Reference width')} value={plan.width} min={MIN_REFERENCE_WIDTH} max={MAX_REFERENCE_WIDTH}
                onCommit={width => applyReferenceScale(key, { width, scaleSource: 'typed' })} />
              <UnitPicker />
            </div>
            {!detecting && !savedDetection && <>
              <button type="button" disabled={plan.scaleSource === 'none'} onClick={() => setDetectingId(planId)}
                className="w-full rounded-lg bg-indigo-600 px-3 py-2.5 text-sm font-medium text-white hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-40">
                {t('Automatic room detection')}
              </button>
              {plan.scaleSource === 'none' && <p className="text-[11px] text-ink-3">{t('Calibrate the scale or choose the estimated one first.')}</p>}
            </>}
          </>}

          {calibrating && createPortal(<ScaleCalibration
            key={planId}
            sessionKey={key}
            plan={plan}
            image={image}
            onApply={patch => {
              applyReferenceScale(key, { ...patch, scaleSource: 'measured' })
              setCalibratingId('')
            }}
            onCancel={() => setCalibratingId('')}
          />, document.body)}

          {/* Hidden, not unmounted, while calibrating: cancelling must not lose a reviewed preview */}
          {plan.scaleSource !== 'none' && (detecting || savedDetection) && <div className={calibrating ? 'hidden' : undefined}>
            <FloorPlanDetection
              key={`${planId}:${plan.width}:${plan.aspect}`}
              sessionKey={key}
              plan={plan}
              image={image}
              suspended={calibrating}
              onClose={() => setDetectingId('')}
            />
          </div>}

          {!calibrating && <>
          {/* Opacity */}

          <label className="grid gap-1.5">
            <span className="flex justify-between text-[12px] font-semibold text-ink-2">
              {t('Opacity')}

              <span className="font-mono">
                {Math.round(plan.opacity * 100)}%
              </span>
            </span>

            <input
              type="range"
              min={0.1}
              max={1}
              step={0.05}
              value={plan.opacity}
              onChange={(e) =>
                update(key, {
                  opacity: Number(e.target.value),
                })
              }
            />
          </label>

          {/* Position */}

          <div className="grid grid-cols-2 gap-2">
            <LengthField key={`x:${planId}`} signed label="X" value={plan.x} max={MAX_OFFSET} onCommit={x => update(key, { x })} />
            <LengthField key={`z:${planId}`} signed label="Z" value={plan.z} max={MAX_OFFSET} onCommit={z => update(key, { z })} />
          </div>

          {/* Rotation */}

          <label className="grid gap-1.5">
            <span className="flex justify-between text-[12px] font-semibold text-ink-2">
              {t('Rotation')}

              <span className="font-mono">
                {plan.rotation}°
              </span>
            </span>

            <input
              type="range"
              min={0}
              max={360}
              step={1}
              value={plan.rotation}
              onChange={(e) =>
                update(key, {
                  rotation: Number(e.target.value),
                })
              }
            />
          </label>

          {/* Visibility and removal */}

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              className="rounded-lg bg-surface-2 px-2 py-2 text-[12px] font-semibold"
              onClick={() => {
                update(key, {
                  visible: !plan.visible,
                })

                if (!plan.visible) {
                  useView.getState().setPlan(true)
                }
              }}
            >
              {plan.visible ? t('Hide') : t('Show')}
            </button>

            <button
              type="button"
              className="rounded-lg bg-red-500/10 px-2 py-2 text-[12px] font-semibold text-red-500"
              onClick={() => {
                useFloorPlanEditor.getState().remove(key)
                remove(key)
              }}
            >
              {t('Remove reference')}
            </button>
          </div>

          <p className="text-[11px] text-ink-3">
            {t('Reference images are temporary and are not saved with your home.')}
          </p>
          </>}
        </>
      )}
    </div>
  )
}
