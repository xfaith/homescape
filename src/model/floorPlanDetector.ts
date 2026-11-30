import { readDetectionInput, type BoundaryEdit, type DetectionOptions } from './floorPlanDetection'
import type { ReferencePlan } from './referencePlan'
import { runJob, type DetectedJob, type DetectionJobs, type WorkerMessage } from './floorPlanWorker'

/** How long a worker may take to start before detection runs on the page instead */
const START_TIMEOUT = 10_000

/** Set when a worker could not start (blocked by the server or too old a browser): not tried again in this session */
let unavailable = false

const aborted = () => new DOMException('Detection was cancelled', 'AbortError')
export const isAbort = (error: unknown) => error instanceof DOMException && error.name === 'AbortError'

/** Null when the worker could not start at all; a failed detection rejects */
function inWorker(jobs: DetectionJobs, signal: AbortSignal): Promise<DetectedJob[] | null> {
  return new Promise((resolve, reject) => {
    let worker: Worker
    try {
      worker = new Worker(new URL('./floorPlanWorker.ts', import.meta.url), { type: 'module' })
    } catch {
      return resolve(null)
    }
    let ready = false
    const finish = (settle: () => void) => {
      window.clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
      // One worker per call: stopping it is also what cancels a running detection
      worker.terminate()
      settle()
    }
    const cancel = () => finish(() => reject(aborted()))
    const timer = window.setTimeout(() => { if (!ready) finish(() => resolve(null)) }, START_TIMEOUT)
    signal.addEventListener('abort', cancel)
    worker.onmessage = ({ data }: MessageEvent<WorkerMessage>) => {
      if (data.type === 'ready') {
        ready = true
        worker.postMessage(jobs)
      } else if (data.type === 'done') finish(() => resolve(data.jobs))
      else finish(() => reject(new Error(data.reason)))
    }
    worker.onerror = event => {
      event.preventDefault()
      finish(() => (ready ? reject(new Error(event.message || 'worker failed')) : resolve(null)))
    }
    worker.onmessageerror = () => finish(() => reject(new Error('worker message failed')))
  })
}

/** Lets the browser paint between two detections on the page */
const pause = () => new Promise<void>(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)))

/**
 * Detects rooms once per entry of `settings`, in the background where possible. Rejects with an AbortError (`isAbort`)
 * when the signal fires. The result belongs to the image and scale at the time of the call: check both before using it.
 */
export async function detectRooms(plan: Pick<ReferencePlan, 'image' | 'width'>, settings: DetectionOptions[], edits: readonly BoundaryEdit[], signal: AbortSignal, measure = false): Promise<DetectedJob[]> {
  await pause()
  if (signal.aborted) throw aborted()
  const input = readDetectionInput(plan)
  if (!input) throw new Error('The image cannot be read')
  const jobs: DetectionJobs = { input, edits, settings, measure }
  if (!unavailable) {
    const done = await inWorker(jobs, signal)
    if (done) return done
    unavailable = true
  }
  const results: DetectedJob[] = []
  for (const entry of settings) {
    await pause()
    if (signal.aborted) throw aborted()
    results.push(runJob(jobs, entry))
  }
  return results
}
