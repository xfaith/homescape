import { useCallback, useEffect, useRef, useState } from 'react'
import { t } from '@/i18n'
import { keepBeforeRemoving, placeProject, requestPersistence, useDraftStatus } from '@/model/floorPlanDrafts'
import { readProjectFile } from '@/model/floorPlanProject'
import { isSvg, svgImage } from '@/model/floorPlanSvg'
import { activeHomeId, activeLevel, useLayout } from '@/model/layoutStore'
import { referenceKey, useReferencePlan } from '@/model/referencePlan'
import { errorText, UserError } from '@/model/userError'
import type { PdfChoice } from './PdfPagePicker'
import { useView } from '@/scene/camera'
import { usePanel } from './panelState'
import { isField } from './useFloorPlanViewport'

/** A PDF starts with this, sometimes after some other bytes; the type of a file can be missing or wrong */
const isPdf = async (file: File) => new TextDecoder('latin1').decode(await file.slice(0, 1024).arrayBuffer()).includes('%PDF-')

export interface PlanUploadState {
  busy: boolean
  failed: string
  /** A file that would replace the current floor plan, until the user decides */
  waiting: File | null
  /** A PDF with several pages, until one of them is chosen */
  pdf: PdfChoice | null
  /** A file is being dragged over the window */
  dragging: boolean
  choose: (file: File) => void
  /** Opens a file that is made first, such as the sample; only for a floor without a plan */
  create: (make: () => Promise<File>) => void
  replace: () => void
  /** Drops the question or the error */
  cancel: () => void
}

/**
 * Opening an image or a saved project on a floor: chosen, pasted, dropped or made here. Replacing existing work asks first
 * and keeps a copy of it. Only files are taken, never links, so nothing is fetched from another site.
 */
export function usePlanUpload(planKey: string): PlanUploadState {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState('')
  const [waiting, setWaiting] = useState<File | null>(null)
  const [dragging, setDragging] = useState(false)
  const [pdf, setPdf] = useState<PdfChoice | null>(null)
  // A second file can arrive before the first one shows up in the state
  const running = useRef(false)
  const choosing = useRef<PdfChoice | null>(null)
  // Leaving the floor or the panel opens nothing, and closes the PDF
  const gone = useRef(false)
  useEffect(() => {
    gone.current = false
    return () => {
      gone.current = true
      choosing.current?.choose(null)
    }
  }, [])

  /** The chosen page of a PDF as an image; null when none was chosen */
  const pageOf = useCallback(async (file: File): Promise<File | null> => {
    const { openPdf } = await import('@/model/floorPlanPdf')
    const document = await openPdf(file)
    try {
      const page = document.pages === 1 ? 1 : gone.current ? null : await new Promise<number | null>(resolve => {
        choosing.current = { name: file.name, document, choose: resolve }
        setPdf(choosing.current)
      })
      choosing.current = null
      setPdf(null)
      if (page === null || gone.current) return null
      const name = file.name.replace(/\.pdf$/i, '')
      return await document.image(page, document.pages === 1 ? name : t('{name}, page {page}', { name, page }))
    } finally {
      document.close()
    }
  }, [])

  const open = useCallback(async (make: () => Promise<File>) => {
    if (running.current) return
    running.current = true
    setWaiting(null)
    setBusy(true)
    setFailed('')
    // Only once the new file was opened: a file that cannot be read changes nothing
    const keep = async () => {
      try {
        await keepBeforeRemoving(planKey)
      } catch (error) {
        console.warn(error)
        throw new UserError(t('A copy of the current floor plan could not be kept, so nothing was replaced. Save a project file, then remove the floor plan.'))
      }
    }
    try {
      const given = await make()
      const file = await isPdf(given) ? await pageOf(given) : await isSvg(given) ? await svgImage(given) : given
      if (!file) return
      if (file.type === 'application/json' || /\.json$/i.test(file.name)) {
        const project = await readProjectFile(file)
        await keep()
        placeProject(planKey, { ...project, plan: { ...project.plan, open: true } })
      } else {
        await useReferencePlan.getState().load(planKey, file, keep)
      }
      const layout = useLayout.getState()
      if (referenceKey(activeHomeId(layout), activeLevel(layout)?.id ?? '') === planKey) useView.getState().setPlan(true)
      void requestPersistence()
    } catch (error) {
      setFailed(errorText(error, t('This file could not be opened.')))
    } finally {
      running.current = false
      setBusy(false)
    }
  }, [planKey, pageOf])

  const choose = useCallback((file: File) => {
    if (running.current) return
    setFailed('')
    if (useReferencePlan.getState().plans[planKey]) setWaiting(file)
    else void open(async () => file)
  }, [planKey, open])

  // Paste and drop work anywhere in the window while the floor plan panel is there
  useEffect(() => {
    // Until the saved draft was read, an upload could end up in conflict with it
    const ready = () => !running.current && useDraftStatus.getState().status[planKey] !== 'loading'
    const take = (files: FileList) => {
      // The question or the error must be visible, also when the side panel is closed
      usePanel.getState().setOpen(true)
      if (files.length === 1) return choose(files[0])
      setWaiting(null)
      setFailed(t('Add one file at a time.'))
    }
    const paste = (event: ClipboardEvent) => {
      const data = event.clipboardData
      if (!data?.files.length || !ready()) return
      // Office programs add a picture to copied text: in a text field the text is meant
      if (isField(event.target) && data.types.includes('text/plain')) return
      event.preventDefault()
      take(data.files)
    }
    const hasFiles = (event: DragEvent) => Boolean(event.dataTransfer?.types.includes('Files'))
    const over = (event: DragEvent) => {
      if (!hasFiles(event)) return
      // Always, or the browser would leave Homescape to show the file
      event.preventDefault()
      event.dataTransfer!.dropEffect = ready() ? 'copy' : 'none'
      setDragging(ready())
    }
    const leave = (event: DragEvent) => { if (!event.relatedTarget) setDragging(false) }
    const drop = (event: DragEvent) => {
      setDragging(false)
      if (!hasFiles(event)) return
      event.preventDefault()
      const files = event.dataTransfer!.files
      if (ready() && files.length) take(files)
    }
    window.addEventListener('paste', paste)
    window.addEventListener('dragover', over)
    window.addEventListener('dragleave', leave)
    window.addEventListener('drop', drop)
    return () => {
      window.removeEventListener('paste', paste)
      window.removeEventListener('dragover', over)
      window.removeEventListener('dragleave', leave)
      window.removeEventListener('drop', drop)
    }
  }, [planKey, choose])

  return {
    busy, failed, waiting, pdf, dragging, choose,
    create: make => { if (!useReferencePlan.getState().plans[planKey]) void open(make) },
    replace: () => { if (waiting) void open(async () => waiting) },
    cancel: () => {
      setWaiting(null)
      setFailed('')
    },
  }
}
