import type { ReactNode } from 'react'
import { Pipette, Sparkles } from 'lucide-react'
import { msg, t, tn } from '@/i18n'
import { DETECTION_PRESETS, type DetectionOptions, type DetectionPreset } from '@/model/floorPlanDetection'
import type { FloorPlanEditorSession } from '@/model/floorPlanEditor'
import { imageOptions, outdatedReasons, sameOptions, tuneFurniture, tuneGaps, tuneWalls, TUNING_STEPS, tuningOf, type OutdatedReason } from '@/model/floorPlanGuide'
import type { OpeningCandidateCounts } from '@/model/floorPlanImport'
import { imageBackground } from '@/model/floorPlanPolarity'
import type { ReferencePlan } from '@/model/referencePlan'
import { FloorPlanAdvanced } from './FloorPlanAdvanced'
import { PRESET_LABEL } from './floorPlanLabels'

const OUTDATED: Record<OutdatedReason, string> = {
  image: msg('The image changed. Detect rooms again; your corrections will be used.'),
  scale: msg('The scale changed. Detect rooms again so wall and door sizes use it; your corrections will be used.'),
  settings: msg('The settings changed. Detect rooms again to use them; your corrections will be used.'),
}

/** A small drawing of each kind of plan: the names alone are hard to tell apart */
function PlanTypeIcon({ type }: { type: DetectionPreset }) {
  const walls = 'M6 5H58V39H6ZM32 5V16M32 24V39M32 24H58'
  const drawing: Record<DetectionPreset, ReactNode> = {
    detailed: <><path d={walls} stroke="#111" strokeWidth={3} /><path d="M6 16a10 10 0 0 1 10-10M12 30h12v5H12ZM38 10h14v7H38ZM40 30h5v5h-5ZM48 30h5v5h-5Z" stroke="#555" strokeWidth={0.8} /></>,
    simple: <path d={walls} stroke="#111" strokeWidth={4} />,
    colored: <><path d="M6 5H32V39H6Z" fill="#f7d9a8" /><path d="M32 5H58V24H32Z" fill="#b5dcef" /><path d="M32 24H58V39H32Z" fill="#c6e6b8" /><path d={walls} stroke="#333" strokeWidth={3} /></>,
    blueprint: <><path d={walls} stroke="#1d4ed8" strokeWidth={2.5} /><path d="M6 42H58M6 40.5v3M58 40.5v3M61 5V39" stroke="#1d4ed8" strokeWidth={0.8} /></>,
    hatched: <><path d={walls} stroke="#111" strokeWidth={5} /><path d={walls} stroke="#fff" strokeWidth={3.4} /><path d={walls} stroke="#111" strokeWidth={3.4} strokeDasharray="0.8 1.6" /></>,
    outlined: <><path d={walls} stroke="#111" strokeWidth={5} /><path d={walls} stroke="#fff" strokeWidth={3.2} /></>,
    furnished: <><path d="M6 5H58V39H6Z" fill="#d8b98c" /><path d="M6 12H58M6 19H58M6 26H58M6 33H58" stroke="#c4a272" strokeWidth={0.8} /><rect x={11} y={10} width={14} height={9} rx={2} fill="#6f88b5" /><circle cx={45} cy={14} r={5} fill="#8a5a36" /><rect x={38} y={29} width={15} height={7} rx={1} fill="#f3efe8" /><path d={walls} stroke="#444" strokeWidth={3} /></>,
  }
  return <svg viewBox="0 0 64 45" aria-hidden="true" fill="none" className="w-full rounded bg-white">{drawing[type]}</svg>
}

function StepSlider({ id, label, less, more, value, onChange }: { id: string; label: string; less: string; more: string; value: number; onChange: (value: number) => void }) {
  return (
    <label className="grid gap-1">
      <span className="font-semibold text-ink-2">{label}</span>
      <input data-tuning={id} type="range" min={-TUNING_STEPS} max={TUNING_STEPS} step={1} value={value} onChange={event => onChange(Number(event.target.value))} />
      <span className="flex justify-between gap-2 text-[11px] text-ink-3"><span>{less}</span><span className="text-right">{more}</span></span>
    </label>
  )
}

interface Props {
  plan: ReferencePlan
  session: FloorPlanEditorSession
  counts: OpeningCandidateCounts | null
  busy: boolean
  error: string
  /** Results to choose between, instead of the settings */
  choices: ReactNode
  /** The next click on the plan picks the wall color */
  picking: boolean
  onPicking: (picking: boolean) => void
  onChange: (patch: Partial<FloorPlanEditorSession>) => void
  onDetect: (fresh: boolean) => void
  onCancel: () => void
  onReview: () => void
}

export function FloorPlanDetectStep({ plan, session, counts, busy, error, choices, picking, onPicking, onChange, onDetect, onCancel, onReview }: Props) {
  const { preset, autoType, options, rooms, edits, excluded, skipped, lost, roomEdits } = session
  const tuning = tuningOf(preset, options)
  const outdated = outdatedReasons(plan, session)
  const corrected = edits.length > 0 || roomEdits || excluded.length > 0
  const setOptions = (next: DetectionOptions) => onChange({ options: next })
  const ready = Boolean(rooms?.length && session.wallMask)
  const lightWalls = imageBackground(plan.image).dark
  const { wallColor, wallHex } = options
  const presetOptions = (value: DetectionPreset): DetectionOptions => ({ ...DETECTION_PRESETS[value], ...imageOptions(options) })

  // The question comes first and alone; the settings are back after the answer
  if (choices) return <div data-step-panel="detect">{choices}</div>

  return (
    <div data-step-panel="detect" className="grid grid-cols-1 gap-3 text-xs">
      <fieldset className="grid grid-cols-1 gap-2">
        <legend className="mb-1 font-semibold text-ink-2">{t('Floor plan type')}</legend>
        <button type="button" data-plan-auto aria-pressed={autoType} onClick={() => onChange({ autoType: true })}
          className={`flex min-h-11 min-w-0 items-center gap-2 rounded-lg border px-2 py-1.5 text-left ${autoType ? 'border-brand bg-brand-50 text-brand' : 'border-line text-ink-2'}`}>
          <Sparkles size={16} className="shrink-0" />
          <span className="min-w-0"><span className="block font-semibold">{t('Automatic')}</span><span className="block text-[11px]">{t('Compares all types and lets you choose the best result')}</span></span>
        </button>
        {/* Only changes the settings: the current result stays until a new detection succeeds */}
        <div className="grid grid-cols-3 gap-1.5">
          {(Object.keys(PRESET_LABEL) as DetectionPreset[]).map(value => (
            <button key={value} type="button" data-plan-type={value} aria-pressed={!autoType && preset === value} onClick={() => onChange({ autoType: false, preset: value, options: presetOptions(value) })}
              className={`grid min-w-0 content-start gap-1 rounded-lg border p-1.5 text-center text-[11px] leading-tight ${!autoType && preset === value ? 'border-brand bg-brand-50 font-semibold text-brand' : 'border-line text-ink-2'}`}>
              <PlanTypeIcon type={value} />
              <span className="break-words">{t(PRESET_LABEL[value])}</span>
            </button>
          ))}
        </div>
      </fieldset>
      {!autoType && (preset === 'furnished' || preset === 'hatched') && <p className="text-warn">{t('This floor plan type may require manual corrections.')}</p>}

      <div className="grid gap-1">
        <span className="font-semibold text-ink-2">{t('Wall color')}</span>
        <div role="group" aria-label={t('Wall color')} className="flex gap-1 rounded-lg border border-line bg-surface p-1">
          {([undefined, 'dark', 'light'] as const).map(value => (
            <button key={value ?? 'auto'} type="button" data-wall-color={value ?? 'auto'} aria-pressed={!wallHex && wallColor === value}
              onClick={() => {
                onPicking(false)
                const { wallColor: _previous, wallHex: _picked, ...rest } = options
                setOptions(value ? { ...rest, wallColor: value } : rest)
              }}
              className={`min-h-9 min-w-0 flex-1 truncate rounded px-1 ${!wallHex && wallColor === value ? 'bg-brand text-white' : 'text-ink-2'}`}>
              {value === 'dark' ? t('Dark walls') : value === 'light' ? t('Light walls') : t('Automatic')}
            </button>
          ))}
        </div>
        <button type="button" data-wall-pick={wallHex ?? ''} aria-pressed={picking} disabled={busy} onClick={() => onPicking(!picking)}
          className={`flex min-h-9 min-w-0 items-center gap-2 rounded-lg border px-2 text-left disabled:opacity-40 ${picking || wallHex ? 'border-brand bg-brand-50 text-brand' : 'border-line text-ink-2'}`}>
          {wallHex && !picking ? <i aria-hidden="true" className="size-5 shrink-0 rounded border border-line" style={{ background: wallHex }} /> : <Pipette size={15} className="shrink-0" />}
          <span className="min-w-0">{picking ? t('Click a wall to use its color.') : wallHex ? t('Using the color picked from the plan') : t('Pick wall color from the plan')}</span>
        </button>
        {!wallHex && <span className="text-[11px] text-ink-3">{t('Helps with gray or colored walls, especially next to darker furniture.')}</span>}
        {!wallColor && !wallHex && <span data-wall-color-found={lightWalls ? 'light' : 'dark'} className="text-[11px] text-ink-3">{lightWalls ? t('Found: light walls on a dark background') : t('Found: dark walls on a light background')}</span>}
      </div>

      {/* These are steps around a plan type, so there is nothing to adjust before one is chosen */}
      {!autoType && <>
      <StepSlider id="walls" label={t('Walls')} less={t('Too many walls found')} more={t('Walls are missing')} value={tuning.walls} onChange={step => setOptions(tuneWalls(preset, options, step))} />
      <StepSlider id="gaps" label={t('Gaps in walls')} less={t('Separate rooms are closed off wrongly')} more={t('Rooms run into each other')} value={tuning.gaps} onChange={step => setOptions(tuneGaps(preset, options, step))} />
      <label className="flex items-center gap-2">
        <input data-tuning="furniture" type="checkbox" checked={tuning.furniture} onChange={event => setOptions(tuneFurniture(options, event.target.checked))} />
        {t('Ignore furniture')}
      </label>

      <details className="rounded-lg border border-line p-2">
        <summary className="cursor-pointer font-semibold">{t('Advanced detection settings')}</summary>
        <div className="mt-3 grid grid-cols-1 gap-3">
          <FloorPlanAdvanced preset={preset} options={options} onChange={change => setOptions(change(options))} />
          <button type="button" disabled={sameOptions(options, presetOptions(preset))} onClick={() => setOptions(presetOptions(preset))} className="min-h-9 rounded-lg border border-line px-2 disabled:opacity-40">{t('Reset preset settings')}</button>
        </div>
      </details>
      </>}

      {outdated.map(reason => <p key={reason} data-outdated={reason} role="status" className="rounded-lg border border-warn/60 p-2 text-ink-2">{t(OUTDATED[reason])}</p>)}
      <button type="button" data-detect disabled={busy} onClick={() => onDetect(false)}
        className={`min-h-10 w-full rounded-lg px-3 text-sm font-semibold disabled:opacity-60 ${ready && !outdated.length ? 'border border-line' : 'bg-brand text-white'}`}>
        {busy ? t('Detecting rooms…') : autoType ? t('Compare plan types') : t('Detect rooms')}
      </button>
      {busy && <button type="button" data-detect-cancel onClick={onCancel} className="min-h-9 rounded-lg border border-line px-2">{t('Cancel')}</button>}
      {error && <p role="alert" data-detect-error className="text-miss">{error}</p>}
      {corrected && <>
        <p className="text-ink-3">{t('Painted corrections, room names, types, merges and exclusions are kept when you detect again. Undo brings back the previous result.')}</p>
        <button type="button" data-detect-fresh disabled={busy} onClick={() => onDetect(true)} className="min-h-9 rounded-lg border border-line px-2 disabled:opacity-60">{t('Detect without my corrections')}</button>
      </>}

      {rooms !== null && <div data-detect-result className="grid gap-1 rounded-lg border border-line p-2">
        <p className="font-semibold">{tn(rooms.length, '{count} room detected', '{count} rooms detected')}</p>
        <p data-area-hint>{t('Is a room missing? Click that place on the plan to see why.')}</p>
        {!rooms.length && <p className="text-ink-3">{t('No enclosed rooms detected. Adjust detection settings and try again.')}</p>}
        {counts && <p className="text-ink-3"><span>{t('Detected opening candidates:')}</span> {tn(counts.doors, '{count} door', '{count} doors')} · {tn(counts.windows, '{count} window', '{count} windows')} · {tn(counts.wallOpenings, '{count} doorless opening', '{count} doorless openings')}</p>}
        {skipped.length > 0 && <p className="text-warn">{tn(skipped.length, '{count} enclosed region was left out as too small, narrow or irregular. Lower Minimum room area, or split it with a Virtual boundary.', '{count} enclosed regions were left out as too small, narrow or irregular. Lower Minimum room area, or split them with a Virtual boundary.')}</p>}
        {lost.length > 0 && <p data-lost-names className="text-warn">{t('These rooms were not found again: {names}. Undo brings them back.', { names: lost.join(', ') })}</p>}
      </div>}
      {ready && <button type="button" data-continue-review onClick={onReview} className="min-h-10 w-full rounded-lg bg-brand px-3 text-sm font-semibold text-white">{t('Continue to review')}</button>}
    </div>
  )
}
