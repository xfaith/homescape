import { create } from 'zustand'
import { useFloorPlanEditor } from './floorPlanEditor'
import { openProject, projectData, ProjectError, readProject, sourceBlob, type OpenedProject } from './floorPlanProject'
import { uid } from './ids'
import { moveReference, useReferencePlan } from './referencePlan'

/*
 * Floor plan drafts in this browser (IndexedDB), one per home and floor, saved shortly after every change.
 *
 * Data safety: a draft is only written after it was read successfully. Data this version cannot read is never overwritten
 * on its own, a write stops when another tab saved meanwhile, and whatever the user chooses to replace is kept as a copy
 * ("Other saved drafts"). A draft is deleted only when its reference was removed here, after a copy of it was kept.
 */

const DB = 'homescape-floor-plans'
const STORE = 'drafts'
const SAVE_DELAY = 800
/** Copies of versions the user did not choose: never deleted on their own */
const KEPT = 'kept:'
/** Copies of floor plans that were removed or replaced: the newest ones stay */
const REMOVED = 'removed:'
const MAX_REMOVED = 5

interface DraftRecord {
  key: string
  /** Changes with every save: tells another tab's version from the one this tab knows */
  rev: string
  updatedAt: number
  name: string
  data: unknown
  source: Blob
}

export type DraftStatus =
  | 'loading' | 'ready' | 'saving' | 'saved'
  /** Could not be read: nothing is written until a read works */
  | 'unread'
  /** Could not be written (storage full or unavailable) */
  | 'failed'
  /** Another tab saved a different version */
  | 'conflict'
  | 'unreadable' | 'newer'

export const useDraftStatus = create<{ status: Record<string, DraftStatus> }>(() => ({ status: {} }))
const setStatus = (key: string, status: DraftStatus) => {
  if (useDraftStatus.getState().status[key] !== status) useDraftStatus.setState((s) => ({ status: { ...s.status, [key]: status } }))
}

/** Last version of each draft seen by this tab (null: there was none). A key that is missing was not read: never write it. */
const known = new Map<string, string | null>()
const moved = new Map<string, string>()

// ---- IndexedDB

let database: Promise<IDBDatabase> | null = null
function open(): Promise<IDBDatabase> {
  database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB, 1)
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'key' })
    request.onsuccess = () => {
      const db = request.result
      const forget = () => { database = null }
      db.onversionchange = () => { db.close(); forget() }
      db.onclose = forget
      resolve(db)
    }
    request.onerror = () => reject(request.error ?? new Error('storage unavailable'))
    request.onblocked = () => reject(new Error('storage blocked'))
  }).catch((error: unknown) => {
    database = null
    throw error
  })
  return database
}

/** Runs one transaction; resolves after it is complete, so a resolved write is really stored */
async function transact<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore, done: (value: T) => void) => void): Promise<T> {
  const db = await open()
  return new Promise<T>((resolve, reject) => {
    let result: { value: T } | null = null
    const tx = db.transaction(STORE, mode)
    tx.oncomplete = () => (result ? resolve(result.value) : reject(new Error('no result')))
    tx.onerror = tx.onabort = () => reject(tx.error ?? new Error('storage failed'))
    work(tx.objectStore(STORE), (value) => { result = { value } })
  })
}

const read = (key: string) => transact<DraftRecord | null>('readonly', (store, done) => {
  const request = store.get(key)
  request.onsuccess = () => done((request.result as DraftRecord | undefined) ?? null)
})

/** Writes or deletes only while the stored version is the one this tab knows; false when it is not */
const replace = (key: string, expected: string | null, next: DraftRecord | null) => transact<boolean>('readwrite', (store, done) => {
  const request = store.get(key)
  request.onsuccess = () => {
    const current = (request.result as DraftRecord | undefined)?.rev ?? null
    if (current !== expected) return done(false)
    if (next) store.put(next)
    else store.delete(key)
    done(true)
  }
})

async function makeRecord(key: string): Promise<DraftRecord | null> {
  const plan = useReferencePlan.getState().plans[key]
  if (!plan) return null
  const data = projectData(plan, useFloorPlanEditor.getState().sessions[key])
  return { key, rev: `${uid('rev')}-${Math.random().toString(36).slice(2)}`, updatedAt: Date.now(), name: plan.name, data, source: await sourceBlob(plan.source) }
}

const keepCopy = (record: DraftRecord) => transact<boolean>('readwrite', (store, done) => {
  store.put({ ...record, key: `${KEPT}${uid('copy')}` })
  done(true)
})

/** One transaction: the older copies only go once the new one is stored */
const keepRemovedCopy = (record: DraftRecord) => transact<boolean>('readwrite', (store, done) => {
  store.put({ ...record, key: `${REMOVED}${uid('copy')}` })
  const copies: { key: string; updatedAt: number }[] = []
  const request = store.openCursor(IDBKeyRange.bound(REMOVED, `${REMOVED}\uffff`))
  request.onsuccess = () => {
    const cursor = request.result
    if (cursor) {
      const { key, updatedAt } = cursor.value as DraftRecord
      copies.push({ key, updatedAt: Number(updatedAt) || 0 })
      return cursor.continue()
    }
    for (const { key } of copies.sort((a, b) => b.updatedAt - a.updatedAt).slice(MAX_REMOVED)) store.delete(key)
    done(true)
  }
})

// ---- Persistent storage

/** Whether the browser promised not to delete drafts on its own, such as when storage runs low; null until it is known */
export const useDraftStorage = create<{ persistent: boolean | null }>(() => ({ persistent: null }))

export async function checkPersistence() {
  const persistent = await navigator.storage?.persisted?.().catch(() => false) ?? false
  useDraftStorage.setState({ persistent })
}

/** Asks the browser to keep the drafts. Some browsers ask the user, so this only follows an upload. */
export async function requestPersistence() {
  if (useDraftStorage.getState().persistent) return
  const persistent = await navigator.storage?.persist?.().catch(() => false) ?? false
  useDraftStorage.setState({ persistent })
}

// ---- Saving, one operation at a time

let queue: Promise<unknown> = Promise.resolve()
const enqueue = <T>(work: () => Promise<T>): Promise<T> => {
  const next = queue.then(work, work)
  queue = next.catch(() => {})
  return next
}

/** True when the current state of `key` is stored */
async function write(key: string): Promise<boolean> {
  const expected = known.get(key)
  if (expected === undefined) return false
  try {
    const plan = useReferencePlan.getState().plans[key], session = useFloorPlanEditor.getState().sessions[key]
    const record = await makeRecord(key)
    if (!record) return false
    if (!(await replace(key, expected, record))) {
      known.delete(key)
      setStatus(key, 'conflict')
      return false
    }
    known.set(key, record.rev)
    // Changes made meanwhile have their own save coming
    if (plan === useReferencePlan.getState().plans[key] && session === useFloorPlanEditor.getState().sessions[key]) setStatus(key, 'saved')
    return true
  } catch {
    setStatus(key, 'failed')
    return false
  }
}

async function erase(key: string) {
  // A reference that moved to another floor is stored there first
  const target = moved.get(key)
  if (target) {
    await load(target)
    if (!(await write(target))) return
    moved.delete(key)
  }
  const expected = known.get(key)
  if (!expected) return
  try {
    if (await replace(key, expected, null)) {
      known.set(key, null)
      setStatus(key, 'ready')
    } else {
      known.delete(key)
      setStatus(key, 'conflict')
    }
  } catch {
    setStatus(key, 'failed')
  }
}

const timers = new Map<string, number>()
const run = (key: string) => {
  window.clearTimeout(timers.get(key))
  timers.delete(key)
  void enqueue(async () => {
    if (useReferencePlan.getState().plans[key]) await write(key)
    else await erase(key)
  })
}
function changed(key: string) {
  if (known.has(key)) {
    if (useReferencePlan.getState().plans[key]) setStatus(key, 'saving')
  } else if (!moved.has(key)) return
  window.clearTimeout(timers.get(key))
  timers.set(key, window.setTimeout(() => run(key), SAVE_DELAY))
}

/** Set while a draft is being put in place: that is not a change to save */
let placing = false
const watch = <T extends object>(now: Record<string, T>, before: Record<string, T>) => {
  if (placing || now === before) return
  for (const key of new Set([...Object.keys(now), ...Object.keys(before)])) if (now[key] !== before[key]) changed(key)
}
useReferencePlan.subscribe((now, before) => watch(now.plans, before.plans))
useFloorPlanEditor.subscribe((now, before) => watch(now.sessions, before.sessions))
document.addEventListener('visibilitychange', () => {
  if (document.hidden) for (const key of [...timers.keys()]) run(key)
})

/**
 * Keeps a copy of the floor plan that is open on a floor, before it is removed or replaced. Rejects when that fails: then
 * nothing may be removed unless the user decides to do it without a copy.
 */
export async function keepBeforeRemoving(key: string): Promise<void> {
  // Reads the plan now, not when the copy's turn in the queue comes
  const record = await makeRecord(key)
  if (record) await enqueue(() => keepRemovedCopy(record))
}

/** Puts an opened project on a floor, replacing what is there */
export function placeProject(key: string, project: OpenedProject) {
  const editor = useFloorPlanEditor.getState()
  editor.remove(key)
  if (project.session) editor.save(key, project.session)
  useReferencePlan.getState().put(key, project.plan)
}

// ---- Reading

async function openRecord(record: DraftRecord): Promise<OpenedProject> {
  if (!(record.source instanceof Blob)) throw new ProjectError('unreadable')
  return openProject(readProject(record.data), record.source)
}

async function load(key: string, replaceOpen = false) {
  if (known.has(key)) return
  setStatus(key, 'loading')
  let record: DraftRecord | null
  try {
    record = await read(key)
  } catch {
    return setStatus(key, 'unread')
  }
  const working = Boolean(useReferencePlan.getState().plans[key])
  if (!record) {
    known.set(key, null)
    setStatus(key, 'ready')
    if (working) changed(key)
    return
  }
  // Something is already open here (made while the draft could not be read): let the user choose
  if (working && !replaceOpen) return setStatus(key, 'conflict')
  try {
    const project = await openRecord(record)
    if (!replaceOpen && useReferencePlan.getState().plans[key]) return setStatus(key, 'conflict')
    placing = true
    placeProject(key, project)
    known.set(key, record.rev)
    setStatus(key, 'saved')
  } catch (error) {
    setStatus(key, error instanceof ProjectError ? error.code : 'unread')
  } finally {
    placing = false
  }
}

/** Reads the draft of a floor once; later calls do nothing unless the read failed and `retry` is set */
export function loadDraft(key: string, retry = false) {
  const status = useDraftStatus.getState().status[key]
  if (status && !(retry && status === 'unread')) return
  void enqueue(() => load(key))
}

/** Tries a failed save again */
export const retrySave = (key: string) => changed(key)

/** Keeps this tab's version (or a new plan over an unreadable draft); the stored one stays as a copy */
export const keepThisVersion = (key: string) => enqueue(async () => {
  try {
    const stored = await read(key)
    if (stored) await keepCopy(stored)
    known.set(key, stored?.rev ?? null)
    if (useReferencePlan.getState().plans[key]) {
      await write(key)
    } else {
      await erase(key)
      setStatus(key, 'ready')
    }
  } catch {
    setStatus(key, 'failed')
  }
})

/** Opens the version another tab saved; this tab's one stays as a copy */
export const openStoredVersion = (key: string) => enqueue(async () => {
  try {
    const mine = await makeRecord(key)
    if (mine) await keepCopy(mine)
    known.delete(key)
    await load(key, true)
  } catch {
    setStatus(key, 'failed')
  }
})

export function moveToFloor(from: string, to: string) {
  moved.set(from, to)
  moved.delete(to)
  moveReference(from, to)
  loadDraft(to)
}

// ---- Drafts that belong to no floor any more, and kept copies

export interface OtherDraft { key: string; name: string; updatedAt: number }

export const otherDrafts = (floors: ReadonlySet<string>) => transact<OtherDraft[]>('readonly', (store, done) => {
  const found: OtherDraft[] = []
  const request = store.openCursor()
  request.onsuccess = () => {
    const cursor = request.result
    if (!cursor) return done(found.sort((a, b) => b.updatedAt - a.updatedAt))
    const { key, name, updatedAt } = cursor.value as DraftRecord
    if (!floors.has(key)) found.push({ key, name: String(name), updatedAt: Number(updatedAt) || 0 })
    cursor.continue()
  }
})

/** Opens another draft on this floor; it leaves the list once it is stored here */
export const openOtherDraft = (other: string, key: string) => enqueue(async () => {
  const record = await read(other)
  if (!record) throw new ProjectError('unreadable')
  placeProject(key, await openRecord(record))
  if (await write(key)) {
    await replace(other, record.rev, null)
    known.delete(other)
    useDraftStatus.setState((s) => {
      const status = { ...s.status }
      delete status[other]
      return { status }
    })
  }
})

export const deleteOtherDraft = (key: string) => enqueue(() => transact<boolean>('readwrite', (store, done) => {
  store.delete(key)
  done(true)
}))
