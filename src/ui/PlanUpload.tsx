import { createPortal } from 'react-dom'
import { ImagePlus, Sparkles, X } from 'lucide-react'
import { t } from '@/i18n'
import { samplePlanFile } from '@/model/floorPlanSample'
import { useUnits } from '@/model/units'
import { useNight } from '@/scene/useNight'
import type { PlanUploadState } from './usePlanUpload'

const secondary = 'min-h-10 w-full rounded-lg border border-line px-3 text-[12px]'

/** File field for an image or a saved project */
export function PlanUpload({ upload }: { upload: PlanUploadState }) {
  return (
    <div className="grid grid-cols-1 gap-2">
      {/* No HEIC: without it, Safari on iPhones and iPads turns photos into JPEG by itself. A HEIC file can still be dropped or pasted. */}
      <input
        type="file"
        accept="image/png,image/jpeg,image/webp,image/avif,image/svg+xml,application/pdf,.png,.jpg,.jpeg,.webp,.avif,.svg,.pdf,.json,application/json"
        disabled={upload.busy}
        aria-label={t('Upload reference image')}
        className="w-full cursor-pointer rounded-lg border border-line p-2 text-xs file:mr-3 file:min-h-9 file:cursor-pointer file:rounded-lg file:border-0 file:bg-brand file:px-4 file:font-medium file:text-white"
        onChange={event => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (file) upload.choose(file)
        }}
      />
      <p className="text-[11px] text-ink-3">
        {upload.busy ? <span role="status" data-upload-busy>{t('Opening the file…')}</span> : t('PNG, JPEG, WebP, AVIF or SVG image, PDF, or a saved project file')}
        <span className="block pointer-coarse:hidden">{t('You can also paste an image or drop a file anywhere in this window.')}</span>
      </p>
    </div>
  )
}

/** The question before a floor plan is replaced, and why a file could not be opened */
export function PlanUploadMessages({ upload }: { upload: PlanUploadState }) {
  const { waiting, failed } = upload
  return <>
    {waiting && <div data-replace-plan role="alert" className="grid gap-2 rounded-lg border border-warn/60 bg-card p-2 text-xs">
      <p className="wrap-anywhere">{t('Replace the current floor plan with {name}? A copy of it stays under Other saved drafts.', { name: waiting.name })}</p>
      <div className="grid grid-cols-2 gap-2">
        <button type="button" onClick={upload.cancel} className={secondary}>{t('Cancel')}</button>
        <button type="button" data-replace-confirm onClick={upload.replace} className={secondary}>{t('Replace')}</button>
      </div>
    </div>}
    {failed && <div role="alert" className="flex items-start gap-2 text-[11px] text-miss">
      <p data-upload-error className="min-w-0 flex-1 wrap-anywhere">{failed}</p>
      <button type="button" title={t('Close')} aria-label={t('Close')} onClick={upload.cancel} className="grid size-9 shrink-0 place-items-center rounded-lg border border-line text-ink-3"><X size={14} /></button>
    </div>}
  </>
}

/** Over everything while a file is dragged into the window */
export function PlanDropZone({ hasPlan }: { hasPlan: boolean }) {
  const night = useNight()
  return createPortal(
    <div data-plan-drop data-night={night} className="pointer-events-none fixed inset-0 z-[80] grid place-items-center bg-ground/80 p-6 text-ink">
      <div className="grid max-w-md justify-items-center gap-2 rounded-2xl border-2 border-dashed border-brand bg-card p-8 text-center shadow-xl">
        <ImagePlus size={30} className="text-brand" />
        <strong className="text-base">{t('Drop the floor plan here')}</strong>
        {hasPlan && <span className="text-xs text-ink-3">{t('You will be asked before the current floor plan is replaced.')}</span>}
      </div>
    </div>,
    document.body,
  )
}

/** For a floor without a plan: how the import works, and a plan to try it with */
export function PlanIntro({ upload }: { upload: PlanUploadState }) {
  const units = useUnits()
  const steps = [
    [t('Image'), t('Crop to one floor, turn it upright, and straighten angled photos.')],
    [t('Scale'), t('Measure at least one labeled length. Measuring one in each direction is better.')],
    [t('Detect'), t('Homescape compares several plan types. Choose the result that fits best.')],
    [t('Review'), t('Correct walls, doors and windows, name the rooms, then generate the floor.')],
  ]
  return <>
    <button type="button" data-sample-plan disabled={upload.busy} onClick={() => upload.create(() => samplePlanFile(units))} className={`${secondary} flex items-center justify-center gap-2 font-semibold disabled:opacity-40`}>
      <Sparkles size={14} className="shrink-0 text-brand" />{t('Try it with a sample plan')}
    </button>
    <details data-plan-help className="rounded-lg border border-line p-2 text-xs">
      <summary className="cursor-pointer font-semibold text-ink-2">{t('How it works')}</summary>
      <ol className="mt-2 grid grid-cols-1 gap-2">
        {steps.map(([title, text], index) => <li key={title} className="flex gap-2">
          <span aria-hidden="true" className="grid size-5 shrink-0 place-items-center rounded-full bg-brand-50 font-semibold text-brand">{index + 1}</span>
          <span className="min-w-0"><strong className="block">{title}</strong><span className="text-ink-3">{text}</span></span>
        </li>)}
      </ol>
      <p className="mt-2 text-ink-2">{t('Straight scans or exports with clear walls work best. Each floor should be at least 1000 pixels wide.')}</p>
      <p className="mt-2 text-ink-3">{t('The image is processed in this browser and is not uploaded anywhere.')}</p>
    </details>
  </>
}
