import { isPlayable, loadUnavailable, unavailable } from '../utils/unavailable'
import type { ClearResult } from '../utils/progress'

// There is a single progress for the whole site: a module ref filled from localStorage as
// soon as the browser mounts the first page that uses it. On the server it is empty, so
// whatever depends on it is rendered inside <ClientOnly>.
const progress = ref<Progress>({})
const persistenceFailed = ref(false)
// "Today" as a reactive value: `day()` is always right, but nothing tells Vue it changed, so
// everything that depends on the date reads it from here and `syncDay` bumps it.
const today = ref(day())
/**
 * What this tab changed but could not write, in the order it happened. Answers are kept as
 * answers rather than as a snapshot of their attempt: when another tab saves the same exercise
 * in the meantime, a snapshot would have to pick one of the two attempts and drop the other
 * one's answers, while replaying the answer on top of the stored attempt keeps both. Imports
 * stay snapshots, merged by attempt as always, so reimporting a file does not add it up twice.
 */
type UnsavedOperation
  = | { kind: 'answer', id: string, correct: boolean, on: string, key: string }
    | { kind: 'import', progress: Progress }

let unsaved: UnsavedOperation[] = []

/** Names one answer so a backup can say it already counts it (`Attempt.includes`). */
const answerKey = () => globalThis.crypto?.randomUUID?.()
  ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`

/** The keys of the answers waiting in this tab's queue. */
const queuedKeys = (operations: UnsavedOperation[]) =>
  operations.flatMap(operation => operation.kind === 'answer' ? [operation.key] : [])

/** `progress` with `keys` removed from every `includes`, and the list gone once empty. */
function withoutKeys(progress: Progress, keys: string[]): Progress {
  return Object.fromEntries(Object.entries(progress).map(([id, attempt]) => {
    if (!attempt.includes?.some(key => keys.includes(key))) {
      return [id, attempt]
    }

    const { includes, ...rest } = attempt
    const left = includes.filter(key => !keys.includes(key))

    return [id, left.length > 0 ? { ...rest, includes: left } : rest]
  }))
}

/**
 * `progress` with one answer counted on the attempt it applies to, and its key listed in the
 * `includes` of that attempt from the moment it adds to the counters. The key travels with the
 * attempt: if `merge` later picks another snapshot for that exercise, the key goes away with the
 * answer, so an export only ever lists answers its counters really hold, and a tab that restores
 * that backup lets this one know which of its queued answers it must not replay.
 */
function withAnswer(progress: Progress, { id, correct, on, key }: { id: string, correct: boolean, on: string, key: string }): Progress {
  const attempt = replayAnswer(progress[id], id, correct, on)

  return { ...progress, [id]: { ...attempt, includes: [...(attempt.includes ?? []), key] } }
}

// Bumped by every reset, local or seen from another tab. An import captures it before reading
// its file and gives up if it changed: otherwise it would write the wiped attempts back.
let resetGeneration = 0

/**
 * Latest durable progress plus anything this tab could not persist yet. The unsaved operations
 * are replayed on a fresh read every time and never on `progress.value`, which already holds
 * them: that is what lets each one count exactly once however many storage events or retries
 * come before a write gets through.
 */
function currentProgress() {
  return unsaved.reduce<Progress>((current, operation) => {
    if (operation.kind === 'import') {
      return merge(current, operation.progress)
    }

    // Another tab restored a backup of this one that already counts this answer.
    if (current[operation.id]?.includes?.includes(operation.key)) {
      return current
    }

    return withAnswer(current, operation)
  }, load())
}

/**
 * Updates the session immediately. `next` must already include `operation` on top of
 * `currentProgress()`: if the browser rejects the write, the operation is queued to be replayed
 * on the stored progress by the next read or write; once one gets through, the queue is in it.
 */
function persist(next: Progress, operation: UnsavedOperation) {
  // Once this tab's answers are written, nobody will replay them: their keys are not needed.
  const durable = withoutKeys(next, queuedKeys([...unsaved, operation]))

  if (save(durable)) {
    progress.value = durable
    unsaved = []
    persistenceFailed.value = false
  } else {
    progress.value = next
    unsaved.push(operation)
    persistenceFailed.value = true
  }
}

/** Forgets everything, unsaved answers included: they belong to the progress that was wiped. */
function forget() {
  resetGeneration++
  progress.value = {}
  unsaved = []
  persistenceFailed.value = false
}

/**
 * The same course can be open in several tabs, and each answer saves the whole object: a tab
 * that writes its own snapshot would drop whatever another one saved in the meantime. So every
 * mutation is rebased on what is stored right now, and this listener brings the writes of the
 * other tabs into this one. `storage` only fires on the tabs that did not write, which is
 * exactly the ones that need to catch up.
 */
function onStorage(event: StorageEvent) {
  // A `localStorage.clear()` arrives with a null key and takes the progress with it.
  if (event.key === storageKey || event.key === null) {
    if (event.newValue === null) {
      forget()
    } else {
      progress.value = currentProgress()
    }
  }
}

/** Re-reads the date: the due queue and the stats recompute only if it actually changed. */
function syncDay() {
  today.value = day()
}

let midnightTimer: ReturnType<typeof setTimeout> | undefined

/** Ticks at the next local midnight, for a page left open overnight. */
function scheduleMidnight() {
  const next = new Date()

  next.setHours(24, 0, 0, 0)
  midnightTimer = setTimeout(() => {
    syncDay()
    scheduleMidnight()
  }, next.getTime() - Date.now())
}

// A suspended tab or PWA may have slept through its timer (or several days), so coming back to
// it checks the date again.
function onVisible() {
  if (document.visibilityState === 'visible') {
    syncDay()
    clearTimeout(midnightTimer)
    scheduleMidnight()
  }
}

// One set of listeners and one timer for the whole app instead of one per component:
// `useProgress` is called from every page that shows progress, and they go away with the last.
let listening = 0

export interface Stats {
  /** Exercises that exist, practised or not. */
  total: number
  practiced: number
  hits: number
  misses: number
  /** In Leitner box 3. */
  mastered: number
  /**
   * Practised, due today and askable in /repaso (see `isReviewable`): the same attempts as the
   * pending queue, so the figures on /progreso add up to the "Repasar hoy" button.
   */
  due: number
  /**
   * Speaking attempts due today. They are practised in /speaking, whose round puts due sentences
   * first, not in /repaso. A due clip whose video is hidden counts neither here nor in `due`.
   */
  practiceDue: number
}

/**
 * Whether /repaso can ask the item: speaking needs the Web Speech API instead of a written
 * exercise, and a clip whose video died has nothing left to play. It reads the reactive list of
 * hidden videos, so whatever computes with it updates when a clip is hidden or restored.
 */
export function isReviewable(item: Item) {
  return item.kind !== 'speaking' && (item.kind !== 'clips' || isPlayable(item.id))
}

/** What an import did: merged the file, or gave up because a reset came during the read. */
export type ImportResult
  = | { status: 'imported', imported: number, added: number }
    | { status: 'cancelled' }

export function useProgress() {
  const mounted = ref(false)

  onMounted(() => {
    progress.value = currentProgress()
    unavailable.value = loadUnavailable()
    mounted.value = true
    syncDay()
    refreshPending()

    if (listening++ === 0) {
      window.addEventListener('storage', onStorage)
      document.addEventListener('visibilitychange', onVisible)
      scheduleMidnight()
    }
  })

  onUnmounted(() => {
    // Guarded because a component that never mounted still unmounts: it never added anything.
    if (listening > 0 && --listening === 0) {
      window.removeEventListener('storage', onStorage)
      document.removeEventListener('visibilitychange', onVisible)
      clearTimeout(midnightTimer)
    }
  })

  /** Corrects an exercise and saves its updated Leitner attempt. */
  function record(id: string, correct: boolean) {
    const current = currentProgress()
    const operation = { kind: 'answer', id, correct, on: day(), key: answerKey() } as const

    persist(withAnswer(current, operation), operation)
  }

  function attemptOf(id: string) {
    return progress.value[id]
  }

  const attempts = computed(() => {
    return mounted.value ? Object.values(progress.value) : []
  })

  /**
   * What is due for review today, in the order it was first practised, which already mixes
   * the sections. An attempt whose content no longer exists drops out of the queue, and so
   * does anything /repaso could not ask (`isReviewable`). This is the single source of truth for
   * "how many reviews are pending" - the badge, the home card, the /progreso button and the
   * /repaso session all read it, so none of them can promise a review that does not exist; the
   * `due` of `statsOf` uses the same predicate, so the /progreso tables add up to it.
   */
  const pending = ref<Item[]>([])

  function refreshPending() {
    pending.value = Object.values(progress.value)
      .filter(attempt => isDue(attempt, today.value))
      .map(attempt => itemById(attempt.id))
      .filter((item): item is Item => item !== undefined)
      .filter(isReviewable)
  }

  watch([progress, itemsVersion, unavailable, today], refreshPending)

  /** The missed ones, from the most missed to the least. */
  const failed = computed(() => {
    // Clip content replaces the light index after its lazy load.
    void itemsVersion.value

    return attempts.value
      .filter(attempt => attempt.misses > 0)
      .sort((a, b) => b.misses - a.misses || a.box - b.box)
      .map(attempt => ({ attempt, item: itemById(attempt.id) }))
      .filter((failure): failure is { attempt: Attempt, item: Item } => failure.item !== undefined)
  })

  function statsOf(items: Item[]): Stats {
    const done = items.map(item => progress.value[item.id]).filter(attempt => attempt !== undefined)
    const dueItems = items.filter((item) => {
      const attempt = progress.value[item.id]

      return attempt !== undefined && isDue(attempt, today.value)
    })

    return {
      total: items.length,
      practiced: done.length,
      hits: done.reduce((sum, attempt) => sum + attempt.hits, 0),
      misses: done.reduce((sum, attempt) => sum + attempt.misses, 0),
      mastered: done.filter(attempt => attempt.box === 3).length,
      due: dueItems.filter(isReviewable).length,
      practiceDue: dueItems.filter(item => item.kind === 'speaking').length
    }
  }

  /**
   * Downloads progress as JSON, to carry it over to another browser. While saving fails it
   * includes the keys of the unsaved answers each attempt holds (`Attempt.includes`).
   */
  function exportFile() {
    const url = URL.createObjectURL(new Blob([serialize(progress.value)], { type: 'application/json' }))
    const link = Object.assign(document.createElement('a'), { href: url, download: `progreso-${day()}.json` })

    link.click()
    // Revoke on the next tick: Firefox and Safari start the download after the click, and
    // with the url already revoked the file comes out empty.
    setTimeout(() => URL.revokeObjectURL(url))
  }

  /**
   * Imports an exported file. Throws if it is not one: the caller shows the error. It is
   * cancelled if the progress was reset while the file was being read, so a reset confirmed
   * by the learner is never undone by an import they had started before.
   */
  async function importFile(file: File): Promise<ImportResult> {
    const generation = resetGeneration
    const imported = parse(await file.text(), { rejectFuture: true })

    if (generation !== resetGeneration) {
      return { status: 'cancelled' }
    }

    // Against what is stored, not against what this tab loaded: importing does not undo the
    // answers of another tab, and `merge` already keeps the most recent attempt of each id.
    const current = currentProgress()

    persist(merge(current, imported), { kind: 'import', progress: imported })

    return {
      status: 'imported',
      imported: Object.keys(imported).length,
      added: Object.keys(imported).filter(id => !Object.hasOwn(current, id)).length
    }
  }

  /**
   * Empties the progress of this browser, tabs included: the storage event does the rest. The
   * session only forgets what the browser really deleted: if it refuses to remove the progress,
   * the attempts, the unsaved answers and the warning stay, since all of them would come back on
   * reload, and imports already reading are not cancelled; if it refuses to remove the hidden
   * clips, they stay hidden. The caller reports the result and can try again.
   */
  function reset(): ClearResult {
    const result = clear()

    if (result.progress) {
      forget()
    }

    if (result.unavailable) {
      unavailable.value = []
    }

    return result
  }

  return {
    attempts,
    today,
    pending,
    failed,
    persistenceFailed,
    record,
    attemptOf,
    statsOf,
    isReviewable,
    exportFile,
    importFile,
    reset
  }
}
