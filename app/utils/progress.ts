// Progress lives in the browser localStorage: there are no accounts and no backend, so what
// is stored here is all there is. One attempt per exercise, with its Leitner box.
import { thirdPerson } from './check'
import clipIndex from '../../content/clip-index.json'
import { exercises, forms, readings, tenses, verbs, type Clip, type Exercise, type Example, type Question, type Reading, type Tense, type Verb } from './content'
import { removeStored } from './storage'
import { removeUnavailable } from './unavailable'

export const storageKey = 'ingles:progress'

export const boxes = [1, 2, 3] as const

export type Box = typeof boxes[number]

// With `satisfies` instead of a leading type annotation, which is what the Nuxt autoimport
// scanner knows how to read: annotated, `boxLabels` never reaches the templates.
/** Days an item rests according to its box: box 1 comes back today, box 3 takes a week. */
export const boxDelays = { 1: 0, 2: 2, 3: 7 } satisfies Record<Box, number>

export const boxLabels = {
  1: 'Por aprender',
  2: 'En camino',
  3: 'Aprendido'
} satisfies Record<Box, string>

export interface Attempt {
  /** Item.id, repeated inside the attempt so the exported JSON reads on its own. */
  id: string
  box: Box
  hits: number
  misses: number
  /** ISO dates (YYYY-MM-DD): when it was practised and when it is due for review. */
  last: string
  due: string
  /**
   * Answers another tab could not save yet when it exported its progress, already counted
   * here: that tab skips them when it replays its queue on this attempt, so restoring its backup
   * elsewhere does not count them twice. Absent in most attempts and in older backups.
   */
  includes?: string[]
}

/** What is stored, indexed by id: a plain object so it is JSON as is. */
export type Progress = Record<string, Attempt>

/** Today in the browser timezone, not in UTC: at eleven at night it is still today. */
export const day = (date = new Date()) =>
  new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 10)

/** Adds days to an ISO date in UTC, which is exact day arithmetic with no daylight saving. */
export function addDays(from: string, days: number): string {
  const date = new Date(`${from}T00:00:00Z`)

  date.setUTCDate(date.getUTCDate() + days)

  return date.toISOString().slice(0, 10)
}

/**
 * A corrected attempt, the Leitner way: a hit moves up at most one box per day and pushes the
 * review further away, a miss always sends it back to box 1, which is due the same day. A new
 * item starts in box 1, so the first good answer leaves it in box 2.
 */
export function review(attempt: Attempt | undefined, id: string, correct: boolean, on = day()): Attempt {
  const box = (correct
    ? Math.min(Math.max(...boxes), attempt?.last === on ? attempt.box : (attempt?.box ?? 1) + 1)
    : 1) as Box

  return {
    id,
    box,
    hits: (attempt?.hits ?? 0) + (correct ? 1 : 0),
    misses: (attempt?.misses ?? 0) + (correct ? 0 : 1),
    last: on,
    due: addDays(on, boxDelays[box]),
    // The counters keep those answers, so the attempt keeps saying it has them.
    ...(attempt?.includes ? { includes: attempt.includes } : {})
  }
}

/**
 * Applies one answer given `on` a date to whatever attempt is stored now, which may already
 * hold answers saved later by another tab. It adds exactly one hit or one miss. The practice
 * date never goes backwards: an answer older than the stored `last` is reviewed as if given on
 * that `last`, so it counts without promoting twice that day (a miss still sends it back to
 * box 1) and `due` stays the delay of its box after `last`, as `parse` requires.
 */
export function replayAnswer(attempt: Attempt | undefined, id: string, correct: boolean, on: string): Attempt {
  return review(attempt, id, correct, attempt && on < attempt.last ? attempt.last : on)
}

/** Due for review: its date has arrived. ISO dates compare as plain text. */
export const isDue = (attempt: Attempt, on = day()) => attempt.due <= on

/** A shuffled copy, Fisher-Yates: the content keeps its file order, the round does not. */
export function shuffle<T>(items: T[]): T[] {
  const copy = [...items]

  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[copy[i], copy[j]] = [copy[j]!, copy[i]!]
  }

  return copy
}

/**
 * A round of at most `size` items, the spaced repetition way: what has never been practised or
 * is due today goes first, the rest only fills what is left, and each group is shuffled so two
 * rounds are not the same list. `keyOf` drops repeats inside the round, which is how a verb is
 * asked at most once even though it has three forms.
 */
export function pickRound<T>(
  items: T[],
  attemptOf: (item: T) => Attempt | undefined,
  size: number,
  keyOf?: (item: T) => string
): T[] {
  const pending: T[] = []
  const later: T[] = []

  for (const item of items) {
    const attempt = attemptOf(item)

    ;(attempt && !isDue(attempt) ? later : pending).push(item)
  }

  const round = [...shuffle(pending), ...shuffle(later)]

  if (!keyOf) {
    return round.slice(0, size)
  }

  const seen = new Set<string>()

  return round.filter((item) => {
    const key = keyOf(item)

    if (seen.has(key)) {
      return false
    }

    seen.add(key)
    return true
  }).slice(0, size)
}

export const serialize = (progress: Progress) => JSON.stringify(progress, null, 2)

/**
 * An ISO date that also exists: "2026-13-45" has the shape but is not any day at all.
 * `Date` accepting it is not enough, because extra days overflow into the next month
 * ("2026-02-30" becomes March 2nd); it only counts if the day that comes out is the one
 * that went in.
 */
const isDate = (value: unknown) => typeof value === 'string'
  && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && new Date(`${value}T00:00:00Z`).toJSON()?.slice(0, 10) === value

/** Answers that were counted: a safe whole number of them, and never below zero. */
const isCount = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0

function isAttempt(value: unknown): value is Attempt {
  const attempt = value as Attempt

  return typeof value === 'object' && value !== null
    // An empty id names no exercise: it could never be found back.
    && typeof attempt.id === 'string' && attempt.id !== ''
    && (boxes as readonly unknown[]).includes(attempt.box)
    && isCount(attempt.hits) && isCount(attempt.misses)
    && isDate(attempt.last) && isDate(attempt.due)
    // `review()` schedules the next review exactly from the box delay.
    && attempt.due === addDays(attempt.last, boxDelays[attempt.box])
    && (attempt.includes === undefined || (Array.isArray(attempt.includes)
      && attempt.includes.every(key => typeof key === 'string' && key !== '')))
}

/** Combines progress without adding answer counters from the same attempt twice. */
export function merge(current: Progress, imported: Progress): Progress {
  const merged = { ...current }

  for (const [id, attempt] of Object.entries(imported)) {
    const existing = merged[id]
    const answers = attempt.hits + attempt.misses
    const existingAnswers = existing ? existing.hits + existing.misses : -1

    if (!existing || attempt.last > existing.last || (attempt.last === existing.last && answers > existingAnswers)) {
      merged[id] = attempt
    }
  }

  return merged
}

/**
 * Reads a stored or imported progress. The file is chosen by whoever uses the site, so it is
 * checked in full: if it is not an object of attempts it is rejected; individual corrupt
 * attempts are dropped instead of bringing the whole import down.
 * Only imports reject future practice: correcting this device's clock must not erase progress.
 */
export function parse(json: string, { rejectFuture = false } = {}): Progress {
  const data: unknown = JSON.parse(json)

  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    throw new Error('El fichero no es un progreso exportado')
  }

  const entries = Object.entries(data).filter(([id, attempt]) => isAttempt(attempt) && attempt.id === id
    // A device with a different timezone can be one local day behind the exporter.
    && (!rejectFuture || attempt.last <= addDays(day(), 1)))

  if (entries.length === 0) {
    throw new Error('El fichero no tiene ningún intento válido')
  }

  return upgradeSpeaking(Object.fromEntries(entries) as Progress)
}

/**
 * Speaking ids carry the form of the example, so relabelling an example (an affirmative that
 * was tagged as negative) renames its item. Attempts stored or exported under the old form move
 * to the current id, and `merge` keeps a single attempt if both ids were practised.
 */
function upgradeSpeaking(progress: Progress): Progress {
  const kept: Progress = {}
  const moved: Progress[] = []

  for (const [id, attempt] of Object.entries(progress)) {
    const current = legacySpeakingIds.get(id)

    if (current) {
      moved.push({ [current]: { ...attempt, id: current } })
    } else {
      kept[id] = attempt
    }
  }

  return moved.reduce(merge, kept)
}

/** Without a readable localStorage (SSR, blocked storage, a test with no DOM) progress is empty. */
export function load(): Progress {
  try {
    // Reading the storage is what throws when the browser blocks it (SecurityError), so it
    // goes inside the try along with the parsing: this runs in `onMounted` on every page
    // that shows progress, and an exception here would leave them all blank.
    const stored = typeof localStorage === 'undefined' ? null : localStorage.getItem(storageKey)

    return stored ? parse(stored) : {}
  } catch {
    // An unreadable progress cannot leave the site stuck: start from scratch.
    return {}
  }
}

/**
 * Saving is the only thing that can fail for outside reasons: full storage, Safari private
 * mode or a browser blocking the storage make it throw. It returns whether the browser accepted
 * the write so the caller can keep a volatile copy without breaking correction.
 */
export function save(progress: Progress): boolean {
  try {
    if (typeof localStorage === 'undefined') {
      return false
    }

    localStorage.setItem(storageKey, serialize(progress))
    return true
  } catch {
    return false
  }
}

/** Deletes the stored progress and says whether that worked, as `removeUnavailable` does. */
export function removeProgress(): boolean {
  return removeStored(storageKey)
}

/** Which keys a reset managed to delete: each one can be refused on its own. */
export interface ClearResult {
  progress: boolean
  unavailable: boolean
}

/**
 * Wipes the stored progress and unavailable clips: both keys disappear instead of being left as
 * empty objects, so a reset reads back as "nothing stored". It only touches the storage, and it
 * tries both keys even if the browser refuses the first: the caller updates whatever it keeps in
 * memory for the keys that are really gone.
 */
export function clear(): ClearResult {
  const progress = removeProgress()
  const unavailable = removeUnavailable()

  return { progress, unavailable }
}

export const itemKinds = ['frases', 'verbos', 'reading', 'clips', 'speaking'] as const

export type ItemKind = typeof itemKinds[number]

export const itemKindLabels: Record<ItemKind, string> = {
  frases: 'Frases',
  verbos: 'Verbos',
  reading: 'Reading',
  clips: 'Clips',
  speaking: 'Speaking'
}

/** What can be reviewed: an exercise of any section, tagged with the section it comes from. */
export interface Item extends Exercise {
  kind: ItemKind
  /** Clips only: the video the sentence comes from, so the review can play it back. */
  clip?: Clip
  /** Reading only: Reading.id the question comes from, so the review can show its text. */
  readingId?: string
}

/** What a verb can be asked about, and the tense each question counts towards. */
export const verbForms = [
  { key: 'past', label: 'Pasado simple', tenseId: 'past-simple', of: (verb: Verb) => verb.past },
  { key: 'participle', label: 'Participio', tenseId: 'present-perfect', of: (verb: Verb) => verb.participle },
  {
    key: 'third',
    label: 'Present Simple, 3.ª persona (he / she / it)',
    tenseId: 'present-simple',
    of: (verb: Verb) => thirdPerson(verb.infinitive)
  }
] as const

export type VerbForm = typeof verbForms[number]

// Ids carry the section in front so they do not clash across sections and so the exercise
// can be found back from localStorage. They are built here, which is where they are read back.
export const frasesItemId = (exercise: Exercise) => `frases:${exercise.id}`
export const verbItemId = (verb: Verb, form: VerbForm) => `verbos:${verb.infinitive}:${form.key}`
export const readingItemId = (reading: Reading, question: Question) => `reading:${reading.id}:${question.id}`
export const clipItemId = (clip: Clip, exercise: Exercise) => `clips:${clip.id}:${exercise.id}`
export const speakingItemId = (tense: Tense, example: Example) => `speaking:${tense.id}:${example.form}:${example.en}`

/** Id of a speaking example under any other form -> its current id. */
const legacySpeakingIds = new Map(tenses.flatMap(tense => tense.examples.flatMap(example => forms
  .filter(form => form !== example.form)
  .map(form => [speakingItemId(tense, { ...example, form }), speakingItemId(tense, example)] as const))))

type ClipIndexItem = { id: string, tenseId: string }

let itemCache: Item[] | undefined
let byId: Map<string, Item> | undefined
export const itemsVersion = ref(0)

function buildItems(clips?: Clip[]): Item[] {
  const clipItems = clips
    ? clips.flatMap(clip => clip.exercises.map(exercise => ({
        ...exercise,
        id: clipItemId(clip, exercise),
        kind: 'clips' as const,
        clip
      })))
    : (clipIndex as ClipIndexItem[]).map(item => ({
        id: item.id,
        kind: 'clips' as const,
        tenseId: item.tenseId,
        prompt: '',
        solution: ''
      }))

  return [
    ...exercises.map(exercise => ({ ...exercise, id: frasesItemId(exercise), kind: 'frases' as const })),
    ...verbs.flatMap(verb => verbForms.map(form => ({
      id: verbItemId(verb, form),
      kind: 'verbos' as const,
      tenseId: form.tenseId,
      prompt: `${form.label} de «${verb.infinitive}» (${verb.es})`,
      solution: form.of(verb)
    }))),
    ...readings.flatMap(reading => reading.questions.map(question => ({
      id: readingItemId(reading, question),
      kind: 'reading' as const,
      readingId: reading.id,
      // Reading questions do not drill any particular tense: they only count by section.
      tenseId: '',
      prompt: question.question,
      options: question.options,
      solution: question.answer,
      explanation: question.explanation
    }))),
    ...tenses.flatMap(tense => tense.examples.map(example => ({
      id: speakingItemId(tense, example),
      kind: 'speaking' as const,
      tenseId: tense.id,
      prompt: example.en,
      solution: example.en
    }))),
    ...clipItems
  ]
}

/** Builds review items on first use; clip pages replace the light index with full exercises. */
export function items() {
  if (!itemCache) {
    itemCache = buildItems()
    byId = new Map(itemCache.map(item => [item.id, item]))
  }

  return itemCache
}

/** Replaces the light clip index after a clip page has loaded the full corpus. */
export function setClipItems(clips: Clip[]) {
  itemCache = buildItems(clips)
  byId = new Map(itemCache.map(item => [item.id, item]))
  itemsVersion.value++
}

/** Back to the light clip index, as on a fresh visit that has not downloaded the clips yet. */
export function forgetClipItems() {
  itemCache = undefined
  byId = undefined
  itemsVersion.value++
}

/** The exercise of a stored attempt, or nothing if that content no longer exists. */
export const itemById = (id: string) => {
  return (byId ?? (items(), byId))!.get(id)
}

export const itemsOfKind = (kind: ItemKind) => items().filter(item => item.kind === kind)

export const itemsOfTense = (tenseId: string) => items().filter(item => item.tenseId === tenseId)
