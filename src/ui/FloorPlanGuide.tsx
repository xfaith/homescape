import { AlertTriangle, Check, Layers } from 'lucide-react'
import { msg, t } from '@/i18n'
import { moveToFloor } from '@/model/floorPlanDrafts'
import { useFloorPlanEditor } from '@/model/floorPlanEditor'
import { GUIDE_STEPS, stepStates } from '@/model/floorPlanGuide'
import { activeHomeId, useLayout } from '@/model/layoutStore'
import { referenceKey, useReferencePlan, type GuideStep } from '@/model/referencePlan'
import { openStep, useFloorEmpty } from './useFloorPlanGuide'

const STEP_LABEL: Record<GuideStep, string> = {
  image: msg('Image'),
  scale: msg('Scale'),
  detect: msg('Detect'),
  review: msg('Review'),
}

/** The four steps. Any step that can be opened can be gone back to; unfinished work in the others stays. */
export function GuideSteps({ planKey }: { planKey: string }) {
  const plan = useReferencePlan(s => s.plans[planKey])
  const session = useFloorPlanEditor(s => s.sessions[planKey])
  const empty = useFloorEmpty()
  if (!plan) return null
  const states = stepStates(plan, session, empty)
  return (
    <ol className="grid grid-cols-4 gap-1" aria-label={t('Floor plan steps')}>
      {GUIDE_STEPS.map((step, index) => {
        const state = states[step]
        const current = plan.step === step
        return <li key={step} className="min-w-0">
          <button type="button" data-guide-step={step} data-state={state} aria-current={current ? 'step' : undefined} disabled={state === 'blocked'}
            title={state === 'blocked' ? t('Finish the earlier steps first.') : state === 'attention' ? t('This step needs your attention.') : t(STEP_LABEL[step])}
            onClick={() => openStep(planKey, step)}
            className={`flex min-h-11 w-full flex-col items-center justify-center gap-0.5 rounded-lg border px-1 text-[11px] disabled:opacity-40 ${current ? 'border-brand bg-brand-50 font-semibold text-brand' : 'border-line text-ink-2'}`}>
            {state === 'done' ? <Check size={14} className="text-ok" /> : state === 'attention' ? <AlertTriangle size={14} className="text-warn" /> : <span className="font-mono leading-[14px]">{index + 1}</span>}
            <span className="max-w-full truncate">{t(STEP_LABEL[step])}</span>
          </button>
        </li>
      })}
    </ol>
  )
}

/** A plan is generated into an empty floor only: say so at the first step and offer a new floor */
export function FloorCheck({ planKey }: { planKey: string }) {
  const empty = useFloorEmpty()
  if (empty) return null
  const addFloor = () => {
    const layout = useLayout.getState()
    const id = layout.addLevel()
    if (id) moveToFloor(planKey, referenceKey(activeHomeId(useLayout.getState()), id))
  }
  return (
    <div data-floor-check className="grid gap-2 rounded-lg border border-warn/60 p-2 text-xs">
      <p className="text-ink-2">{t('This floor already has rooms or items. To protect them, a floor plan can only be generated into an empty floor.')}</p>
      <button type="button" data-add-floor onClick={addFloor} className="flex min-h-10 items-center justify-center gap-2 rounded-lg border border-line px-2 font-semibold"><Layers size={14} />{t('Use a new floor')}</button>
    </div>
  )
}
