import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronLeft, ChevronRight, FileWarning, X } from 'lucide-react'
import { t } from '@/i18n'
import type { PdfDocument } from '@/model/floorPlanPdf'
import { useNight } from '@/scene/useNight'

/** Pages shown at once: only these are drawn, however many the PDF has */
const BATCH = 12

export interface PdfChoice {
  name: string
  document: PdfDocument
  /** The chosen page, or null to open nothing */
  choose: (page: number | null) => void
}

/** Choice of the page with the floor plan */
export function PdfPagePicker({ choice: { name, document, choose } }: { choice: PdfChoice }) {
  const night = useNight()
  const { pages } = document
  const [first, setFirst] = useState(1)
  /** Data URLs by page; null for a page that could not be drawn */
  const [drawn, setDrawn] = useState<ReadonlyMap<number, string | null>>(new Map())
  const last = Math.min(pages, first + BATCH - 1)
  const dialog = useRef<HTMLElement>(null)

  useEffect(() => {
    const job = new AbortController()
    // One after the other, so the first pages appear soon
    void (async () => {
      for (let page = first; page <= last; page++) {
        const image = await document.thumbnail(page, job.signal).catch(() => null)
        if (job.signal.aborted) return
        setDrawn(all => new Map(all).set(page, image))
      }
    })()
    return () => job.abort()
  }, [document, first, last])

  useEffect(() => {
    // Before every other listener: no shortcut may change the plan or the 3D editor behind this dialog
    const keydown = (event: KeyboardEvent) => {
      event.stopPropagation()
      if (event.key === 'Escape') choose(null)
      if (event.key !== 'Tab') return
      // Tab stays inside, also when the focus was lost (the arrow buttons can become disabled)
      const buttons = [...dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled)') ?? []]
      const at = buttons.indexOf(window.document.activeElement as HTMLElement)
      if (at > 0 && at < buttons.length - 1) return
      const next = event.shiftKey ? (at <= 0 ? buttons.length - 1 : at - 1) : (at < 0 || at === buttons.length - 1 ? 0 : at + 1)
      event.preventDefault()
      buttons[next]?.focus()
    }
    window.addEventListener('keydown', keydown, true)
    return () => window.removeEventListener('keydown', keydown, true)
  }, [choose])
  // Back to where the file was chosen
  useEffect(() => {
    const before = window.document.activeElement
    return () => { if (before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true }) }
  }, [])

  const iconButton = 'grid size-10 shrink-0 place-items-center rounded-lg border border-line bg-surface disabled:opacity-40'
  return createPortal(
    <div data-night={night} className="fixed inset-0 z-[85] grid place-items-center bg-ground/80 p-3 text-ink">
      <section ref={dialog} role="dialog" aria-modal="true" aria-label={t('Choose the page with the floor plan')} data-pdf-pages={pages}
        className="flex max-h-[calc(100dvh-1.5rem)] w-full max-w-3xl flex-col gap-3 rounded-2xl border border-line bg-card p-4 shadow-xl">
        <header className="flex min-w-0 items-center gap-2">
          <div className="min-w-0 flex-1">
            <strong className="block text-sm">{t('Choose the page with the floor plan')}</strong>
            <span className="block truncate text-xs text-ink-3">{name}</span>
          </div>
          <button type="button" autoFocus title={`${t('Cancel')} (Esc)`} aria-label={t('Cancel')} onClick={() => choose(null)} className={iconButton}><X size={15} /></button>
        </header>
        <div className="grid min-h-0 flex-1 grid-cols-2 gap-2 overflow-y-auto sm:grid-cols-3 lg:grid-cols-4">
          {Array.from({ length: last - first + 1 }, (_, index) => first + index).map(page => {
            const image = drawn.get(page)
            return (
              <button key={page} type="button" data-pdf-page={page} data-drawn={image === undefined ? 'waiting' : image ? 'yes' : 'failed'} onClick={() => choose(page)}
                className="grid min-w-0 gap-1 rounded-lg border border-line p-1.5 text-xs hover:border-brand focus-visible:border-brand">
                <span className="grid aspect-square min-w-0 place-items-center overflow-hidden rounded bg-surface-2">
                  {image ? <img src={image} alt="" draggable={false} className="max-h-full max-w-full" /> : image === null ? <FileWarning size={20} className="text-ink-3" /> : null}
                </span>
                {t('Page {n}', { n: page })}
              </button>
            )
          })}
        </div>
        {pages > BATCH && <footer className="flex items-center justify-between gap-2 text-xs">
          <button type="button" data-pdf-previous title={t('Previous pages')} aria-label={t('Previous pages')} disabled={first === 1} onClick={() => setFirst(first - BATCH)} className={iconButton}><ChevronLeft size={15} /></button>
          <span role="status">{t('Pages {first} to {last} of {count}', { first, last, count: pages })}</span>
          <button type="button" data-pdf-next title={t('Next pages')} aria-label={t('Next pages')} disabled={last === pages} onClick={() => setFirst(first + BATCH)} className={iconButton}><ChevronRight size={15} /></button>
        </footer>}
      </section>
    </div>,
    window.document.body,
  )
}
