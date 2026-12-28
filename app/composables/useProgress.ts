import { isPlayable, loadUnavailable, unavailable } from '../utils/unavailable'

// There is a single progress for the whole site: a module ref filled from localStorage as
// soon as the browser mounts the first page that uses it. On the server it is empty, so
// whatever depends on it is rendered inside <ClientOnly>.
const progress = ref<Progress>({})
const persistenceFailed = ref(false)
// "Today" as a reactive value: `day()` is always right, but nothing tells Vue it changed, so
// everything that depends on the date reads it from here and `syncDay` bumps it.
const today = ref(day())
let volatile: Progress | undefined
// Bumped by every reset, local or seen from another tab. An import captures it before reading
// its file and gives up if it changed: otherwise it would write the wiped attempts back.
let resetGeneration = 0

/** Latest durable progress plus anything this tab could not persist yet. */
function currentProgress() {
  const stored = load()

  return volatile ? merge(stored, volatile) : stored
}

/** Updates the session immediately and remembers it if the browser rejects the write. */
function persist(next: Progress) {
  progress.value = next

  if (save(next)) {
    volatile = undefined
    persistenceFailed.value = false
  } else {
    volatile = next
    persistenceFailed.value = true
  }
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
      resetGeneration++
      progress.value = {}
      volatile = undefined
      persistenceFailed.value = false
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
  /** Practised and due for review today. */
  due: number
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

    persist({ ...current, [id]: review(current[id], id, correct) })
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
   * does anything /repaso could not ask: speaking needs the Web Speech API instead of a written
   * exercise, and a clip whose video died has nothing left to play. This is the single source
   * of truth for "how many reviews are pending" - the badge, the home card, /progreso and the
   * /repaso session all read it, so none of them can promise a review that does not exist.
   */
  const pending = ref<Item[]>([])

  function refreshPending() {
    pending.value = Object.values(progress.value)
      .filter(attempt => isDue(attempt, today.value))
      .map(attempt => itemById(attempt.id))
      .filter((item): item is Item => item !== undefined)
      .filter(item => item.kind !== 'speaking' && (item.kind !== 'clips' || isPlayable(item.id)))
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

    return {
      total: items.length,
      practiced: done.length,
      hits: done.reduce((sum, attempt) => sum + attempt.hits, 0),
      misses: done.reduce((sum, attempt) => sum + attempt.misses, 0),
      mastered: done.filter(attempt => attempt.box === 3).length,
      due: done.filter(attempt => isDue(attempt, today.value)).length
    }
  }

  /** Downloads progress as JSON, to carry it over to another browser. */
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

    persist(merge(current, imported))

    return {
      status: 'imported',
      imported: Object.keys(imported).length,
      added: Object.keys(imported).filter(id => !Object.hasOwn(current, id)).length
    }
  }

  /** Empties the progress of this browser, tabs included: the storage event does the rest. */
  function reset() {
    resetGeneration++
    progress.value = {}
    volatile = undefined
    persistenceFailed.value = false
    clear()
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
    exportFile,
    importFile,
    reset
  }
}
