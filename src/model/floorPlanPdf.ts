import { getDocument, PasswordException, PDFWorker, RenderingCancelledException, VerbosityLevel, type PDFPageProxy } from 'pdfjs-dist/legacy/build/pdf.mjs'
import Worker from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?worker'
import jbig2 from 'pdfjs-dist/wasm/jbig2.wasm?url'
import openjpeg from 'pdfjs-dist/wasm/openjpeg.wasm?url'
import { t } from '@/i18n'
import { MAX_SOURCE_PIXELS, MAX_SOURCE_SIDE } from './referencePlan'
import { UserError } from './userError'

/*
 * Pages of a PDF as images, with PDF.js (only loaded when a PDF is opened: import this file dynamically). A page becomes
 * an ordinary PNG, so nothing after this knows about PDFs. A PDF can come from anyone:
 *
 * - It is read in a worker of its own, which is ended when the document is closed, hangs or crashes.
 * - Its scripts never run: PDF.js only runs them in its viewer, which is not used here. Links in it are never opened.
 * - It cannot load anything: PDF.js gets the files below and nothing else, all from Homescape itself.
 */

const MAX_FILE_MB = 50
/** Decoded pixels of a single picture inside a page. PDF.js leaves larger ones out (see isBlank). */
const MAX_PICTURE = 64_000_000
/** Sides of a page in points (1/72 inch): from a stamp to far beyond the largest sheets */
const MIN_PAGE = 8
const MAX_PAGE = 100_000
const MAX_ASPECT = 50
const OPEN_TIMEOUT = 30_000
const RENDER_TIMEOUT = 60_000
const CLOSE_TIMEOUT = 1000
export const THUMBNAIL_SIDE = 320

/** Decoders for scanned pages, and the character maps of Chinese, Japanese and Korean text (each loaded when needed) */
const FILES: Record<string, string> = {
  'jbig2.wasm': jbig2,
  'openjpeg.wasm': openjpeg,
  ...Object.fromEntries(Object.entries(import.meta.glob<string>('/node_modules/pdfjs-dist/cmaps/*.bcmap', { query: '?url&no-inline', import: 'default', eager: true }))
    .map(([path, url]) => [path.slice(path.lastIndexOf('/') + 1), url])),
}

class OwnFiles {
  async fetch({ filename }: { filename: string }): Promise<Uint8Array> {
    if (!Object.hasOwn(FILES, filename)) throw new Error(`Not part of Homescape: ${filename}`)
    const response = await fetch(FILES[filename])
    if (!response.ok) throw new Error(`${filename}: ${response.status}`)
    return new Uint8Array(await response.arrayBuffer())
  }
}

export interface PdfDocument {
  pages: number
  /** A page as a small image for choosing, as a data URL */
  thumbnail: (page: number, signal: AbortSignal) => Promise<string>
  /** A page as a file, as large as an uploaded image may be */
  image: (page: number, name: string) => Promise<File>
  close: () => void
}

const damaged = () => new UserError(t('This PDF could not be opened. It may be damaged.'))
const tooSlow = () => new UserError(t('This PDF page takes too long to open. Save it as an image and use that instead.'))

/** Rejects when the work takes too long or the worker fails; the caller then ends what is still running */
function limited<T>(work: Promise<T>, ms: number, failure: Promise<never>): Promise<T> {
  let timer = 0
  const late = new Promise<never>((_, reject) => { timer = window.setTimeout(() => reject(tooSlow()), ms) })
  return Promise.race([work, late, failure]).finally(() => window.clearTimeout(timer))
}

/** Size of a page at scale 1; throws when it cannot be an image */
function pageSize(page: PDFPageProxy) {
  const { width, height } = page.getViewport({ scale: 1 })
  const short = Math.min(width, height), long = Math.max(width, height)
  if (!(short >= MIN_PAGE && long <= MAX_PAGE && long / short <= MAX_ASPECT)) throw new UserError(t('This PDF page has an unusual size and cannot be used.'))
  return { width, height, long }
}

/** A page without anything on it, or whose only picture was too large: one color everywhere */
function isBlank(canvas: HTMLCanvasElement): boolean {
  const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height)
  const pixels = new Uint32Array(data.buffer)
  return pixels.every(pixel => pixel === pixels[0])
}

export async function openPdf(file: Blob): Promise<PdfDocument> {
  if (file.size > MAX_FILE_MB * 1024 * 1024) throw new UserError(t('The file is too large. Use a PDF under {size} MB.', { size: MAX_FILE_MB }))
  const data = new Uint8Array(await file.arrayBuffer())
  const port = new Worker()
  // Without this, a worker that cannot start or runs out of memory would never answer
  const failure = new Promise<never>((_, reject) => {
    port.addEventListener('error', event => {
      console.warn(event.message)
      reject(damaged())
    })
  })
  // Often nobody is waiting for it
  failure.catch(() => {})
  const worker = PDFWorker.create({ port })
  const task = getDocument({
    data, worker,
    BinaryDataFactory: OwnFiles,
    useWorkerFetch: false,
    disableWorkerRendering: true,
    maxImageSize: MAX_PICTURE,
    enableXfa: false,
    verbosity: VerbosityLevel.ERRORS,
  })
  let closed = false
  const close = () => {
    if (closed) return
    closed = true
    // Cleans up fonts and pages, but a hanging worker would never answer
    const answered = task.destroy().catch(() => {})
    void Promise.race([answered, new Promise(resolve => window.setTimeout(resolve, CLOSE_TIMEOUT))]).then(() => {
      worker.destroy()
      port.terminate()
    })
  }

  try {
    const document = await limited(task.promise, OPEN_TIMEOUT, failure)

    const render = async (number: number, scaleOf: (size: { width: number; height: number; long: number }) => number, signal?: AbortSignal) => {
      const page = await limited(document.getPage(number), OPEN_TIMEOUT, failure)
      signal?.throwIfAborted()
      const size = pageSize(page)
      const scale = scaleOf(size)
      const canvas = window.document.createElement('canvas')
      canvas.width = Math.max(1, Math.floor(size.width * scale))
      canvas.height = Math.max(1, Math.floor(size.height * scale))
      const rendering = page.render({ canvas, viewport: page.getViewport({ scale }), background: '#ffffff' })
      const stop = () => rendering.cancel()
      signal?.addEventListener('abort', stop)
      try {
        await limited(rendering.promise, RENDER_TIMEOUT, failure)
      } finally {
        signal?.removeEventListener('abort', stop)
        stop()
        page.cleanup()
      }
      return canvas
    }

    return {
      pages: document.numPages,
      close,
      thumbnail: async (number, signal) => (await render(number, ({ long }) => THUMBNAIL_SIDE / long, signal)).toDataURL('image/jpeg', 0.8),
      image: async (number, name) => {
        try {
          const canvas = await render(number, ({ width, height, long }) => Math.min(MAX_SOURCE_SIDE / long, Math.sqrt(MAX_SOURCE_PIXELS / (width * height))))
          if (isBlank(canvas)) throw new UserError(t('This PDF page is empty, or its picture is too large to open. Save the page as an image and use that instead.'))
          const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
          if (!blob) throw damaged()
          return new File([blob], name, { type: 'image/png' })
        } catch (error) {
          throw readable(error)
        }
      },
    }
  } catch (error) {
    close()
    throw readable(error)
  }
}

function readable(error: unknown): UserError {
  if (error instanceof UserError) return error
  if (error instanceof PasswordException) return new UserError(t('This PDF is protected with a password. Save a copy without the password, or save the page as an image.'))
  if (!(error instanceof RenderingCancelledException)) console.warn(error)
  return damaged()
}
