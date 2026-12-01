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
 *
 * Images are stored once, apart from the drafts: a draft changes often, its image never does. A draft and its image are
 * always written in one transaction, so there is never one without the other, and an image is only deleted in the
 * transaction that removed its last draft or copy.
 */

const DB = 'homescape-floor-plans'
/** 1: the image was part of every draft. Such drafts can still be opened and change with their next save. */
const DB_VERSION = 2
const STORE = 'drafts'
const IMAGES = 'images'
/** Drafts and copies by the image they use */
const BY_IMAGE = 'image'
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
  /** Key of its image */
  image?: string
  /** The image itself, in drafts of database version 1 */
  source?: Blob
}
/** A draft as it is stored, with its image; null when that is missing */
interface StoredDraft { record: DraftRecord; blob: unknown }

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
    const request = indexedDB.open(DB, DB_VERSION)
    request.onupgradeneeded = ({ oldVersion }) => {
      const drafts = oldVersion < 1 ? request.result.createObjectStore(STORE, { keyPath: 'key' }) : request.transaction!.objectStore(STORE)
      drafts.createIndex(BY_IMAGE, 'image')
      request.result.createObjectStore(IMAGES)
    }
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
async function transact<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore, done: (value: T) => void, images: IDBObjectStore) => void): Promise<T> {
  const db = await open()
  return new Promise<T>((resolve, reject) => {
    let result: { value: T } | null = null
    const tx = db.transaction([STORE, IMAGES], mode)
    tx.oncomplete = () => (result ? resolve(result.value) : reject(new Error('no result')))
    tx.onerror = tx.onabort = () => reject(tx.error ?? new Error('storage failed'))
    work(tx.objectStore(STORE), (value) => { result = { value } }, tx.objectStore(IMAGES))
  })
}

/** In one transaction, so another tab cannot remove the image in between */
const read = (key: string) => transact<StoredDraft | null>('readonly', (store, done, images) => {
  const request = store.get(key)
  request.onsuccess = () => {
    const record = request.result as DraftRecord | undefined
    if (!record) return done(null)
    if (record.image === undefined) return done({ record, blob: record.source })
    const image = images.get(String(record.image))
    image.onsuccess = () => done({ record, blob: image.result })
  }
})

/** Keys of stored images. A source never changes, and neither does its image. */
const imageKeys = new WeakMap<HTMLCanvasElement, string>()
function imageKey(source: HTMLCanvasElement): string {
  let key = imageKeys.get(source)
  if (!key) {
    key = unique('img')
    imageKeys.set(source, key)
  }
  return key
}
const unique = (prefix: string) => `${uid(prefix)}-${Math.random().toString(36).slice(2)}`

/** Deletes an image that no draft or copy uses any more. Call it after the changes of the same transaction. */
function dropUnused(store: IDBObjectStore, images: IDBObjectStore, image: unknown) {
  // A damaged draft can have anything here; not every value is allowed as a key
  if (typeof image !== 'string') return
  const uses = store.index(BY_IMAGE).count(image)
  uses.onsuccess = () => { if (!uses.result) images.delete(image) }
}

/** Puts a draft and, unless it is stored already, its image. Without the needed `blob` nothing is written. */
function put(store: IDBObjectStore, images: IDBObjectStore, record: DraftRecord, blob: Blob | null, done: (stored: boolean) => void) {
  if (record.image === undefined) {
    store.put(record)
    return done(true)
  }
  const { image } = record
  const there = images.count(image)
  there.onsuccess = () => {
    if (!there.result) {
      if (!blob) return done(false)
      images.put(blob, image)
    }
    store.put(record)
    done(true)
  }
}

/** The image is only encoded when it is not stored yet: 'image' means that it is needed */
async function withImage<T>(source: HTMLCanvasElement, work: (blob: Blob | null) => Promise<T | 'image'>): Promise<T> {
  const first = await work(null)
  if (first !== 'image') return first
  const second = await work(await sourceBlob(source))
  if (second === 'image') throw new Error('the image was not stored')
  return second
}

/** Writes or deletes only while the stored version is the one this tab knows ('changed' when it is not) */
const replace = (key: string, expected: string | null, next: DraftRecord | null, blob: Blob | null = null) => transact<'done' | 'changed' | 'image'>('readwrite', (store, done, images) => {
  const request = store.get(key)
  request.onsuccess = () => {
    const current = request.result as DraftRecord | undefined
    if ((current?.rev ?? null) !== expected) return done('changed')
    if (next) {
      put(store, images, next, blob, (stored) => {
        if (stored && current?.image !== next.image) dropUnused(store, images, current?.image)
        done(stored ? 'done' : 'image')
      })
    } else {
      store.delete(key)
      dropUnused(store, images, current?.image)
      done('done')
    }
  }
})

function makeRecord(key: string): { record: DraftRecord; source: HTMLCanvasElement } | null {
  const plan = useReferencePlan.getState().plans[key]
  if (!plan) return null
  const data = projectData(plan, useFloorPlanEditor.getState().sessions[key])
  return { record: { key, rev: unique('rev'), updatedAt: Date.now(), name: plan.name, data, image: imageKey(plan.source) }, source: plan.source }
}

/** Copy of a stored draft as it is, even when it cannot be read; its image stays because the copy uses it */
const keepStored = (record: DraftRecord) => transact<boolean>('readwrite', (store, done) => {
  store.put({ ...record, key: `${KEPT}${uid('copy')}` })
  done(true)
})

const keepOpen = ({ record, source }: { record: DraftRecord; source: HTMLCanvasElement }) => withImage(source, (blob) => transact<'done' | 'image'>('readwrite', (store, done, images) => {
  put(store, images, { ...record, key: `${KEPT}${uid('copy')}` }, blob, (stored) => done(stored ? 'done' : 'image'))
}))

/** One transaction: the older copies only go once the new one is stored */
const keepRemovedCopy = ({ record, source }: { record: DraftRecord; source: HTMLCanvasElement }) => withImage(source, (blob) => transact<'done' | 'image'>('readwrite', (store, done, images) => {
  put(store, images, { ...record, key: `${REMOVED}${uid('copy')}` }, blob, (stored) => {
    if (!stored) return done('image')
    const copies: { key: string; updatedAt: number; image?: string }[] = []
    const request = store.openCursor(IDBKeyRange.bound(REMOVED, `${REMOVED}\uffff`))
    request.onsuccess = () => {
      const cursor = request.result
      if (cursor) {
        const { key, updatedAt, image } = cursor.value as DraftRecord
        copies.push({ key, updatedAt: Number(updatedAt) || 0, image })
        return cursor.continue()
      }
      const old = copies.sort((a, b) => b.updatedAt - a.updatedAt).slice(MAX_REMOVED)
      for (const { key } of old) store.delete(key)
      for (const { image } of old) dropUnused(store, images, image)
      done('done')
    }
  })
}))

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
    const made = makeRecord(key)
    if (!made) return false
    if (await withImage(made.source, (blob) => replace(key, expected, made.record, blob)) === 'changed') {
      known.delete(key)
      setStatus(key, 'conflict')
      return false
    }
    known.set(key, made.record.rev)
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
    if (await replace(key, expected, null) === 'done') {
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
  const made = makeRecord(key)
  if (made) await enqueue(() => keepRemovedCopy(made))
}

/** Puts an opened project on a floor, replacing what is there */
export function placeProject(key: string, project: OpenedProject) {
  const editor = useFloorPlanEditor.getState()
  editor.remove(key)
  if (project.session) editor.save(key, project.session)
  useReferencePlan.getState().put(key, project.plan)
}

// ---- Reading

async function openRecord({ record, blob }: StoredDraft): Promise<OpenedProject> {
  if (!(blob instanceof Blob)) throw new ProjectError('unreadable')
  const project = await openProject(readProject(record.data), blob)
  // Its image is stored: the next save does not write it again
  if (typeof record.image === 'string') imageKeys.set(project.plan.source, record.image)
  return project
}

async function load(key: string, replaceOpen = false) {
  if (known.has(key)) return
  setStatus(key, 'loading')
  let stored: StoredDraft | null
  try {
    stored = await read(key)
  } catch {
    return setStatus(key, 'unread')
  }
  const working = Boolean(useReferencePlan.getState().plans[key])
  if (!stored) {
    known.set(key, null)
    setStatus(key, 'ready')
    if (working) changed(key)
    return
  }
  // Something is already open here (made while the draft could not be read): let the user choose
  if (working && !replaceOpen) return setStatus(key, 'conflict')
  try {
    const project = await openRecord(stored)
    if (!replaceOpen && useReferencePlan.getState().plans[key]) return setStatus(key, 'conflict')
    placing = true
    placeProject(key, project)
    known.set(key, stored.record.rev)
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
    if (stored) await keepStored(stored.record)
    known.set(key, stored?.record.rev ?? null)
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
    const mine = makeRecord(key)
    if (mine) await keepOpen(mine)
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
  const stored = await read(other)
  if (!stored) throw new ProjectError('unreadable')
  placeProject(key, await openRecord(stored))
  if (await write(key)) {
    await replace(other, stored.record.rev, null)
    known.delete(other)
    useDraftStatus.setState((s) => {
      const status = { ...s.status }
      delete status[other]
      return { status }
    })
  }
})

export const deleteOtherDraft = (key: string) => enqueue(() => transact<boolean>('readwrite', (store, done, images) => {
  const request = store.get(key)
  request.onsuccess = () => {
    store.delete(key)
    dropUnused(store, images, (request.result as DraftRecord | undefined)?.image)
    done(true)
  }
}))
