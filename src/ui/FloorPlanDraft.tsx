import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, Check, Download, FolderOpen, Trash2 } from 'lucide-react'
import { currentLang, t } from '@/i18n'
import { checkPersistence, deleteOtherDraft, keepThisVersion, loadDraft, openOtherDraft, openStoredVersion, otherDrafts, retrySave, useDraftStatus, useDraftStorage, type OtherDraft } from '@/model/floorPlanDrafts'
import { useFloorPlanEditor } from '@/model/floorPlanEditor'
import { projectFile } from '@/model/floorPlanProject'
import { activeHomeId, useLayout } from '@/model/layoutStore'
import { referenceKey, useReferencePlan } from '@/model/referencePlan'
import { errorText } from '@/model/userError'

const button = 'flex min-h-10 min-w-0 items-center justify-center gap-2 rounded-lg border border-line px-2 font-semibold'

async function downloadProject(key: string) {
  const plan = useReferencePlan.getState().plans[key]
  if (!plan) return
  const url = URL.createObjectURL(await projectFile(plan, useFloorPlanEditor.getState().sessions[key]))
  const link = document.createElement('a')
  link.href = url
  link.download = `${plan.name.replace(/\.[a-z0-9]+$/i, '').replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'floor-plan'}.homescape.json`
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** Download of the whole project: image, scale and corrections */
export function SaveProject({ planKey }: { planKey: string }) {
  const [failed, setFailed] = useState(false)
  return <>
    <button type="button" data-save-project onClick={() => { setFailed(false); downloadProject(planKey).catch(() => setFailed(true)) }} className={`${button} w-full text-xs`}><Download size={14} />{t('Save project file')}</button>
    {failed && <p role="alert" className="text-[11px] text-miss">{t('The project file could not be made.')}</p>}
  </>
}

/** Whether this floor's plan is saved in this browser, and what to do when it is not */
export function DraftStatusLine({ planKey }: { planKey: string }) {
  const status = useDraftStatus(s => s.status[planKey])
  const hasPlan = useReferencePlan(s => Boolean(s.plans[planKey]))
  useEffect(() => loadDraft(planKey), [planKey])

  if (!status || status === 'ready' || (!hasPlan && (status === 'saving' || status === 'saved'))) return null
  if (status === 'loading') return <p data-draft-status={status} role="status" className="text-[11px] text-ink-3">{t('Opening the saved draft…')}</p>
  if (status === 'saving' || status === 'saved') {
    return <p data-draft-status={status} role="status" className="flex items-center gap-1 text-[11px] text-ink-3">
      {status === 'saved' && <Check size={13} className="text-ok" />}{status === 'saved' ? t('Saved in this browser') : t('Saving…')}
    </p>
  }
  const text = {
    unread: t('Drafts saved in this browser cannot be read right now. Nothing is being saved, so existing drafts are safe. Save a project file to keep your work.'),
    failed: t('This draft could not be saved in this browser; storage may be full or turned off. Save a project file to keep your work.'),
    conflict: t('There is another version of this draft, for example from another tab. Choose which one to use; the other stays under Other saved drafts.'),
    unreadable: t('The draft saved for this floor cannot be read. It has not been changed, and new work here is not saved until you choose to replace it.'),
    newer: t('The draft saved for this floor comes from a newer version of Homescape. It has not been changed, and new work here is not saved until you choose to replace it.'),
  }[status]
  return (
    <div data-draft-status={status} role="alert" className="grid gap-2 rounded-lg border border-warn/60 p-2 text-xs">
      <p className="flex gap-2"><AlertTriangle size={15} className="shrink-0 text-warn" /><span>{text}</span></p>
      {status === 'unread' && <button type="button" onClick={() => loadDraft(planKey, true)} className={button}>{t('Try again')}</button>}
      {status === 'failed' && <button type="button" onClick={() => retrySave(planKey)} className={button}>{t('Try again')}</button>}
      {status === 'conflict' && <>
        <button type="button" data-draft-keep onClick={() => void keepThisVersion(planKey)} className={button}>{t('Use the version shown here')}</button>
        <button type="button" data-draft-stored onClick={() => void openStoredVersion(planKey)} className={button}>{t('Open the saved version')}</button>
      </>}
      {(status === 'unreadable' || status === 'newer') && <button type="button" data-draft-keep onClick={() => void keepThisVersion(planKey)} className={button}>{t('Replace it and keep a copy')}</button>}
    </div>
  )
}

/** Where drafts are, and that the browser may delete them unless it promised not to */
export function DraftStorageNote() {
  const persistent = useDraftStorage(s => s.persistent)
  useEffect(() => { void checkPersistence() }, [])
  return (
    <p data-draft-persistent={String(persistent)} className="text-[11px] text-ink-3">
      {t('Drafts stay in this browser and are not synced. Undo steps are not saved.')}
      {persistent === false && ` ${t('The browser may delete drafts, for example when storage is low. Save a project file to keep your work safe.')}`}
    </p>
  )
}

/** Drafts of removed floors, removed floor plans and kept copies; only looked up when opened */
export function OtherDrafts({ planKey, canOpen }: { planKey: string; canOpen: boolean }) {
  // Not homesOf: it can return a new array every time, which a store selector must not do
  const homes = useLayout(s => s.homes)
  const homeId = useLayout(activeHomeId)
  const layout = useLayout(s => s.layout)
  const status = useDraftStatus(s => s.status[planKey])
  const [drafts, setDrafts] = useState<OtherDraft[]>([])
  const [armed, setArmed] = useState('')
  const [failed, setFailed] = useState('')
  const [version, setVersion] = useState(0)
  const floors = useMemo(() => new Set([
    ...(homes ?? []).flatMap(home => home.id === homeId ? [] : (home.layout?.levels ?? []).map(level => referenceKey(home.id, level.id))),
    ...(layout?.levels ?? []).map(level => referenceKey(homeId, level.id)),
    planKey,
  ]), [homes, homeId, layout, planKey])

  useEffect(() => {
    let cancelled = false
    otherDrafts(floors).then(found => { if (!cancelled) setDrafts(found) }, () => {})
    return () => { cancelled = true }
  }, [floors, status, version])

  if (!drafts.length) return null
  const act = (work: Promise<unknown>) => {
    setFailed('')
    setArmed('')
    work.catch((error: unknown) => setFailed(errorText(error, t('This draft could not be opened or deleted. Try again.')))).finally(() => setVersion(v => v + 1))
  }
  return (
    <details data-other-drafts={drafts.length} className="rounded-lg border border-line p-2 text-xs">
      <summary className="cursor-pointer font-semibold">{t('Other saved drafts')}: {drafts.length}</summary>
      <div className="mt-2 grid grid-cols-1 gap-2">
        {drafts.map(draft => <div key={draft.key} className="flex items-center gap-1">
          <span className="min-w-0 flex-1"><span className="block truncate">{draft.name}</span><span className="text-ink-3">{new Date(draft.updatedAt).toLocaleString(currentLang(), { dateStyle: 'medium', timeStyle: 'short' })}</span></span>
          {canOpen && <button type="button" data-draft-open title={t('Open on this floor')} aria-label={t('Open on this floor')} onClick={() => act(openOtherDraft(draft.key, planKey))} className="grid size-10 place-items-center rounded-lg border border-line"><FolderOpen size={15} /></button>}
          <button type="button" data-draft-delete title={t('Delete')} aria-label={t('Delete')} onClick={() => (armed === draft.key ? act(deleteOtherDraft(draft.key)) : setArmed(draft.key))}
            className={`grid min-h-10 min-w-10 place-items-center rounded-lg border px-1 ${armed === draft.key ? 'border-miss bg-miss text-white' : 'border-line text-ink-3'}`}>{armed === draft.key ? t('Delete?') : <Trash2 size={15} />}</button>
        </div>)}
        {!canOpen && <p className="text-ink-3">{t('To open one here, remove the current floor plan first. A copy of it is kept.')}</p>}
        {failed && <p role="alert" className="text-miss">{failed}</p>}
      </div>
    </details>
  )
}
