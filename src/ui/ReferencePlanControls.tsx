import { useState } from 'react'
import { ReferencePlanCalibration } from './ReferencePlanCalibration'
import { FloorPlanDetection } from './FloorPlanDetection'
import { t } from '@/i18n'

import {
  activeHomeId,
  activeLevel,
  useLayout,
} from '@/model/layoutStore'

import {
  referenceKey,
  useReferencePlan,
} from '@/model/referencePlan'

import { useView } from '@/scene/camera'
import { useFloorPlanEditor } from '@/model/floorPlanEditor'

export function ReferencePlanControls() {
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
  const [calibrating, setCalibrating] = useState(false)
  const [detecting, setDetecting] = useState(false)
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

      <input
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
            // A replacement image has a different normalized coordinate frame.
            // Discard its old temporary corrections only after decoding succeeds.
            useFloorPlanEditor.getState().remove(key)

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
      />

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

          {/* Physical image width */}

          <label className="grid gap-1.5">
            <span className="text-[12px] font-semibold text-ink-2">
              {t('Reference width')} (m)
            </span>

            <input
              type="number"
              min={0.5}
              max={100}
              step={0.1}
              value={plan.width}
              className="rounded-lg border border-line bg-surface px-3 py-2"
              onChange={(e) => {
                const width = e.target.valueAsNumber

                if (Number.isFinite(width)) {
                  update(key, {
                    width: Math.min(
                      100,
                      Math.max(0.5, width),
                    ),
                  })
                }
              }}
            />
          </label>
 {!calibrating && (
  <button
    type="button"
    onClick={() => setCalibrating(true)}
    className="w-full rounded-lg bg-indigo-600 px-3 py-2.5
      text-sm font-medium text-white transition-colors
      hover:bg-indigo-500"
  >
    {t('Calibrate scale')}
  </button>
)}

{calibrating && (
  <ReferencePlanCalibration
    key={`${key}:${plan.name}`}
    plan={plan}
    onApply={(width) => {
      update(key, { width })
      setCalibrating(false)
    }}
    onCancel={() => setCalibrating(false)}
  />
)}
{!detecting && !savedDetection && !calibrating && (
  <button
    type="button"
    onClick={() => setDetecting(true)}
    className="w-full rounded-lg bg-indigo-600 px-3 py-2.5
      text-sm font-medium text-white hover:bg-indigo-500"
  >
    {t('Automatic room detection')}
  </button>
)}

{(detecting || savedDetection) && (
  <FloorPlanDetection
    key={`${key}:${plan.name}:${plan.width}`}
    sessionKey={key}
    plan={plan}
    onClose={() => setDetecting(false)}
  />
)}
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
            <label className="grid gap-1.5">
              <span className="text-[12px] text-ink-2">
                X (m)
              </span>

              <input
                type="number"
                step={0.25}
                value={plan.x}
                className="min-w-0 rounded-lg border border-line bg-surface px-2 py-2"
                onChange={(e) => {
                  const x = e.target.valueAsNumber

                  if (Number.isFinite(x)) {
                    update(key, {
                      x: Math.max(-200, Math.min(200, x)),
                    })
                  }
                }}
              />
            </label>

            <label className="grid gap-1.5">
              <span className="text-[12px] text-ink-2">
                Z (m)
              </span>

              <input
                type="number"
                step={0.25}
                value={plan.z}
                className="min-w-0 rounded-lg border border-line bg-surface px-2 py-2"
                onChange={(e) => {
                  const z = e.target.valueAsNumber

                  if (Number.isFinite(z)) {
                    update(key, {
                      z: Math.max(-200, Math.min(200, z)),
                    })
                  }
                }}
              />
            </label>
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
        </>
      )}
    </div>
  )
}
