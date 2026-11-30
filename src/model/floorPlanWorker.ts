import { measureDetection, type DetectionMeasures } from './floorPlanAuto'
import { detectPixels, type BoundaryEdit, type DetectionInput, type DetectionOptions, type PixelDetection } from './floorPlanDetection'

/* Room detection in the background (started by floorPlanDetector.ts), so the page stays usable meanwhile. */

export interface DetectionJobs {
  input: DetectionInput
  edits: readonly BoundaryEdit[]
  /** One detection per entry */
  settings: DetectionOptions[]
  /** Also measure the results, to compare them */
  measure: boolean
}

export interface DetectedJob {
  result: PixelDetection
  measures: DetectionMeasures | null
}

export type WorkerMessage = { type: 'ready' } | { type: 'done'; jobs: DetectedJob[] } | { type: 'failed'; reason: string }

/** The same work for the worker and for browsers without one */
export function runJob({ input, edits, measure }: DetectionJobs, settings: DetectionOptions): DetectedJob {
  const result = detectPixels(input, settings, edits)
  return { result, measures: measure ? measureDetection(result) : null }
}

// This module is also imported for runJob and the types: only a real worker listens
const scope = globalThis as unknown as { WorkerGlobalScope?: unknown; onmessage: unknown; postMessage: (message: WorkerMessage, transfer?: Transferable[]) => void }
if (scope.WorkerGlobalScope && typeof document === 'undefined') {
  scope.onmessage = ({ data }: MessageEvent<DetectionJobs>) => {
    try {
      const jobs = data.settings.map(settings => runJob(data, settings))
      scope.postMessage({ type: 'done', jobs }, jobs.map(job => job.result.mask.buffer))
    } catch (error) {
      scope.postMessage({ type: 'failed', reason: error instanceof Error ? error.message : String(error) })
    }
  }
  scope.postMessage({ type: 'ready' })
}
