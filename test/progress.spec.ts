import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { defineComponent } from 'vue'
import DefaultLayout from '../app/layouts/default.vue'
import TensePractice from '../app/pages/frases/[tiempo].vue'
import Progreso from '../app/pages/progreso.vue'
import Repaso from '../app/pages/repaso.vue'
import { useProgress } from '../app/composables/useProgress'
import { exercisesOf, formLabels, readingById, tenseById, tenses, type Question } from '../app/utils/content'
import { formOf } from '../app/utils/explain'
import {
  addDays,
  clear,
  clipItemId,
  day,
  forgetClipItems,
  frasesItemId,
  isDue,
  items,
  itemById,
  itemKindLabels,
  itemKinds,
  itemsOfKind,
  itemsOfTense,
  load,
  merge,
  parse,
  pickRound,
  readingItemId,
  removeProgress,
  replayAnswer,
  review,
  save,
  serialize,
  speakingItemId,
  storageKey,
  type Attempt,
  type Progress
} from '../app/utils/progress'
import { clipFiles as lazyClipFiles, forgetClips } from '../app/utils/clips'
import { clips } from './fixtures/clips'
import { relabelled } from './fixtures/relabelled'
import { clearUnavailable, loadUnavailable, removeUnavailable, saveUnavailable, unavailable, unavailableKey } from '../app/utils/unavailable'

const today = '2026-08-14'

describe('review', () => {
  it('starts a new item in box 2 when it is answered right', () => {
    const attempt = review(undefined, 'frases:present-simple-001', true, today)

    expect(attempt).toEqual({
      id: 'frases:present-simple-001',
      box: 2,
      hits: 1,
      misses: 0,
      last: today,
      due: '2026-08-16'
    })
  })

  it('promotes one box at a time and stops at the third', () => {
    const first = review(undefined, 'x', true, today)
    const second = review(first, 'x', true, addDays(today, 2))
    const third = review(second, 'x', true, addDays(today, 7))

    expect([first.box, second.box, third.box]).toEqual([2, 3, 3])
    expect(second.due).toBe(addDays(addDays(today, 2), 7))
    expect(third.hits).toBe(3)
  })

  it('promotes only once per day and keeps counting the hits', () => {
    const first = review(undefined, 'x', true, today)
    const second = review(first, 'x', true, today)
    const third = review(second, 'x', true, addDays(today, 1))

    expect(second).toMatchObject({ box: 2, hits: 2, due: addDays(today, 2) })
    expect(third).toMatchObject({ box: 3, hits: 3 })
  })

  it('sends a failed item back to the first box, due the same day', () => {
    const mastered = review(review(undefined, 'x', true, today), 'x', true, addDays(today, 2))
    const failed = review(mastered, 'x', false, today)

    expect(mastered.box).toBe(3)
    expect(failed.box).toBe(1)
    expect(failed.due).toBe(today)
    expect(failed.misses).toBe(1)
    // The right answers are not forgotten, only the box goes back.
    expect(failed.hits).toBe(mastered.hits)
  })

  it('keeps a failed item in the review queue and a right one out of it', () => {
    expect(isDue(review(undefined, 'x', false, today), today)).toBe(true)
    expect(isDue(review(undefined, 'x', true, today), today)).toBe(false)
  })

  it('brings an item back once its date arrives', () => {
    const attempt = review(undefined, 'x', true, today)

    expect(isDue(attempt, addDays(today, 1))).toBe(false)
    expect(isDue(attempt, addDays(today, 2))).toBe(true)
  })
})

describe('replayAnswer', () => {
  const stored = review(review(undefined, 'x', true, today), 'x', true, addDays(today, 2))

  it('reviews a first answer like `review`', () => {
    expect(replayAnswer(undefined, 'x', false, today)).toEqual(review(undefined, 'x', false, today))
  })

  it('reviews on the answer date when it is not older than the stored attempt', () => {
    expect(replayAnswer(stored, 'x', true, addDays(today, 9))).toEqual(review(stored, 'x', true, addDays(today, 9)))
    expect(replayAnswer(stored, 'x', false, stored.last)).toEqual(review(stored, 'x', false, stored.last))
  })

  it('keeps the latest practice date and a valid due date for an older answer', () => {
    const hit = replayAnswer(stored, 'x', true, today)
    const miss = replayAnswer(stored, 'x', false, today)

    expect(stored).toMatchObject({ box: 3, hits: 2, misses: 0 })
    // A hit counts without promoting again the day the attempt was last practised.
    expect(hit).toEqual({ id: 'x', box: 3, hits: 3, misses: 0, last: stored.last, due: addDays(stored.last, 7) })
    expect(miss).toEqual({ id: 'x', box: 1, hits: 2, misses: 1, last: stored.last, due: stored.last })
    expect(parse(serialize({ x: hit, y: { ...miss, id: 'y' } }))).toEqual({ x: hit, y: { ...miss, id: 'y' } })
  })
})

describe('addDays', () => {
  it('counts calendar days across months and years', () => {
    expect(addDays('2026-08-14', 0)).toBe('2026-08-14')
    expect(addDays('2026-08-30', 7)).toBe('2026-09-06')
    expect(addDays('2026-12-28', 7)).toBe('2027-01-04')
    // Spring forward in Europe: a day is still a day.
    expect(addDays('2027-03-27', 2)).toBe('2027-03-29')
  })
})

describe('pickRound', () => {
  const numbers = Array.from({ length: 18 }, (_, index) => index)
  /** Practised today and not due again until the day after tomorrow. */
  const reviewed = (id: number) => review(undefined, String(id), true, day())

  it('cuts the round to the size asked for, with no repeats inside it', () => {
    const round = pickRound(numbers, () => undefined, 10)

    expect(round).toHaveLength(10)
    expect(new Set(round).size).toBe(10)
    expect(round.every(number => numbers.includes(number))).toBe(true)
  })

  it('takes everything when there is less than a round', () => {
    expect(pickRound([1, 2, 3], () => undefined, 10).sort()).toEqual([1, 2, 3])
  })

  it('puts what is due today before what is not, and fills up with the rest', () => {
    // Everything is reviewed except number 7, which is the only pending one.
    const round = pickRound(numbers, number => (number === 7 ? undefined : reviewed(number)), 10)

    expect(round[0]).toBe(7)
    expect(round).toHaveLength(10)
    expect(new Set(round).size).toBe(10)
  })

  it('brings back today what was missed today', () => {
    const missed = review(undefined, '3', false, day())

    expect(isDue(missed)).toBe(true)
    expect(pickRound(numbers, number => (number === 3 ? missed : reviewed(number)), 10)[0]).toBe(3)
  })

  it('draws a different round each time', () => {
    const rounds = Array.from({ length: 10 }, () => pickRound(numbers, () => undefined, 10).join())

    expect(new Set(rounds).size, 'diez rondas idénticas').toBeGreaterThan(1)
  })

  it('keeps one item per key when asked to', () => {
    const round = pickRound(numbers, () => undefined, 10, number => String(number % 4))

    expect(round).toHaveLength(4)
    expect(new Set(round.map(number => number % 4)).size).toBe(4)
  })
})

describe('parse', () => {
  const attempt: Attempt = { id: 'x', box: 2, hits: 1, misses: 0, last: today, due: '2026-08-16' }

  it('reads back what serialize wrote', () => {
    expect(parse(serialize({ x: attempt }))).toEqual({ x: attempt })
  })

  it('reads back every attempt produced by review', () => {
    const box1 = review(undefined, 'box-1', false, today)
    const box2 = review(undefined, 'box-2', true, today)
    const box3 = review(box2, 'box-3', true, addDays(today, 2))

    const progress = { [box1.id]: box1, [box2.id]: box2, [box3.id]: box3 }

    expect(parse(serialize(progress))).toEqual(progress)
  })

  it('rejects an empty progress', () => {
    expect(() => parse('{}')).toThrow('El fichero no tiene ningún intento válido')
  })

  it('drops the entries that are not attempts', () => {
    const json = JSON.stringify({
      x: attempt,
      y: { id: 'y', box: 9, hits: 1, misses: 0, last: today, due: today },
      z: { id: 'z', box: 1, hits: 1, misses: 0, last: 'ayer', due: today },
      w: 'nope',
      // The date has the right shape but does not exist: it would keep the item out of the
      // queue forever, because dates are compared as text.
      u: { id: 'u', box: 1, hits: 1, misses: 0, last: today, due: '2026-13-45' },
      // February 30th does not exist either, and `Date` does not reject it: it overflows to
      // March 2nd, so the stored date would not be the one that was imported.
      t: { id: 't', box: 1, hits: 1, misses: 0, last: today, due: '2026-02-30' },
      // The key has to match the id inside, or the item could never be found again.
      v: { ...attempt }
    })

    expect(Object.keys(parse(json))).toEqual(['x'])
  })

  // No progress exported by the site can hold these, and they would show up on /progreso as
  // negative or fractional statistics, or as an item due before it was ever practised.
  it('drops impossible counters, empty ids and a review due before the practice', () => {
    const json = JSON.stringify({
      'x': attempt,
      'a': { ...attempt, id: 'a', hits: -4 },
      'b': { ...attempt, id: 'b', misses: -1 },
      'c': { ...attempt, id: 'c', hits: 1.5 },
      'd': { ...attempt, id: 'd', misses: Number.NaN },
      'e': { ...attempt, id: 'e', hits: Number.POSITIVE_INFINITY },
      'f': { ...attempt, id: 'f', due: '2026-08-13' },
      '': { ...attempt, id: '' }
    })

    expect(Object.keys(parse(json))).toEqual(['x'])
  })

  it('drops unsafe counters and due dates that do not match the Leitner box', () => {
    const json = JSON.stringify({
      valid: { ...attempt, id: 'valid' },
      unsafeHits: { ...attempt, id: 'unsafeHits', hits: Number.MAX_SAFE_INTEGER + 1 },
      unsafeMisses: { ...attempt, id: 'unsafeMisses', misses: Number.MAX_SAFE_INTEGER + 1 },
      box1: { ...attempt, id: 'box1', box: 1, due: addDays(today, 1) },
      box2: { ...attempt, id: 'box2', box: 2, due: addDays(today, 1) },
      box3: { ...attempt, id: 'box3', box: 3, due: addDays(today, 2) }
    })

    expect(Object.keys(parse(json))).toEqual(['valid'])
  })

  it('rejects a file containing only impossible Leitner states', () => {
    const json = JSON.stringify({
      unsafe: { ...attempt, id: 'unsafe', hits: Number.MAX_SAFE_INTEGER + 1 },
      wrongDue: { ...attempt, id: 'wrongDue', box: 3, due: addDays(today, 2) }
    })

    expect(() => parse(json)).toThrow('El fichero no tiene ningún intento válido')
  })

  it('keeps zeroed counters and a review due the same day', () => {
    const json = JSON.stringify({
      x: { ...attempt, box: 1, hits: 0, misses: 0, due: attempt.last }
    })

    expect(Object.keys(parse(json))).toEqual(['x'])
  })

  it('reads the answers an attempt already includes and drops a malformed list', () => {
    const attempt = review(undefined, 'x', true, '2026-01-10')
    const read = parse(serialize({
      x: { ...attempt, includes: ['a'] },
      y: { ...attempt, id: 'y', includes: [''] },
      z: { ...attempt, id: 'z', includes: 'a' as unknown as string[] }
    }))

    expect(read).toEqual({ x: { ...attempt, includes: ['a'] } })
    expect(review(read.x, 'x', false, '2026-01-11').includes).toEqual(['a'])
  })

  it('keeps a leap day, which does exist', () => {
    const json = JSON.stringify({ x: { ...attempt, box: 1, last: '2024-02-29', due: '2024-02-29' } })

    expect(Object.keys(parse(json))).toEqual(['x'])
  })

  it('keeps attempts up to tomorrow and drops later dates', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(`${today}T12:00:00Z`))
    onTestFinished(() => vi.useRealTimers())

    const json = JSON.stringify({
      today: { ...attempt, id: 'today', last: today, due: addDays(today, 2) },
      yesterday: { ...attempt, id: 'yesterday', last: addDays(today, -1), due: addDays(today, 1) },
      tomorrow: { ...attempt, id: 'tomorrow', last: addDays(today, 1), due: addDays(today, 3) },
      future: { ...attempt, id: 'future', last: addDays(today, 2), due: addDays(today, 4) }
    })

    expect(Object.keys(parse(json, { rejectFuture: true }))).toEqual(['today', 'yesterday', 'tomorrow'])
  })

  it('rejects a file containing only attempts dated after tomorrow', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(`${today}T12:00:00Z`))
    onTestFinished(() => vi.useRealTimers())

    const future = { ...attempt, last: addDays(today, 2), due: addDays(today, 4) }

    expect(() => parse(JSON.stringify({ x: future }), { rejectFuture: true }))
      .toThrow('El fichero no tiene ningún intento válido')
  })

  it('rejects what is not an exported progress', () => {
    expect(() => parse('[]')).toThrow()
    expect(() => parse('null')).toThrow()
    expect(() => parse(JSON.stringify({ x: 'nope' }))).toThrow()
    expect(() => parse('not json')).toThrow()
  })
})

describe('merge', () => {
  const current: Attempt = { id: 'x', box: 1, hits: 1, misses: 0, last: today, due: today }

  it('keeps current attempts and adds imported ids', () => {
    const imported: Attempt = { id: 'y', box: 2, hits: 1, misses: 0, last: today, due: '2026-08-16' }

    expect(merge({ x: current }, { y: imported })).toEqual({ x: current, y: imported })
  })

  it('chooses the latest attempt and breaks equal dates by total answers', () => {
    const newer: Attempt = { ...current, box: 2, hits: 2, last: '2026-08-15', due: '2026-08-17' }
    const moreAnswers: Attempt = { ...current, hits: 2, misses: 1 }

    expect(merge({ x: current }, { x: newer }).x).toEqual(newer)
    expect(merge({ x: current }, { x: moreAnswers }).x).toEqual(moreAnswers)
  })

  it('is idempotent when importing the same progress twice', () => {
    const imported = { x: { ...current, hits: 2, last: '2026-08-15', due: '2026-08-17' } }

    expect(merge(merge({}, imported), imported)).toEqual(imported)
  })
})

describe('speaking examples whose form was relabelled', () => {
  beforeEach(() => localStorage.removeItem(storageKey))

  const ids = ({ tenseId, en, was }: typeof relabelled[number]) => {
    const tense = tenseById(tenseId)!
    const example = tense.examples.find(candidate => candidate.en === en)!

    return { legacy: speakingItemId(tense, { ...example, form: was }), current: speakingItemId(tense, example) }
  }

  it('moves every attempt stored under the old form to the current id, counters and schedule included', () => {
    const stored = Object.fromEntries(relabelled.map((example) => {
      const { legacy } = ids(example)
      const attempt = review(review(undefined, legacy, true, '2026-08-10'), legacy, true, today)

      return [legacy, attempt]
    }))

    const progress = parse(serialize(stored))

    expect(Object.keys(progress)).toEqual(relabelled.map(example => ids(example).current))

    for (const example of relabelled) {
      const { legacy, current } = ids(example)

      expect(progress[current]).toEqual({ ...stored[legacy], id: current })
      expect(itemById(current)?.kind).toBe('speaking')
    }
  })

  it('keeps a single attempt, the merge way, when the old and the current id were both practised', () => {
    const { legacy, current } = ids(relabelled[0]!)
    const older = review(undefined, legacy, false, '2026-08-13')
    const latest = review(undefined, current, true, today)
    const moreAnswers = { ...review(undefined, legacy, false, today), hits: 3 }

    expect(parse(serialize({ [older.id]: older, [latest.id]: latest }))).toEqual({ [current]: latest })
    expect(parse(serialize({ [latest.id]: latest, [moreAnswers.id]: moreAnswers })))
      .toEqual({ [current]: { ...moreAnswers, id: current } })
  })

  it('loads an attempt stored under the old form and saves it back under the current id only', async () => {
    const { legacy, current } = ids(relabelled[0]!)
    const attempt = review(undefined, legacy, false, today)

    localStorage.setItem(storageKey, serialize({ [legacy]: attempt }))

    const session = await progressSession()

    expect(session.attemptOf(current)).toEqual({ ...attempt, id: current })

    session.record(current, true)

    expect(Object.keys(JSON.parse(localStorage.getItem(storageKey)!))).toEqual([current])
    expect(load()[current]).toMatchObject({ hits: 1, misses: 1 })
  })

  it('imports an attempt exported under the old form without duplicating the current one', async () => {
    const { legacy, current } = ids(relabelled[0]!)
    const existing = review(undefined, current, true, '2026-08-13')
    const exported = review(undefined, legacy, false, today)

    save({ [current]: existing })

    const session = await progressSession()

    await expect(session.importFile(new File([serialize({ [legacy]: exported })], 'progress.json')))
      .resolves.toEqual({ status: 'imported', imported: 1, added: 0 })
    expect(load()).toEqual({ [current]: { ...exported, id: current } })
  })
})

describe('load and save', () => {
  // Only the progress key: clearing the whole localStorage would wipe unrelated state
  // (the colour mode, for one) that other tests in this run rely on.
  beforeEach(() => localStorage.removeItem(storageKey))

  it('survives a reload: what was failed is still due', () => {
    const failed = review(undefined, 'frases:present-simple-001', false, today)

    save({ [failed.id]: failed })

    const stored = load()

    expect(stored).toEqual({ [failed.id]: failed })
    expect(Object.values(stored).filter(attempt => isDue(attempt, today)).map(attempt => attempt.id))
      .toEqual(['frases:present-simple-001'])
  })

  it('serializes the progress as plain JSON under a single key', () => {
    const attempt = review(undefined, 'x', true, today)

    expect(save({ x: attempt })).toBe(true)

    expect(JSON.parse(localStorage.getItem(storageKey)!)).toEqual({ x: attempt })
  })

  it('starts from scratch when what is stored is not readable', () => {
    localStorage.setItem(storageKey, '{ broken')

    expect(load()).toEqual({})
  })

  // With full storage, or in Safari private mode, setItem throws. It saves on every answer,
  // so letting the exception bubble up would leave the round dead halfway through.
  it('reports when the browser refuses to store the progress', () => {
    const setItem = refuseToStore()

    expect(save({ x: review(undefined, 'x', true, today) })).toBe(false)
    expect(setItem).toHaveBeenCalled()
  })

  // A browser that blocks the storage of the site throws on reading too, and `load` runs in
  // the `onMounted` of every page that shows progress: it degrades to an empty progress
  // instead of leaving them all blank.
  it('starts empty when the browser blocks reading the storage', () => {
    const getItem = vi.spyOn(localStorage, 'getItem').mockImplementation(() => {
      throw new DOMException('the storage of this site is blocked', 'SecurityError')
    })

    onTestFinished(() => getItem.mockRestore())

    expect(load()).toEqual({})
    expect(getItem).toHaveBeenCalled()
  })

  it('reports each key that clear deletes, an absent one included', () => {
    save({ x: review(undefined, 'x', true, today) })
    saveUnavailable(['video-id'])

    expect(clear()).toEqual({ progress: true, unavailable: true })
    expect(localStorage.getItem(storageKey)).toBeNull()
    expect(localStorage.getItem(unavailableKey)).toBeNull()

    // Nothing stored any more: deleting it again is a success, not an error.
    expect(clear()).toEqual({ progress: true, unavailable: true })
    expect(removeProgress()).toBe(true)
    expect(removeUnavailable()).toBe(true)
  })

  it.each([storageKey, unavailableKey])('reports the key the browser refuses to delete (%s) and still deletes the other', (refused) => {
    const attempt = review(undefined, 'x', true, today)

    save({ x: attempt })
    saveUnavailable(['video-id'])
    refuseToRemove(refused)
    onTestFinished(() => clearUnavailable())

    expect(clear()).toEqual({ progress: refused !== storageKey, unavailable: refused !== unavailableKey })
    expect(removeProgress()).toBe(refused !== storageKey)
    expect(removeUnavailable()).toBe(refused !== unavailableKey)
    expect(load()).toEqual(refused === storageKey ? { x: attempt } : {})
    expect(localStorage.getItem(unavailableKey)).toBe(refused === unavailableKey ? '["video-id"]' : null)
  })

  // Site storage blocked: reading throws as well, so nothing stored can come back on reload.
  it('counts a removal as done when the storage cannot even be read', () => {
    save({ x: review(undefined, 'x', true, today) })
    saveUnavailable(['video-id'])
    blockStorage()

    expect(clear()).toEqual({ progress: true, unavailable: true })
    expect(load()).toEqual({})
    expect(loadUnavailable()).toEqual([])
  })

  // The "Recuperar clips ocultos" button: the clips come back for this session all the same.
  it('restores the hidden clips in memory even when their key cannot be deleted', () => {
    saveUnavailable(['video-id'])
    unavailable.value = ['video-id']
    refuseToRemove(unavailableKey)
    onTestFinished(() => clearUnavailable())

    clearUnavailable()

    expect(unavailable.value).toEqual([])
    expect(loadUnavailable()).toEqual(['video-id'])
  })
})

/**
 * Full storage, or Safari private mode: setItem throws on every answer. It is undone when the
 * test ends, whatever happens, or the rest would be left unable to save.
 */
function refuseToStore() {
  const setItem = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
    throw new DOMException('exceeded the quota', 'QuotaExceededError')
  })

  onTestFinished(() => setItem.mockRestore())

  return setItem
}

/**
 * A browser that refuses to delete one key: removeItem throws for it and works for the rest. It is
 * undone when the test ends, and the returned spy can undo it sooner to retry.
 */
function refuseToRemove(key: string) {
  const original = localStorage.removeItem.bind(localStorage)
  // On the instance, as the other storage stubs: the test DOM does not route it through Storage.prototype.
  const removeItem = vi.spyOn(localStorage, 'removeItem').mockImplementation((removed) => {
    if (removed === key) {
      throw new DOMException('the storage of this site is blocked', 'SecurityError')
    }

    original(removed)
  })

  onTestFinished(() => removeItem.mockRestore())

  return removeItem
}

/**
 * Site storage blocked entirely (Chrome or Safari with cookies off): every access throws a
 * SecurityError, reads included. It is undone when the test ends, and the returned function can
 * undo it sooner.
 */
function blockStorage() {
  const blocked = () => {
    throw new DOMException('the storage of this site is blocked', 'SecurityError')
  }
  const spies = [
    vi.spyOn(localStorage, 'getItem').mockImplementation(blocked),
    vi.spyOn(localStorage, 'setItem').mockImplementation(blocked),
    vi.spyOn(localStorage, 'removeItem').mockImplementation(blocked)
  ]
  const restore = () => spies.forEach(spy => spy.mockRestore())

  onTestFinished(restore)

  return restore
}

async function progressSession() {
  let session!: ReturnType<typeof useProgress>
  const Harness = defineComponent({
    setup() {
      session = useProgress()
      return () => null
    }
  })
  const page = await mountSuspended(Harness)

  await flushPromises()
  onTestFinished(() => {
    session.reset()
    page.unmount()
  })

  return session
}

describe('future-dated stored progress', () => {
  const future = review(undefined, 'x', true, addDays(today, 3))

  beforeEach(() => {
    localStorage.removeItem(storageKey)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(`${today}T12:00:00`))
    onTestFinished(() => {
      localStorage.removeItem(storageKey)
      vi.useRealTimers()
    })
  })

  it('loads attempts dated three days ahead of the device clock', () => {
    save({ x: future })

    expect(load()).toEqual({ x: future })
  })

  it('preserves a future attempt unchanged when recording another exercise', async () => {
    save({ x: future })

    const session = await progressSession()

    session.record('y', true)

    expect(JSON.parse(localStorage.getItem(storageKey)!)).toEqual({
      x: future,
      y: review(undefined, 'y', true, today)
    })
  })

  it('includes future stored attempts in the session export', async () => {
    save({ x: future })

    const session = await progressSession()
    let exported!: Blob

    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
      exported = blob
      return 'blob:progress'
    })
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined)
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
    onTestFinished(() => vi.restoreAllMocks())

    session.exportFile()

    expect(JSON.parse(await exported.text())).toEqual({ x: future })
  })

  it('keeps a future stored attempt out of the review queue until its due date', async () => {
    const id = frasesItemId(exercisesOf('present-simple')[0]!)
    const attempt = { ...future, id }

    save({ [id]: attempt })

    const session = await progressSession()

    expect(session.attemptOf(id)).toEqual(attempt)
    expect(session.pending.value).toEqual([])

    vi.setSystemTime(new Date(`${attempt.due}T12:00:00`))
    document.dispatchEvent(new Event('visibilitychange'))
    await flushPromises()

    expect(session.pending.value.map(item => item.id)).toEqual([id])
  })

  it('drops future attempts from a mixed import and keeps the rest', async () => {
    const session = await progressSession()
    const valid = review(undefined, 'y', true, today)

    await expect(session.importFile(new File([serialize({ x: future, y: valid })], 'progress.json')))
      .resolves.toEqual({ status: 'imported', imported: 1, added: 1 })

    expect(load()).toEqual({ y: valid })
  })
})

describe('volatile progress', () => {
  beforeEach(async () => {
    localStorage.removeItem(storageKey)

    // The composable is a session singleton, so also clear memory left by the preceding test.
    const session = await progressSession()

    session.reset()
  })

  it('keeps consecutive answers in memory and includes them in the session export', async () => {
    const session = await progressSession()

    refuseToStore()
    session.record('x', true)
    session.record('y', false)

    expect(session.attemptOf('x')).toMatchObject({ hits: 1, misses: 0 })
    expect(session.attemptOf('y')).toMatchObject({ hits: 0, misses: 1 })

    let exported!: Blob

    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
      exported = blob
      return 'blob:progress'
    })
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined)
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)

    session.exportFile()

    expect(Object.keys(parse(await exported.text()))).toEqual(['x', 'y'])
  })

  it('keeps accumulating answers to the same exercise while writes fail', async () => {
    const session = await progressSession()

    refuseToStore()
    session.record('x', true)
    session.record('x', false)

    expect(session.attemptOf('x')).toMatchObject({ hits: 1, misses: 1 })
  })

  it('keeps an imported attempt when the import and next answer cannot be stored', async () => {
    const session = await progressSession()
    const imported = review(undefined, 'x', false, today)

    refuseToStore()
    await session.importFile(new File([serialize({ x: imported })], 'progress.json'))
    session.record('y', true)

    expect(session.attemptOf('x')).toEqual(imported)
    expect(session.attemptOf('y')).toMatchObject({ hits: 1, misses: 0 })
  })

  it('does not change existing progress when an import has no valid attempts', async () => {
    const session = await progressSession()

    session.record('x', false)
    const existing = session.attemptOf('x')!
    const invalid = { ...existing, hits: Number.MAX_SAFE_INTEGER + 1 }

    await expect(session.importFile(new File([serialize({ x: invalid })], 'progress.json')))
      .rejects.toThrow('El fichero no tiene ningún intento válido')

    expect(session.attemptOf('x')).toEqual(existing)
    expect(load()).toEqual({ x: existing })
  })

  it('persists volatile progress with newer stored attempts when storage recovers', async () => {
    const session = await progressSession()
    const setItem = vi.spyOn(localStorage, 'setItem').mockImplementationOnce(() => {
      throw new DOMException('exceeded the quota', 'QuotaExceededError')
    })

    onTestFinished(() => setItem.mockRestore())
    session.record('x', true)
    expect(session.persistenceFailed.value).toBe(true)

    const elsewhere = review(undefined, 'y', false, today)

    localStorage.setItem(storageKey, serialize({ y: elsewhere }))
    session.record('z', true)

    expect(load()).toEqual({ x: session.attemptOf('x')!, y: elsewhere, z: session.attemptOf('z')! })
    expect(session.persistenceFailed.value).toBe(false)
  })

  it('does not resurrect volatile attempts after another tab resets progress', async () => {
    const session = await progressSession()
    const setItem = refuseToStore()

    session.record('x', true)
    setItem.mockRestore()
    localStorage.removeItem(storageKey)
    window.dispatchEvent(new StorageEvent('storage', { key: storageKey, newValue: null }))
    session.record('y', true)

    expect(Object.keys(load())).toEqual(['y'])
  })

  /** What another tab writing progress looks like from this one: the storage and its event. */
  function otherTabSaves(progress: Progress) {
    save(progress)
    window.dispatchEvent(new StorageEvent('storage', { key: storageKey, newValue: serialize(progress), storageArea: localStorage }))
  }

  /** The storage event of the last write, delivered again (browsers do not promise only one). */
  function storageEventAgain() {
    window.dispatchEvent(new StorageEvent('storage', { key: storageKey, newValue: localStorage.getItem(storageKey), storageArea: localStorage }))
  }

  // The bug: recovery merged the unsaved snapshot by attempt, and on the same day with as many
  // answers on each side the stored attempt won, so the miss vanished and the warning cleared.
  it('keeps the answers of both tabs to the same exercise when storage recovers', async () => {
    const on = day()
    const shared = review(undefined, 'x', true, on)

    save({ x: shared })

    const session = await progressSession()
    const setItem = refuseToStore()

    session.record('x', false)
    expect(session.persistenceFailed.value).toBe(true)
    setItem.mockRestore()

    otherTabSaves({ x: review(shared, 'x', true, on) })
    expect(session.attemptOf('x')).toMatchObject({ hits: 2, misses: 1 })

    session.record('y', true)

    expect(load().x).toMatchObject({ hits: 2, misses: 1 })
    expect(session.attemptOf('x')).toEqual(load().x)
    expect(session.persistenceFailed.value).toBe(false)
    expect(parse(localStorage.getItem(storageKey)!)).toEqual(load())
  })

  it('counts every answer once across repeated failed writes and storage events', async () => {
    const on = day()
    const exercise = itemById(frasesItemId(exercisesOf('present-simple')[0]!))!
    const id = exercise.id
    const shared = review(undefined, id, true, on)

    save({ [id]: shared })

    const session = await progressSession()
    let setItem = refuseToStore()

    session.record(id, false)
    session.record(id, true)
    session.record(id, false)
    setItem.mockRestore()

    otherTabSaves({ [id]: review(shared, id, true, on) })
    storageEventAgain()
    storageEventAgain()

    const expected = { hits: 3, misses: 2 }

    expect(session.attemptOf(id)).toMatchObject(expected)
    expect(session.statsOf([exercise])).toMatchObject({ practiced: 1, ...expected })

    // A retry that fails again keeps the queue as it was, without counting it twice.
    setItem = refuseToStore()
    session.record('y', true)
    setItem.mockRestore()
    storageEventAgain()

    expect(session.attemptOf(id)).toMatchObject(expected)
    expect(load()[id]).toMatchObject({ hits: 2, misses: 0 })
    expect(session.persistenceFailed.value).toBe(true)

    session.record('z', false)

    expect(load()[id]).toMatchObject(expected)
    expect(load().y).toMatchObject({ hits: 1, misses: 0 })
    expect(load().z).toMatchObject({ hits: 0, misses: 1 })
    expect(session.persistenceFailed.value).toBe(false)

    // Once saved, the answers are in storage and nothing is left to replay on top of it.
    storageEventAgain()
    session.record('w', true)

    expect(session.attemptOf(id)).toMatchObject(expected)
    expect(session.statsOf([exercise])).toMatchObject(expected)
    expect(load()[id]).toMatchObject(expected)
  })

  it('keeps the latest practice date when an unsaved answer is older than the stored one', async () => {
    const session = await progressSession()

    vi.useFakeTimers({ toFake: ['Date'] })
    onTestFinished(() => vi.useRealTimers())
    vi.setSystemTime(new Date(`${today}T12:00:00`))

    const shared = review(undefined, 'x', true, addDays(today, -1))

    save({ x: shared })
    session.record('x', true)

    const setItem = refuseToStore()

    vi.setSystemTime(new Date(`${addDays(today, 1)}T12:00:00`))
    session.record('x', false)
    setItem.mockRestore()

    // Another tab practised it two days later, before this one could save its miss.
    const later = addDays(today, 3)

    vi.setSystemTime(new Date(`${later}T12:00:00`))
    otherTabSaves({ x: review(load().x, 'x', true, later) })
    session.record('y', true)

    const attempt = load().x!

    expect(attempt).toEqual({ id: 'x', box: 1, hits: 3, misses: 1, last: later, due: later })
    expect(session.attemptOf('x')).toEqual(attempt)
    expect(parse(localStorage.getItem(storageKey)!, { rejectFuture: true }).x).toEqual(attempt)
    expect(session.persistenceFailed.value).toBe(false)
  })

  it.each(['this tab', 'another tab'])('drops the answers queued before a reset from %s', async (where) => {
    save({ x: review(undefined, 'x', true, day()) })

    const session = await progressSession()
    const setItem = refuseToStore()

    session.record('x', false)
    session.record('y', false)
    setItem.mockRestore()

    if (where === 'this tab') {
      session.reset()
    } else {
      // As a `localStorage.clear()` arrives, without wiping the keys other tests rely on.
      localStorage.removeItem(storageKey)
      window.dispatchEvent(new StorageEvent('storage', { key: null, newValue: null, storageArea: localStorage }))
    }

    expect(session.persistenceFailed.value).toBe(false)
    otherTabSaves({ z: review(undefined, 'z', true, day()) })
    session.record('x', true)

    expect(load()).toEqual({ x: review(undefined, 'x', true, day()), z: review(undefined, 'z', true, day()) })
    expect(session.attemptOf('y')).toBeUndefined()
  })

  /** What `exportFile` downloads, read back as text. */
  async function exported(session: Awaited<ReturnType<typeof progressSession>>) {
    let blob!: Blob
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockImplementation((file) => {
      blob = file as Blob
      return 'blob:progress'
    })
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined)
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)

    onTestFinished(() => {
      createObjectURL.mockRestore()
      revokeObjectURL.mockRestore()
      click.mockRestore()
    })
    session.exportFile()

    return blob.text()
  }

  // A backup taken while saving failed already counts the queued answers: once another tab
  // restores and saves it, this tab must not replay them on top when its storage event comes.
  it('counts once the unsaved answers of a backup restored in another tab', async () => {
    const on = day()
    const shared = review(undefined, 'x', true, on)

    save({ x: shared })

    const session = await progressSession()
    const setItem = refuseToStore()

    session.record('x', false)
    setItem.mockRestore()

    const backup = await exported(session)

    expect(parse(backup).x).toMatchObject({ hits: 1, misses: 1, includes: [expect.any(String)] })

    // The other tab imports it: its own import merges the file with what is stored.
    otherTabSaves(merge(load(), parse(backup, { rejectFuture: true })))
    storageEventAgain()

    expect(session.attemptOf('x')).toMatchObject({ hits: 1, misses: 1 })

    session.record('y', true)

    expect(load().x).toEqual(review(shared, 'x', false, on))
    expect(session.attemptOf('x')).toEqual(load().x)
    expect(session.persistenceFailed.value).toBe(false)

    // Restoring the same backup again keeps a single copy of its answers.
    await session.importFile(new File([backup], 'progress.json'))
    storageEventAgain()

    expect(load().x).toMatchObject({ hits: 1, misses: 1 })
    expect(session.attemptOf('x')).toMatchObject({ hits: 1, misses: 1 })
  })

  it('still replays an unsaved answer when the restored backup lost the merge', async () => {
    const on = day()
    const shared = review(undefined, 'x', true, on)

    save({ x: shared })

    const session = await progressSession()
    const setItem = refuseToStore()

    session.record('x', false)
    setItem.mockRestore()

    const backup = await exported(session)
    // The other tab answered twice more before restoring it, so its attempt wins the merge.
    const elsewhere = review(review(shared, 'x', true, on), 'x', true, on)

    save({ x: elsewhere })
    otherTabSaves(merge(load(), parse(backup)))
    session.record('y', true)

    expect(load().x).toMatchObject({ hits: 3, misses: 1 })
    expect(load().x!.includes).toBeUndefined()
  })

  // The unsaved import replaced the attempt that counted the miss, so the backup does not hold
  // it: it must not list its key either, or this tab would skip the miss once it is restored.
  it('replays an unsaved answer that an unsaved import replaced before the backup', async () => {
    const on = day()
    const shared = review(undefined, 'x', true, on)
    const imported = review(review(shared, 'x', true, on), 'x', true, on)

    save({ x: shared })

    const session = await progressSession()
    const setItem = refuseToStore()

    session.record('x', false)
    await session.importFile(new File([serialize({ x: imported })], 'progress.json'))
    setItem.mockRestore()

    const backup = await exported(session)

    expect(parse(backup).x).toEqual(imported)

    otherTabSaves(merge(load(), parse(backup, { rejectFuture: true })))
    storageEventAgain()
    session.record('y', true)

    expect(load().x).toEqual(review(imported, 'x', false, on))
    expect(session.attemptOf('x')).toEqual(load().x)
    expect(session.persistenceFailed.value).toBe(false)
  })

  it('does not add up an import that could not be stored and was imported again', async () => {
    const imported = review(review(undefined, 'x', true, day()), 'x', false, day())
    const file = () => new File([serialize({ x: imported })], 'progress.json')
    const session = await progressSession()
    const setItem = refuseToStore()

    await session.importFile(file())
    await session.importFile(file())
    setItem.mockRestore()

    const elsewhere = review(undefined, 'w', true, day())

    otherTabSaves({ w: elsewhere })
    storageEventAgain()
    expect(session.attemptOf('x')).toEqual(imported)
    session.record('y', true)

    expect(load()).toEqual({ w: elsewhere, x: imported, y: session.attemptOf('y')! })
    expect(session.persistenceFailed.value).toBe(false)

    await expect(session.importFile(file())).resolves.toEqual({ status: 'imported', imported: 1, added: 0 })
    expect(load().x).toEqual(imported)
  })
})

describe('an import overlapping a reset', () => {
  const attempt = review(undefined, 'x', false, today)

  beforeEach(async () => {
    localStorage.removeItem(storageKey)

    // The composable is a session singleton, so also clear memory left by the preceding test.
    const session = await progressSession()

    session.reset()
  })

  /** An exported file whose read only finishes when the test says so. */
  function deferredFile(progress: Progress) {
    const content = serialize(progress)
    const file = new File([content], 'progress.json', { type: 'application/json' })
    let finishRead!: () => void
    const read = new Promise<void>((resolve) => {
      finishRead = resolve
    })

    Object.defineProperty(file, 'text', { value: () => read.then(() => content) })

    return { file, finishRead }
  }

  /** Another tab wipes the progress, as `removeItem` (its key) or `clear()` (a null key). */
  function otherTabResets(key: string | null) {
    if (key === null) {
      localStorage.clear()
    } else {
      localStorage.removeItem(key)
    }

    window.dispatchEvent(new StorageEvent('storage', { key, newValue: null, storageArea: localStorage }))
  }

  it('cancels an import that was being read when the learner reset', async () => {
    const session = await progressSession()
    const { file, finishRead } = deferredFile({ x: attempt })
    const result = session.importFile(file)

    session.reset()
    finishRead()

    await expect(result).resolves.toEqual({ status: 'cancelled' })
    expect(localStorage.getItem(storageKey)).toBeNull()
    expect(load()).toEqual({})
    expect(session.attemptOf('x')).toBeUndefined()
    expect(session.attempts.value).toEqual([])
  })

  it.each([storageKey, null])('cancels an import that was being read when another tab reset (key %s)', async (key) => {
    save({ y: review(undefined, 'y', true, today) })

    const session = await progressSession()
    const { file, finishRead } = deferredFile({ x: attempt })
    const result = session.importFile(file)

    otherTabResets(key)
    finishRead()

    await expect(result).resolves.toEqual({ status: 'cancelled' })
    expect(localStorage.getItem(storageKey)).toBeNull()
    expect(session.attempts.value).toEqual([])
  })

  it('imports a file selected after the reset', async () => {
    const session = await progressSession()
    const stale = deferredFile({ x: attempt })
    const cancelled = session.importFile(stale.file)

    session.reset()
    stale.finishRead()
    await expect(cancelled).resolves.toEqual({ status: 'cancelled' })

    const fresh = deferredFile({ x: attempt })
    const result = session.importFile(fresh.file)

    fresh.finishRead()

    await expect(result).resolves.toEqual({ status: 'imported', imported: 1, added: 1 })
    expect(load()).toEqual({ x: attempt })
    expect(session.attemptOf('x')).toEqual(attempt)
  })

  it('merges with what another tab saved while the file was being read', async () => {
    const session = await progressSession()
    const { file, finishRead } = deferredFile({ x: attempt })
    const result = session.importFile(file)
    const elsewhere = review(undefined, 'y', true, today)

    save({ y: elsewhere })
    window.dispatchEvent(new StorageEvent('storage', { key: storageKey, newValue: serialize({ y: elsewhere }), storageArea: localStorage }))
    finishRead()

    await expect(result).resolves.toEqual({ status: 'imported', imported: 1, added: 1 })
    expect(load()).toEqual({ x: attempt, y: elsewhere })
  })

  it('still rejects an invalid file read across a reset', async () => {
    const session = await progressSession()
    const { file, finishRead } = deferredFile({ x: { ...attempt, hits: -1 } })
    const result = session.importFile(file)

    session.reset()
    finishRead()

    await expect(result).rejects.toThrow('El fichero no tiene ningún intento válido')
    expect(load()).toEqual({})
  })

  async function openProgress() {
    // Something to reset, or the button stays disabled.
    save({ x: attempt })

    const page = await mountSuspended(Progreso)
    onTestFinished(() => page.unmount())
    await flushPromises()

    return page
  }

  async function selectFile(page: VueWrapper, file: File) {
    const input = page.find<HTMLInputElement>('input[type="file"]')

    Object.defineProperty(input.element, 'files', { value: [file], configurable: true })
    await input.trigger('change')
  }

  async function confirmReset(page: VueWrapper) {
    await page.findAll('button').find(button => button.text().trim() === 'Reiniciar')!.trigger('click')
    await flushPromises()
    await page.findAll('button').find(button => button.text().trim() === 'Sí, reiniciar')!.trigger('click')
    await flushPromises()
  }

  it('clears the import message on /progreso when the learner resets', async () => {
    const page = await openProgress()

    await selectFile(page, new File([serialize({ y: review(undefined, 'y', true, today) })], 'progress.json', { type: 'application/json' }))
    await flushPromises()
    expect(page.text()).toContain('Importados 1 intentos, 1 nuevos')

    await confirmReset(page)

    expect(load()).toEqual({})
    expect(page.find('#importar-progreso-message').exists()).toBe(false)
    expect(page.text()).not.toContain('Importados')
  })

  it('reports on /progreso an import cancelled by the reset instead of its success', async () => {
    const page = await openProgress()
    const { file, finishRead } = deferredFile({ y: review(undefined, 'y', true, today) })

    await selectFile(page, file)
    await confirmReset(page)
    finishRead()
    await flushPromises()

    expect(page.find('#importar-progreso-message').text())
      .toBe('Importación cancelada: se ha borrado el progreso mientras se leía el fichero')
    expect(page.text()).not.toContain('Importados')
    expect(page.text()).toContain(`0 de ${items().length} ejercicios practicados`)
    expect(page.find<HTMLInputElement>('input[type="file"]').element.value).toBe('')
    expect(load()).toEqual({})
  })

  describe('when the browser refuses to delete part of the reset', () => {
    const stored = items()[0]!.id
    const answered = items()[1]!.id
    const warningText = 'El progreso solo se conserva en esta sesión'
    const hiddenText = '1 clip oculto porque el vídeo no se pudo reproducir'
    const alert = (page: VueWrapper) => page.find('[role="alert"]')

    beforeEach(() => {
      saveUnavailable(['video-id'])
      onTestFinished(() => clearUnavailable())
    })

    /** "Sí, reiniciar" again, in the dialog the failure left open. */
    async function retryReset(page: VueWrapper) {
      await page.findAll('button').find(button => button.text().trim() === 'Sí, reiniciar')!.trigger('click')
      await flushPromises()
    }

    /** A fresh visit: whatever this one forgot or kept must match what the storage holds. */
    async function reopenProgress() {
      const page = await mountSuspended(Progreso)
      onTestFinished(() => page.unmount())
      await flushPromises()

      return page
    }

    it('keeps the progress, the unsaved answers and the warning when the progress cannot be deleted', async () => {
      const attempt = review(undefined, stored, false, today)

      save({ [stored]: attempt })

      const layout = await mountSuspended(DefaultLayout)
      onTestFinished(() => layout.unmount())
      const page = await reopenProgress()
      const session = await progressSession()
      const setItem = refuseToStore()

      // An answer that only lives in memory, waiting for a write to get through.
      session.record(answered, true)
      await flushPromises()
      expect(layout.text()).toContain(warningText)
      expect(page.text()).toContain(`2 de ${items().length} ejercicios practicados`)

      const removeItem = refuseToRemove(storageKey)

      await confirmReset(page)

      expect(alert(page).text()).toBe('No se ha podido borrar el progreso guardado: el navegador lo ha impedido. Los clips ocultos sí se han recuperado. Puedes volver a intentarlo.')
      expect(page.text()).toContain('¿Reiniciar progreso?')
      expect(page.text()).toContain(`2 de ${items().length} ejercicios practicados`)
      expect(session.attemptOf(answered)).toMatchObject({ hits: 1, misses: 0 })
      expect(session.persistenceFailed.value).toBe(true)
      expect(layout.text()).toContain(warningText)
      expect(load()).toEqual({ [stored]: attempt })
      // The other key did go: its clips are back here and on reload.
      expect(page.text()).not.toContain(hiddenText)
      expect(unavailable.value).toEqual([])
      expect(localStorage.getItem(unavailableKey)).toBeNull()

      // The queued answer is still there: the first write that gets through stores it.
      setItem.mockRestore()
      session.record(stored, true)
      expect(load()[answered]).toMatchObject({ hits: 1, misses: 0 })
      expect(session.persistenceFailed.value).toBe(false)

      removeItem.mockRestore()
      await retryReset(page)

      expect(alert(page).exists()).toBe(false)
      expect(page.text()).not.toContain('¿Reiniciar progreso?')
      expect(page.text()).toContain(`0 de ${items().length} ejercicios practicados`)
      expect(load()).toEqual({})
      expect(session.attempts.value).toEqual([])
      expect(layout.text()).not.toContain(warningText)

      const reloaded = await reopenProgress()

      expect(reloaded.text()).toContain(`0 de ${items().length} ejercicios practicados`)
      expect(reloaded.text()).not.toContain('clip oculto')
    })

    it('keeps the warning while the unsaved answers survive a refused reset and clears it on retry', async () => {
      const page = await openProgress()
      const layout = await mountSuspended(DefaultLayout)
      onTestFinished(() => layout.unmount())
      const session = await progressSession()

      refuseToStore()
      session.record(answered, false)
      await flushPromises()

      const removeItem = refuseToRemove(storageKey)

      await confirmReset(page)

      expect(session.persistenceFailed.value).toBe(true)
      expect(layout.text()).toContain(warningText)
      expect(session.attemptOf(answered)).toMatchObject({ hits: 0, misses: 1 })
      expect(load()).toEqual({ x: attempt })

      // Storage comes back for deleting only: the reset discards the answers it could not save.
      removeItem.mockRestore()
      await retryReset(page)

      expect(alert(page).exists()).toBe(false)
      expect(session.persistenceFailed.value).toBe(false)
      expect(layout.text()).not.toContain(warningText)
      expect(session.attemptOf(answered)).toBeUndefined()
      expect(load()).toEqual({})
    })

    it('says the progress went but the hidden clips stay when their key cannot be deleted', async () => {
      const page = await openProgress()
      const removeItem = refuseToRemove(unavailableKey)

      expect(page.text()).toContain(hiddenText)

      await confirmReset(page)

      expect(alert(page).text()).toBe('Se ha borrado el progreso, pero no se han podido recuperar los clips ocultos: el navegador lo ha impedido. Puedes volver a intentarlo.')
      expect(page.text()).toContain(`0 de ${items().length} ejercicios practicados`)
      expect(load()).toEqual({})
      // Still hidden, as they will be on reload, and the reset can still be reached.
      expect(page.text()).toContain(hiddenText)
      expect(unavailable.value).toEqual(['video-id'])
      expect(loadUnavailable()).toEqual(['video-id'])
      expect(page.findAll('button').find(button => button.text().trim() === 'Reiniciar')!.attributes('disabled')).toBeUndefined()

      // Closing and reopening the dialog starts over without the old message.
      await page.findAll('button').find(button => button.text().trim() === 'Cancelar')!.trigger('click')
      await flushPromises()
      await page.findAll('button').find(button => button.text().trim() === 'Reiniciar')!.trigger('click')
      await flushPromises()
      expect(page.text()).toContain('¿Reiniciar progreso?')
      expect(alert(page).exists()).toBe(false)

      removeItem.mockRestore()
      await retryReset(page)

      expect(alert(page).exists()).toBe(false)
      expect(page.text()).not.toContain('¿Reiniciar progreso?')
      expect(page.text()).not.toContain('clip oculto')
      expect(unavailable.value).toEqual([])
      expect(localStorage.getItem(unavailableKey)).toBeNull()
      expect(load()).toEqual({})

      const reloaded = await reopenProgress()

      expect(reloaded.text()).toContain(`0 de ${items().length} ejercicios practicados`)
      expect(reloaded.text()).not.toContain('clip oculto')
    })

    it('says nothing was deleted when the browser refuses both keys', async () => {
      const page = await openProgress()
      const removeItem = vi.spyOn(localStorage, 'removeItem').mockImplementation(() => {
        throw new DOMException('the storage of this site is blocked', 'SecurityError')
      })

      onTestFinished(() => removeItem.mockRestore())
      await confirmReset(page)

      expect(alert(page).text()).toBe('No se ha podido borrar el progreso guardado ni recuperar los clips ocultos: el navegador lo ha impedido. Puedes volver a intentarlo.')
      expect(load()).toEqual({ x: attempt })
      expect(loadUnavailable()).toEqual(['video-id'])
      expect(unavailable.value).toEqual(['video-id'])
      expect(page.text()).toContain(hiddenText)

      removeItem.mockRestore()
      await retryReset(page)

      expect(alert(page).exists()).toBe(false)
      expect(load()).toEqual({})
      expect(loadUnavailable()).toEqual([])
    })

    it('leaves the hidden clips out of the message when there were none', async () => {
      clearUnavailable()

      const page = await openProgress()

      refuseToRemove(storageKey)
      await confirmReset(page)

      expect(alert(page).text()).toBe('No se ha podido borrar el progreso guardado: el navegador lo ha impedido. Puedes volver a intentarlo.')
    })

    it('leaves the hidden clips out of the message when there were none and both keys are refused', async () => {
      clearUnavailable()
      // An empty list still stored: its removal fails too, but no clip was hidden.
      localStorage.setItem(unavailableKey, '[]')

      const page = await openProgress()
      const removeItem = vi.spyOn(localStorage, 'removeItem').mockImplementation(() => {
        throw new DOMException('the storage of this site is blocked', 'SecurityError')
      })

      onTestFinished(() => removeItem.mockRestore())
      await confirmReset(page)

      expect(alert(page).text()).toBe('No se ha podido borrar el progreso guardado: el navegador lo ha impedido. Puedes volver a intentarlo.')
    })

    // Nothing can be read back, so there is nothing to keep: the reset wipes the session.
    it('clears the session, the unsaved answers and the warning when the storage is blocked entirely', async () => {
      const page = await openProgress()
      const layout = await mountSuspended(DefaultLayout)
      onTestFinished(() => layout.unmount())
      const session = await progressSession()

      blockStorage()
      session.record(answered, true)
      await flushPromises()
      expect(session.persistenceFailed.value).toBe(true)
      expect(layout.text()).toContain(warningText)
      expect(page.text()).toContain(hiddenText)

      await confirmReset(page)

      expect(alert(page).exists()).toBe(false)
      expect(page.text()).not.toContain('¿Reiniciar progreso?')
      expect(page.text()).toContain(`0 de ${items().length} ejercicios practicados`)
      expect(page.text()).not.toContain('clip oculto')
      expect(session.attempts.value).toEqual([])
      expect(session.attemptOf(answered)).toBeUndefined()
      expect(session.persistenceFailed.value).toBe(false)
      expect(layout.text()).not.toContain(warningText)
      expect(unavailable.value).toEqual([])
    })

    // The generation only moves when the progress is really gone.
    it('lets an import finish across a reset that could not delete the progress', async () => {
      // Something stored that the refused removal leaves readable.
      const kept = review(undefined, 'y', true, today)

      save({ y: kept })
      const session = await progressSession()
      const { file, finishRead } = deferredFile({ x: attempt })
      const result = session.importFile(file)
      const removeItem = refuseToRemove(storageKey)

      expect(session.reset()).toEqual({ progress: false, unavailable: true })
      removeItem.mockRestore()
      finishRead()

      await expect(result).resolves.toEqual({ status: 'imported', imported: 1, added: 1 })
      expect(load()).toEqual({ x: attempt, y: kept })
    })

    it('still cancels an import started before a refused reset once the retry deletes the progress', async () => {
      const page = await openProgress()
      const { file, finishRead } = deferredFile({ y: review(undefined, 'y', true, today) })
      const removeItem = refuseToRemove(storageKey)

      await selectFile(page, file)
      await confirmReset(page)
      expect(alert(page).exists()).toBe(true)

      removeItem.mockRestore()
      await retryReset(page)
      finishRead()
      await flushPromises()

      expect(alert(page).exists()).toBe(false)
      expect(page.find('#importar-progreso-message').text())
        .toBe('Importación cancelada: se ha borrado el progreso mientras se leía el fichero')
      expect(load()).toEqual({})
    })
  })
})

describe('the date changing under an open page', () => {
  const id = frasesItemId(exercisesOf('present-simple')[0]!)
  const stored = review(undefined, id, true, '2026-10-02')
  const dueOn3rd = review(undefined, id, true, '2026-10-01')

  /** Opens /progreso at `now` with a single attempt due on the 4th, with only the clock faked. */
  async function openAt(now: string) {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(new Date(now))
    localStorage.removeItem(storageKey)
    save({ [id]: stored })

    const page = await mountSuspended(Progreso)
    await flushPromises()
    onTestFinished(() => {
      page.unmount()
      vi.useRealTimers()
      localStorage.removeItem(storageKey)
    })

    return page
  }

  it('shows the reviews that fall due at midnight without a reload or an answer', async () => {
    const page = await openAt('2026-10-03T23:59:00')

    expect(page.text()).toContain('Nada que repasar hoy')

    await vi.advanceTimersByTimeAsync(2 * 60_000)
    await flushPromises()

    expect(page.text()).toContain('Repasar hoy (1)')
    expect(page.text()).not.toContain('Nada que repasar hoy')
    // The stored attempt is untouched: only the date moved.
    expect(load()[id]).toEqual(stored)
  })

  it('recomputes when a suspended tab becomes visible again days later', async () => {
    const page = await openAt('2026-10-02T12:00:00')

    expect(page.text()).toContain('Nada que repasar hoy')

    // The timer slept through: only the clock moved, then the tab came back.
    vi.setSystemTime(new Date('2026-10-06T08:00:00'))
    document.dispatchEvent(new Event('visibilitychange'))
    await flushPromises()

    expect(page.text()).toContain('Repasar hoy (1)')
    expect(load()[id]).toEqual(stored)
  })

  it('keeps the frozen round of a running review when the day changes', async () => {
    save({ [id]: dueOn3rd })
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(new Date('2026-10-03T23:59:00'))

    const page = await mountSuspended(Repaso)
    await flushPromises()
    onTestFinished(() => {
      page.unmount()
      vi.useRealTimers()
      localStorage.removeItem(storageKey)
    })

    expect(page.text()).toContain('Ejercicio 1 de 1')

    await vi.advanceTimersByTimeAsync(2 * 60_000)
    await flushPromises()

    expect(page.text()).toContain('Ejercicio 1 de 1')
    expect(load()[id]).toEqual(dueOn3rd)
  })

  it('offers to start a review when an empty /repaso gains an exercise at midnight', async () => {
    save({ [id]: stored })
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(new Date('2026-10-03T23:59:00'))

    const page = await mountSuspended(Repaso)
    await flushPromises()
    onTestFinished(() => {
      page.unmount()
      vi.useRealTimers()
      localStorage.removeItem(storageKey)
    })

    expect(page.text()).toContain('Hoy no toca repasar nada')
    expect(page.text()).not.toContain('Empezar el repaso')

    await vi.advanceTimersByTimeAsync(2 * 60_000)
    await flushPromises()

    expect(page.text()).toContain('Tienes 1 ejercicio para repasar')
    expect(page.text()).not.toContain('Hoy no toca repasar nada')

    await page.findAll('button').find(button => button.text().includes('Empezar el repaso'))!.trigger('click')
    await flushPromises()

    expect(page.text()).toContain('Ejercicio 1 de 1')
    expect(load()[id]).toEqual(stored)
  })

  it('shares one visibility listener and one timer, and removes them with the last page', async () => {
    const add = vi.spyOn(document, 'addEventListener')
    const remove = vi.spyOn(document, 'removeEventListener')
    onTestFinished(() => {
      add.mockRestore()
      remove.mockRestore()
    })
    const count = (spy: typeof add) => spy.mock.calls.filter(([type]) => type === 'visibilitychange').length

    const first = await mountSuspended(Progreso)
    const second = await mountSuspended(Progreso)
    await flushPromises()

    expect(count(add)).toBe(1)

    first.unmount()
    expect(count(remove)).toBe(0)

    second.unmount()
    expect(count(remove)).toBe(1)
  })
})

describe('several tabs', () => {
  const exercise = exercisesOf('present-simple')[0]!
  const id = frasesItemId(exercise)

  beforeEach(() => {
    localStorage.removeItem(storageKey)
    // The round comes out in file order, so the sentence on screen is the one answered here.
    vi.spyOn(Math, 'random').mockReturnValue(0.999_999)
    onTestFinished(() => vi.restoreAllMocks())
  })

  it('listens once for the whole app and stops when the last page goes away', async () => {
    const add = vi.spyOn(window, 'addEventListener')
    const remove = vi.spyOn(window, 'removeEventListener')

    const first = await mountSuspended(Progreso)
    const second = await practise()
    await flushPromises()

    const storageListeners = (spy: typeof add) => spy.mock.calls.filter(([type]) => type === 'storage').length

    expect(storageListeners(add)).toBe(1)
    expect(storageListeners(remove)).toBe(0)

    first.unmount()
    expect(storageListeners(remove)).toBe(0)

    second.unmount()
    expect(storageListeners(remove)).toBe(1)

    // And it is registered again by the next page, not left deaf for the rest of the session.
    const back = await mountSuspended(Progreso)
    await flushPromises()

    expect(storageListeners(add)).toBe(2)

    otherTabSaves({ [id]: review(undefined, id, false, today) })
    await flushPromises()

    expect(back.text()).toContain(`1 de ${items().length} ejercicios practicados`)
  })

  /** What another tab writing progress looks like from this one: the storage and its event. */
  function otherTabSaves(progress: Progress | null) {
    if (progress) {
      save(progress)
    } else {
      clear()
    }

    window.dispatchEvent(new StorageEvent('storage', {
      key: storageKey,
      newValue: progress && serialize(progress),
      storageArea: localStorage
    }))
  }

  /** Answers the first sentence of /frases/present-simple right, as the learner would. */
  async function practise() {
    const page = await mountSuspended(TensePractice, { route: '/frases/present-simple' })
    await flushPromises()

    await page.find('input').setValue(exercise.solution)
    await page.find('form').trigger('submit')
    await flushPromises()

    return page
  }

  // The bug: each answer saved the whole progress from the snapshot loaded on mount, so the
  // last tab to answer wiped whatever the other one had stored in the meantime.
  it('keeps what another tab saved while this one was open', async () => {
    const page = await mountSuspended(TensePractice, { route: '/frases/present-simple' })
    await flushPromises()

    // The other tab answers a different exercise, and this one is not told about it.
    const elsewhere = review(undefined, 'verbos:go:past', true, today)

    save({ [elsewhere.id]: elsewhere })

    await page.find('input').setValue(exercise.solution)
    await page.find('form').trigger('submit')
    await flushPromises()

    expect(load()).toEqual({ [elsewhere.id]: elsewhere, [id]: load()[id] })
    expect(load()[id]).toMatchObject({ box: 2, hits: 1 })
  })

  it('updates the stats and the review queue when another tab saves', async () => {
    const page = await mountSuspended(Progreso)
    await flushPromises()

    expect(page.text()).toContain(`0 de ${items().length} ejercicios practicados`)

    otherTabSaves({ [id]: review(undefined, id, false, today) })
    await flushPromises()

    expect(page.text()).toContain(`1 de ${items().length} ejercicios practicados`)
    expect(page.text()).toContain('Repasar hoy (1) · tandas de 10')
    expect(page.text()).toContain(exercise.prompt)
  })

  it('offers to start a review on an empty /repaso when another tab misses an exercise', async () => {
    const page = await mountSuspended(Repaso)
    onTestFinished(() => page.unmount())
    await flushPromises()

    expect(page.text()).toContain('Hoy no toca repasar nada')

    otherTabSaves({ [id]: review(undefined, id, false, today) })
    await flushPromises()

    expect(page.text()).toContain('Tienes 1 ejercicio para repasar')
    expect(page.text()).not.toContain('Hoy no toca repasar nada')

    await page.findAll('button').find(button => button.text().includes('Empezar el repaso'))!.trigger('click')
    await flushPromises()

    expect(page.text()).toContain('Ejercicio 1 de 1')
    expect(page.text()).toContain(exercise.prompt)

    // A running round keeps its exercises when the queue changes again underneath it.
    const other = exercisesOf('present-simple')[1]!
    const otherId = frasesItemId(other)

    otherTabSaves({ [id]: review(undefined, id, false, today), [otherId]: review(undefined, otherId, false, today) })
    await flushPromises()

    expect(page.text()).toContain('Ejercicio 1 de 1')
    expect(page.text()).toContain('Hoy te tocan 2 en total')
    expect(page.text()).not.toContain('Empezar el repaso')
  })

  it('ignores what other keys of the storage do', async () => {
    const attempt = review(undefined, id, false, today)

    save({ [id]: attempt })

    const page = await mountSuspended(Progreso)
    await flushPromises()

    localStorage.setItem('ingles:otra-cosa', 'x')
    window.dispatchEvent(new StorageEvent('storage', { key: 'ingles:otra-cosa', newValue: 'x' }))
    await flushPromises()

    expect(page.text()).toContain(`1 de ${items().length} ejercicios practicados`)
  })

  it('imports without dropping what another tab saved in the meantime', async () => {
    const imported = review(undefined, 'y', true, today)

    const page = await mountSuspended(Progreso)
    await flushPromises()

    // Answered in the other tab after this one loaded: importing must not undo it.
    const elsewhere = review(undefined, 'x', false, today)

    save({ x: elsewhere })

    const input = page.find<HTMLInputElement>('input[type="file"]')
    const file = new File([serialize({ y: imported })], 'progress.json', { type: 'application/json' })

    Object.defineProperty(input.element, 'files', { value: [file] })
    await input.trigger('change')
    await flushPromises()

    expect(page.text()).toContain('Importados 1 intentos, 1 nuevos')
    expect(load()).toEqual({ x: elsewhere, y: imported })
  })

  it('empties the open tabs when one of them resets', async () => {
    save({ [id]: review(undefined, id, false, today) })

    const page = await mountSuspended(Progreso)
    await flushPromises()

    expect(page.text()).toContain(`1 de ${items().length} ejercicios practicados`)

    otherTabSaves(null)
    await flushPromises()

    expect(load()).toEqual({})
    expect(page.text()).toContain(`0 de ${items().length} ejercicios practicados`)
    expect(page.text()).not.toContain('Repasar hoy (1)')
  })

  // Even if this tab never hears about the reset, answering rebuilds the progress from what
  // is stored: it saves its own attempt without restoring the ones that were wiped.
  it('does not bring back the wiped attempts when a stale tab answers after a reset', async () => {
    save({ x: review(undefined, 'x', false, today) })

    const page = await mountSuspended(TensePractice, { route: '/frases/present-simple' })
    await flushPromises()

    // The other tab resets and the notification never arrives here.
    clear()

    await page.find('input').setValue(exercise.solution)
    await page.find('form').trigger('submit')
    await flushPromises()

    expect(Object.keys(load())).toEqual([id])
  })
})

describe('practising', () => {
  const exercise = exercisesOf('present-simple')[0]!
  /** Type one alternative for a transformation, preserving positional answers in multi-gap exercises. */
  const writtenAnswer = (item: Item) =>
    item.type === 'transform' ? item.solution.split(/\s+\/\s+/)[0]! : item.solution

  beforeEach(async () => {
    localStorage.removeItem(storageKey)
    const session = await progressSession()

    session.reset()
    // The round is drawn at random. Pinned at the top of its range, `Math.random` makes every
    // swap of the shuffle a swap with itself, so the round comes out in file order and the
    // first sentence on screen is the first of the file, which is the one these tests answer.
    vi.spyOn(Math, 'random').mockReturnValue(0.999_999)
    onTestFinished(() => vi.restoreAllMocks())
  })

  it.each([
    { kind: 'frases', correct: true },
    { kind: 'frases', correct: false },
    { kind: 'reading', correct: true },
    { kind: 'reading', correct: false }
  ])('shuffles $kind options in review and records their value (correct: $correct)', async ({ kind, correct }) => {
    const candidate = items().find(item => kind === 'frases'
      ? item.kind === 'frases' && item.type === 'choice'
      : item.id === 'reading:travel:travel-q2')!
    const random = vi.spyOn(Math, 'random').mockReturnValue(0)
    save({ [candidate.id]: review(undefined, candidate.id, false, addDays(day(), -1)) })

    const page = await mountSuspended(Repaso)
    onTestFinished(() => page.unmount())
    await flushPromises()

    expect(page.text()).toContain(candidate.prompt)
    const order = page.findAll('[role="radio"]').map(radio => radio.attributes('value'))
    expect(order[0]).not.toBe(candidate.solution)
    expect([...order].sort()).toEqual([...candidate.options!].sort())

    random.mockReturnValue(0.999_999)
    const wanted = correct ? candidate.solution : order[0]
    await page.findAll('[role="radio"]').find(radio => radio.attributes('value') === wanted)!.trigger('click')
    await page.find('form').trigger('submit')
    await flushPromises()

    expect(page.text()).toContain(correct ? '¡Correcto!' : 'No es esa')
    expect(load()[candidate.id]).toMatchObject({ hits: correct ? 1 : 0, misses: correct ? 1 : 2 })
    expect(page.findAll('[role="radio"]').map(radio => radio.attributes('value'))).toEqual(order)

    if (!correct) {
      await page.find('form').trigger('submit')
      await flushPromises()
      await page.findAll('button').find(button => button.text().includes('Otra ronda'))!.trigger('click')
      await flushPromises()

      expect(page.findAll('[role="radio"]').map(radio => radio.attributes('value'))).toEqual(candidate.options)
    }
  })

  it.each([
    { kind: 'frases', correct: true },
    { kind: 'frases', correct: false },
    { kind: 'reading', correct: true },
    { kind: 'reading', correct: false }
  ])('corrects a $kind option with Enter on the selected one (correct: $correct)', async ({ kind, correct }) => {
    const candidate = items().find(item => kind === 'frases'
      ? item.kind === 'frases' && item.type === 'choice'
      : item.id === 'reading:travel:travel-q2')!
    save({ [candidate.id]: review(undefined, candidate.id, false, addDays(day(), -1)) })

    const page = await mountSuspended(Repaso, { attachTo: document.body })
    onTestFinished(() => page.unmount())
    await flushPromises()

    const wanted = correct ? candidate.solution : candidate.options!.find(option => option !== candidate.solution)!
    const radio = page.findAll('[role="radio"]').find(option => option.attributes('value') === wanted)!

    await radio.trigger('click')
    expect(radio.attributes('aria-checked')).toBe('true')
    await radio.trigger('keydown', { key: 'Enter' })
    await flushPromises()

    expect(page.text()).toContain(correct ? '¡Correcto!' : 'No es esa')
    expect(load()[candidate.id]).toMatchObject({ hits: correct ? 1 : 0, misses: correct ? 1 : 2 })
    // A hit says why as well, with the explanation the exercise carries.
    expect(page.text()).toContain(candidate.explanation!)

    // The focus is now on "Siguiente", where Enter submits the form natively.
    const next = document.activeElement as HTMLButtonElement

    expect(next.textContent).toContain('Siguiente')
    next.form!.requestSubmit()
    await flushPromises()

    expect(page.text()).toContain('Repaso terminado')
  })

  it('shows the line of a missed clip, in English', async () => {
    const clip = clips[0]!
    const id = clipItemId(clip, clip.exercises[0]!)
    save({ [id]: review(undefined, id, false, addDays(day(), -1)) })

    const page = await mountSuspended(Repaso, { global: { stubs: { ClipPlayer: true } } })
    onTestFinished(() => page.unmount())
    await vi.waitFor(() => expect(page.find('form').exists()).toBe(true))

    await page.find('input').setValue('nope')
    await page.find('form').trigger('submit')
    await flushPromises()

    expect(page.text()).toContain('No es esa')
    expect(page.find('[aria-live="polite"] [lang="en"]').text()).toBe(clip.text)
  })

  /** Answers the first sentence of /frases/present-simple wrong, as the learner would. */
  async function fail() {
    const page = await mountSuspended(TensePractice, { route: '/frases/present-simple' })
    onTestFinished(() => page.unmount())
    await flushPromises()

    await page.find('input').setValue('nope')
    await page.find('form').trigger('submit')
    await flushPromises()
  }

  it('leaves a failed exercise in the review queue, reload included', async () => {
    await fail()

    // What survives the reload is the localStorage, so that is what is checked.
    const stored = load()[frasesItemId(exercise)]!

    expect(stored).toMatchObject({ box: 1, hits: 0, misses: 1 })
    expect(isDue(stored)).toBe(true)
  })

  it('keeps a correctly reviewed item pending on the same day', async () => {
    await fail()

    const page = await mountSuspended(Repaso)
    onTestFinished(() => page.unmount())
    await flushPromises()

    expect(page.text()).toContain('Ejercicio 1 de 1')
    expect(page.text()).toContain(exercise.prompt)

    // Getting it right now empties the queue: the item moves to the second box.
    await page.find('input').setValue(exercise.solution)
    await page.find('form').trigger('submit')
    await flushPromises()

    expect(load()[frasesItemId(exercise)]!.box).toBe(1)

    const stillPending = await mountSuspended(Repaso)
    onTestFinished(() => stillPending.unmount())
    await flushPromises()

    expect(stillPending.text()).toContain('Ejercicio 1 de 1')
  })

  // A miss sends the exercise back to today's queue, and until now the only way to get back
  // to it was reloading the page by hand.
  it('starts another round with what is still pending, and only then', async () => {
    await fail()

    const page = await mountSuspended(Repaso)
    onTestFinished(() => page.unmount())
    await flushPromises()

    /** Answers the exercise on screen right or wrong and moves on to the next one. */
    async function play(correct: boolean) {
      await page.find('input').setValue(correct ? exercise.solution : 'nope')
      await page.find('form').trigger('submit')
      await flushPromises()
      await page.find('form').trigger('submit')
      await flushPromises()
    }

    await play(false)

    expect(page.text()).toContain('Repaso terminado: 0 de 1')
    expect(page.text()).toContain('Para repasar')
    expect(page.text()).toContain(exercise.prompt)
    expect(page.text()).toContain(exercise.solution)
    expect(page.find('a[href="/teoria/present-simple"]').attributes('lang')).toBe('en')

    const again = page.findAll('button').find(button => button.text().includes('Otra ronda'))

    expect(again, 'no hay botón de otra ronda').toBeDefined()
    await again!.trigger('click')
    await flushPromises()

    expect(page.text()).toContain('Ejercicio 1 de 1')
    expect(page.text()).toContain(exercise.prompt)

    // A right answer on the same day keeps the item in box 1, so another round remains useful.
    await play(true)

    expect(page.text()).toContain('Repaso terminado: 1 de 1')
    expect(page.text()).not.toContain('Para repasar')
    expect(page.findAll('button').some(button => button.text().includes('Otra ronda'))).toBe(true)
  })

  it('limits a review round and keeps the remaining exercises pending', async () => {
    const candidates = items().filter(item => item.kind === 'frases').slice(0, 11)

    expect(candidates).toHaveLength(11)

    save(Object.fromEntries(candidates.map(item => [
      item.id,
      review(undefined, item.id, false, addDays(today, -1))
    ])))

    const page = await mountSuspended(Repaso)
    onTestFinished(() => page.unmount())
    await flushPromises()

    expect(page.text()).toContain('Tandas de hasta 10 ejercicios. Hoy te tocan 11 en total.')
    expect(page.text()).toContain('Ejercicio 1 de 10')

    for (const candidate of candidates.slice(0, 10)) {
      expect(page.text()).toContain(candidate.prompt)

      const radio = page.findAll('[role="radio"]').find(option => option.attributes('value') === candidate.solution)

      if (radio) {
        await radio.trigger('click')
      } else {
        await page.find('input').setValue(writtenAnswer(candidate))
      }

      await page.find('form').trigger('submit')
      await flushPromises()
      await page.find('form').trigger('submit')
      await flushPromises()
    }

    expect(page.text()).toContain('Repaso terminado: 10 de 10')
    expect(page.text()).toContain('Otra ronda (quedan 1)')

    await page.findAll('button').find(button => button.text().includes('Otra ronda'))!.trigger('click')
    await flushPromises()

    expect(page.text()).toContain('Ejercicio 1 de 1')
    expect(page.text()).toContain(candidates[10]!.prompt)
  })

  // A miss keeps the exercise due today, so the first ten used to fill every round.
  it.each([
    { total: 11, correct: false, sizes: [10, 1, 10] },
    { total: 11, correct: true, sizes: [10, 1, 10] },
    { total: 30, correct: false, sizes: [10, 10, 10, 10] }
  ])('covers $total pending exercises before repeating (answering right: $correct)', async ({ total, correct, sizes }) => {
    const candidates = items().filter(item => item.kind === 'frases').slice(0, total)

    expect(candidates).toHaveLength(total)

    // Every attempt is a miss from today, so it stays due whatever happens in the session.
    save(Object.fromEntries(candidates.map(item => [item.id, review(undefined, item.id, false, day())])))

    const page = await mountSuspended(Repaso)
    onTestFinished(() => page.unmount())
    await flushPromises()

    /** Plays the round on screen and returns the ids it asked. */
    async function round() {
      const ids: string[] = []

      while (!page.text().includes('Repaso terminado')) {
        expect(ids.length, `Review round did not finish within ${total + 1} exercises`).toBeLessThan(total + 1)

        const current = (page.vm as unknown as { item: Item }).item
        const options = page.findAll('[role="radio"]')
        const wrong = options.find(option => option.attributes('value') !== current.solution)
        const right = options.find(option => option.attributes('value') === current.solution)

        ids.push(current.id)

        if (options.length > 0) {
          await (correct ? right : wrong)!.trigger('click')
        } else {
          await page.find('input').setValue(correct ? writtenAnswer(current) : 'nope')
        }

        await page.find('form').trigger('submit')
        await flushPromises()
        await page.find('form').trigger('submit')
        await flushPromises()
      }

      await page.findAll('button').find(button => button.text().includes('Otra ronda'))!.trigger('click')
      await flushPromises()

      return ids
    }

    const rounds: string[][] = []

    for (const _ of sizes) {
      rounds.push(await round())
    }

    expect(rounds.map(ids => ids.length)).toEqual(sizes)
    rounds.forEach(ids => expect(new Set(ids).size).toBe(ids.length))
    // Nothing is asked twice until the first lap has covered all of them.
    expect(new Set(rounds.slice(0, Math.ceil(total / 10)).flat()).size).toBe(total)
  })

  // A speaking attempt due today cannot fill another round: it never enters the shared queue.
  it('does not offer another round when only speaking is left pending', async () => {
    const tense = tenses[0]!
    const example = tense.examples[0]!
    const speaking = speakingItemId(tense, example)
    const frasesId = frasesItemId(exercise)

    // A miss from yesterday: today's hit is the first one, so it clears the box for good
    // instead of the same-day cap that keeps a same-day correction still due.
    save({
      [frasesId]: review(undefined, frasesId, false, addDays(today, -1)),
      [speaking]: review(undefined, speaking, false, today)
    })

    const page = await mountSuspended(Repaso)
    onTestFinished(() => page.unmount())
    await flushPromises()

    expect(page.text()).toContain('Ejercicio 1 de 1')

    await page.find('input').setValue(exercise.solution)
    await page.find('form').trigger('submit')
    await flushPromises()
    await page.find('form').trigger('submit')
    await flushPromises()

    expect(page.text()).toContain('Repaso terminado: 1 de 1')
    expect(page.findAll('button').some(button => button.text().includes('Otra ronda'))).toBe(false)
  })

  // Saving is the only thing that can fail for outside reasons, and it saves on every answer.
  it('corrects and carries on when the progress cannot be stored', async () => {
    refuseToStore()

    const page = await mountSuspended(TensePractice, { route: '/frases/present-simple' })
    onTestFinished(() => page.unmount())
    await flushPromises()

    await page.find('input').setValue(exercise.solution)
    await page.find('form').trigger('submit')
    await flushPromises()

    expect(page.text()).toContain('¡Correcto!')

    await page.find('form').trigger('submit')
    await flushPromises()

    expect(page.text()).toContain('Frase 2 de')
  })

  // The warning used to live only in /progreso, so whoever was practising closed the tab
  // without ever seeing it. It is in the layout now, around every page.
  it('warns from the layout while answers only live in memory, until a write gets through', async () => {
    const second = exercisesOf('present-simple')[1]!
    const layout = await mountSuspended(DefaultLayout, { attachTo: document.body })
    onTestFinished(() => layout.unmount())
    const page = await mountSuspended(TensePractice, { route: '/frases/present-simple' })
    onTestFinished(() => page.unmount())
    await flushPromises()

    const warningText = 'El progreso solo se conserva en esta sesión'

    expect(layout.text()).not.toContain(warningText)

    const setItem = refuseToStore()

    await page.find('input').setValue(exercise.solution)
    await page.find('form').trigger('submit')
    await flushPromises()

    // Correcting is not blocked, and the warning shows up without visiting /progreso.
    expect(page.text()).toContain('¡Correcto!')

    const warning = layout.find('[role="status"]')
    const link = warning.find('a')

    expect(warning.text()).toContain(warningText)
    expect(warning.text()).toContain('no se guardará al recargar')
    expect(link.attributes('href')).toBe('/progreso#exportar-progreso')

    // A real link, reachable with Tab, that navigates inside the app: a full page load would
    // drop exactly the answers it is warning about.
    ;(link.element as HTMLElement).focus()
    expect(document.activeElement).toBe(link.element)
    await link.trigger('click')
    // The page chunk loads before the navigation settles.
    await vi.waitFor(() => expect(useRouter().currentRoute.value.fullPath).toBe('/progreso#exportar-progreso'))

    const progreso = await mountSuspended(Progreso, { route: '/progreso' })
    onTestFinished(() => progreso.unmount())
    await flushPromises()

    // The layout already warns, so /progreso does not repeat it.
    expect(progreso.text()).not.toContain(warningText)

    let exported!: Blob

    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
      exported = blob
      return 'blob:progress'
    })
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined)
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)

    await progreso.findAll('button').find(button => button.text().includes('Exportar JSON'))!.trigger('click')

    expect(parse(await exported.text())[frasesItemId(exercise)]).toMatchObject({ hits: 1, misses: 0 })

    // The browser lets the next answer through: the warning goes and both answers are stored.
    setItem.mockRestore()
    await page.find('form').trigger('submit')
    await flushPromises()
    await page.find('input').setValue(second.solution)
    await page.find('form').trigger('submit')
    await flushPromises()

    expect(layout.text()).not.toContain(warningText)
    expect(load()[frasesItemId(exercise)]).toMatchObject({ hits: 1, misses: 0 })
    expect(load()[frasesItemId(second)]).toMatchObject({ hits: 1, misses: 0 })
  })

  it.each([
    'Nora\'s not been using the meeting room all morning.',
    'Nora’s not been using the meeting room all morning.'
  ])('counts the alternative "%s" as a hit without another miss', async (answer) => {
    const transform = exercisesOf('present-perfect-continuous').find(candidate => candidate.id === 'present-perfect-continuous-008')!
    const id = frasesItemId(transform)

    // Missed today, so it is the only exercise due.
    save({ [id]: review(undefined, id, false) })

    const page = await mountSuspended(Repaso)
    onTestFinished(() => page.unmount())
    await flushPromises()

    expect(page.text()).toContain('Ejercicio 1 de 1')
    expect(page.text()).toContain(transform.prompt)

    await page.find('input').setValue(answer)
    await page.find('form').trigger('submit')
    await flushPromises()

    expect(page.text()).toContain('¡Correcto!')
    expect(page.text()).toContain(transform.explanation!)
    expect(load()[id]).toMatchObject({ hits: 1, misses: 1 })

    await page.find('form').trigger('submit')
    await flushPromises()

    expect(page.text()).toContain('Repaso terminado: 1 de 1')
  })

  // The same correction as /frases: with no explanation, the structure of the tense.
  it('explains a mistake the way /frases does', async () => {
    await fail()

    const page = await mountSuspended(Repaso)
    onTestFinished(() => page.unmount())
    await flushPromises()

    await page.find('input').setValue('nope')
    await page.find('form').trigger('submit')
    await flushPromises()

    const structure = tenseById('present-simple')!.structure[formOf(exercise)]

    expect(exercise.explanation, 'la frase de prueba ya trae explicación').toBeUndefined()
    expect(page.text()).toContain(`La respuesta correcta es: ${exercise.solution}. ${formLabels[formOf(exercise)]}: ${structure}`)
    // With no explanation, the solution showed up with a stray period trailing behind.
    expect(page.text()).not.toContain(`${exercise.solution}. .`)
  })

  describe('a reading question', () => {
    const travel = readingById('travel')!
    const food = readingById('food')!
    const byTram = travel.questions.find(question => question.id === 'travel-q2')!
    const written = food.questions.find(question => !question.options)!
    const firstParagraph = (text: string) => text.split('\n\n')[0]!

    /** The toggle of the passage, if the exercise on screen has one. */
    const passageToggle = (page: VueWrapper) =>
      page.findAll('button').find(button => button.text().startsWith('Ver el texto'))

    /** The right answer, the way each type is answered: an option, or the first alternative. */
    const rightAnswer = (question: Question) => question.options ? question.answer : question.answer.split(/\s+\/\s+/)[0]!

    /** What the form holds as the answer right now, as the learner sees it. */
    const answerOnScreen = (page: VueWrapper, question: Question) => question.options
      ? page.find('[role="radio"][aria-checked="true"]').attributes('value')
      : (page.find('input').element as HTMLInputElement).value

    async function answer(page: VueWrapper, question: Question) {
      if (question.options) {
        await page.findAll('[role="radio"]').find(option => option.attributes('value') === question.answer)!.trigger('click')
      } else {
        await page.find('input').setValue(rightAnswer(question))
      }
    }

    /** Opens the passage from its native button, which Enter and Space activate on their own. */
    async function openPassage(page: VueWrapper) {
      const toggle = passageToggle(page)

      expect(toggle, 'no hay botón para ver el texto').toBeDefined()
      expect(toggle!.element.tagName).toBe('BUTTON')
      expect(toggle!.attributes('type')).toBe('button')
      expect(toggle!.attributes('tabindex')).not.toBe('-1')
      expect(toggle!.element.closest('form'), 'abrir el texto no debe enviar la respuesta').toBeNull()
      expect(toggle!.attributes('aria-expanded')).toBe('false')

      ;(toggle!.element as HTMLElement).focus()
      expect(document.activeElement).toBe(toggle!.element)

      await toggle!.trigger('click')
      await flushPromises()

      expect(toggle!.attributes('aria-expanded')).toBe('true')

      return page.find(`#${toggle!.attributes('aria-controls')}`)
    }

    it.each([
      { name: 'travel-q2', reading: travel, question: byTram },
      { name: 'a written question', reading: food, question: written }
    ])('shows the text of $name before correcting, without recording anything', async ({ reading, question }) => {
      const id = readingItemId(reading, question)
      const attempt = review(undefined, id, false, addDays(day(), -1))

      save({ [id]: attempt })

      const page = await mountSuspended(Repaso, { attachTo: document.body })
      onTestFinished(() => page.unmount())
      await flushPromises()

      expect(page.text()).toContain(question.question)
      // Collapsed until asked for: the answer is in the text, so it does not show by itself.
      expect(page.text()).not.toContain(firstParagraph(reading.text))
      expect(passageToggle(page)!.find('[lang="en"]').text()).toBe(reading.title)

      await answer(page, question)
      expect(answerOnScreen(page, question)).toBe(rightAnswer(question))

      const passage = await openPassage(page)

      expect(passage.find('[lang="en"]').text()).toContain(firstParagraph(reading.text))
      expect(answerOnScreen(page, question), 'abrir el texto ha borrado la respuesta').toBe(rightAnswer(question))
      expect(load()[id], 'abrir el texto ha contado como intento').toEqual(attempt)

      await page.find('form').trigger('submit')
      await flushPromises()

      expect(page.text()).toContain('¡Correcto!')
      expect(load()[id]).toMatchObject({ id, box: 2, hits: 1, misses: 1, last: day() })
    })

    it('shows in a mixed session the text of the reading question on screen', async () => {
      const ids = [frasesItemId(exercise), readingItemId(travel, byTram), readingItemId(food, written)]

      // Stored in this order, which is the order the session asks them in.
      save(Object.fromEntries(ids.map(id => [id, review(undefined, id, false, addDays(day(), -1))])))

      const page = await mountSuspended(Repaso, { attachTo: document.body })
      onTestFinished(() => page.unmount())
      await flushPromises()

      /** Corrects the exercise on screen and moves on to the next one. */
      async function next() {
        await page.find('form').trigger('submit')
        await flushPromises()
        await page.find('form').trigger('submit')
        await flushPromises()
      }

      expect(page.text()).toContain(exercise.prompt)
      expect(passageToggle(page), 'una frase no tiene texto que leer').toBeUndefined()

      await page.find('input').setValue(exercise.solution)
      await next()

      for (const [reading, other, question] of [[travel, food, byTram], [food, travel, written]] as const) {
        expect(page.text()).toContain(question.question)

        const passage = await openPassage(page)

        expect(passageToggle(page)!.text()).toContain(reading.title)
        expect(passage.text()).toContain(firstParagraph(reading.text))
        expect(passage.text()).not.toContain(firstParagraph(other.text))

        await answer(page, question)
        await next()
      }

      expect(page.text()).toContain('Repaso terminado: 3 de 3')
      ids.forEach(id => expect(load()[id]).toMatchObject({ hits: 1, misses: 1 }))
    })
  })

  it('shows on /progreso what has been practised', async () => {
    await fail()

    const page = await mountSuspended(Progreso)
    onTestFinished(() => page.unmount())
    await flushPromises()

    expect(page.text()).toContain(`1 de ${items().length} ejercicios practicados`)
    expect(page.text()).toContain('Repasar hoy (1)')
    expect(page.text()).toContain(exercise.prompt)
    expect(page.text()).toContain(exercise.solution)
    // Practised / hits / misses / mastered / due: one exercise, one miss, and it is due today.
    const row = page.findAll('tbody tr').find(candidate => candidate.text().startsWith('Present Simple'))!

    expect(row.text()).toBe(`Present Simple1 / ${itemsOfTense('present-simple').length}0101`)
  })

  it('loads clip content before showing failed clips', async () => {
    const clip = clips[0]!
    const exercise = clip.exercises[0]!
    const id = clipItemId(clip, exercise)

    save({ [id]: review(undefined, id, false, today) })
    forgetClipItems()

    const page = await mountSuspended(Progreso)
    onTestFinished(() => page.unmount())
    await flushPromises()

    await vi.waitFor(() => {
      expect(page.text()).toContain(exercise.prompt)
      expect(page.text()).toContain(exercise.solution)
    })
  })

  describe('when the clip content fails to download', () => {
    const clip = clips[0]!
    const exercise = clip.exercises[0]!
    const id = clipItemId(clip, exercise)
    let importer: ReturnType<typeof vi.spyOn>
    let real: (typeof lazyClipFiles)[string]

    beforeEach(() => {
      forgetClips()
      forgetClipItems()

      const [first] = Object.keys(lazyClipFiles)
      real = lazyClipFiles[first!]!

      importer = vi.spyOn(lazyClipFiles, first!)
        .mockImplementationOnce(() => Promise.reject(new Error('Failed to fetch dynamically imported module')))
        .mockImplementation(real)
      onTestFinished(() => {
        vi.restoreAllMocks()
        forgetClips()
      })
    })

    const retry = (page: Awaited<ReturnType<typeof mountSuspended>>) =>
      page.findAll('button').find(button => button.text().trim() === 'Reintentar')!

    it('shows the error on /progreso and loads the failed clips on retry', async () => {
      save({ [id]: review(undefined, id, false, today) })

      const page = await mountSuspended(Progreso)
      onTestFinished(() => page.unmount())
      await flushPromises()

      expect(page.text()).toContain('No se han podido cargar los clips')
      expect(importer).toHaveBeenCalledTimes(1)

      await retry(page).trigger('click')

      await vi.waitFor(() => expect(page.text()).toContain(exercise.prompt))
      expect(page.text()).not.toContain('No se han podido cargar los clips')
      expect(importer).toHaveBeenCalledTimes(2)
    })

    it('shows the error on /repaso instead of an empty queue and starts the session on retry', async () => {
      save({ [id]: review(undefined, id, false, today) })

      const page = await mountSuspended(Repaso)
      onTestFinished(() => page.unmount())
      await flushPromises()

      expect(page.text()).toContain('No se han podido cargar los clips')
      expect(page.text()).not.toContain('Hoy no toca repasar nada')
      // Only clips are due, so there is nothing to go on with in the meantime.
      expect(page.text()).not.toContain('Seguir sin los clips')
      expect(load()[id]!.misses).toBe(1)

      await retry(page).trigger('click')
      await vi.waitFor(() => expect(page.text()).toContain('Ejercicio 1 de'))

      expect(load()[id]!.misses).toBe(1)
    })

    it('downloads a clip that falls due on an empty /repaso when the round is started', async () => {
      const page = await mountSuspended(Repaso)
      onTestFinished(() => page.unmount())
      await flushPromises()

      expect(page.text()).toContain('Hoy no toca repasar nada')
      expect(importer).not.toHaveBeenCalled()

      save({ [id]: review(undefined, id, false, today) })
      window.dispatchEvent(new StorageEvent('storage', { key: storageKey, newValue: localStorage.getItem(storageKey), storageArea: localStorage }))
      await flushPromises()

      const start = () => page.findAll('button').find(button => button.text().includes('Empezar el repaso'))!

      await start().trigger('click')
      await flushPromises()

      // The first download fails: the usual error, not an empty round.
      expect(page.text()).toContain('No se han podido cargar los clips')
      expect(page.text()).not.toContain('Hoy no toca repasar nada')

      await retry(page).trigger('click')
      await vi.waitFor(() => expect(page.text()).toContain('Ejercicio 1 de 1'))
      expect(importer).toHaveBeenCalledTimes(2)
      expect(load()[id]!.misses).toBe(1)
    })

    it('goes on with the rest of a mixed queue and asks the clips once the download recovers', async () => {
      const sentence = exercisesOf('present-simple')[0]!
      const sentenceId = frasesItemId(sentence)
      const clipAttempt = review(undefined, id, false, today)
      const button = (page: Awaited<ReturnType<typeof mountSuspended>>, label: string) =>
        page.findAll('button').find(candidate => candidate.text().includes(label))
      const current = (page: Awaited<ReturnType<typeof mountSuspended>>) => (page.vm as unknown as { item: Item }).item

      localStorage.removeItem(unavailableKey)
      save({ [sentenceId]: review(undefined, sentenceId, false, today), [id]: clipAttempt })

      const page = await mountSuspended(Repaso)
      onTestFinished(() => page.unmount())
      await flushPromises()

      /** Misses the sentence on screen, so it stays due for the rounds that follow. */
      async function miss() {
        expect(current(page).id).toBe(sentenceId)
        await page.find('input').setValue('nope')
        await page.find('form').trigger('submit')
        await flushPromises()
        await page.find('form').trigger('submit')
        await flushPromises()
      }

      expect(page.text()).toContain('No se han podido cargar los clips')
      expect(page.text()).toContain('puedes repasar 1 ejercicio de frases, verbos y reading y dejar para después 1 ejercicio de clips')

      await button(page, 'Seguir sin los clips')!.trigger('click')
      await flushPromises()

      expect(page.text()).toContain('Ejercicio 1 de 1')
      expect(page.text()).toContain('1 ejercicio de clips para después')
      await miss()

      expect(page.text()).toContain('Repaso terminado: 0 de 1')
      expect(page.text()).toContain('Has dejado para después 1 ejercicio de clips')
      // Deferring is not answering: the clip keeps its attempt, box and due date, and its
      // video is not taken for a dead one.
      expect(load()[id]).toEqual(clipAttempt)
      expect(loadUnavailable()).toEqual([])

      // The next local round neither waits for the clips nor asks for them again.
      await button(page, 'Otra ronda (quedan 1)')!.trigger('click')
      await flushPromises()

      expect(importer).toHaveBeenCalledTimes(1)
      expect(page.text()).not.toContain('No se han podido cargar los clips')
      expect(page.text()).toContain('Ejercicio 1 de 1')
      await miss()
      expect(importer).toHaveBeenCalledTimes(1)

      await button(page, 'Reintentar los clips')!.trigger('click')
      await vi.waitFor(() => expect(current(page)?.id).toBe(id))

      // The recovered round brings only the clip: the sentence, answered twice, is not asked again.
      expect(importer).toHaveBeenCalledTimes(2)
      expect(page.text()).toContain('Ejercicio 1 de 1')
      expect(page.text()).not.toContain('para después')
      expect(load()[sentenceId]!.misses).toBe(3)
      expect(load()[id]).toEqual(clipAttempt)
    })

    describe('when a clip falls due during a round without any', () => {
      const sentence = exercisesOf('present-simple')[0]!
      const sentenceId = frasesItemId(sentence)
      const clipAttempt = review(undefined, id, false, today)
      const button = (page: Awaited<ReturnType<typeof mountSuspended>>, label: string) =>
        page.findAll('button').find(candidate => candidate.text().includes(label))
      const current = (page: Awaited<ReturnType<typeof mountSuspended>>) => (page.vm as unknown as { item?: Item }).item
      const player = (page: Awaited<ReturnType<typeof mountSuspended>>) => page.findComponent({ name: 'ClipPlayer' })

      /**
       * Opens /repaso with only a sentence due, misses the clip in "another tab" while the round
       * runs, then ends the round on the sentence and asks for another one.
       */
      async function finishWrittenRound() {
        localStorage.removeItem(unavailableKey)
        const sentenceAttempt = review(undefined, sentenceId, false, today)
        save({ [sentenceId]: sentenceAttempt })

        const page = await mountSuspended(Repaso, { global: { stubs: { ClipPlayer: true } } })
        onTestFinished(() => page.unmount())
        await flushPromises()

        expect(page.text()).toContain('Ejercicio 1 de 1')
        expect(current(page)!.id).toBe(sentenceId)
        expect(importer).not.toHaveBeenCalled()

        save({ [sentenceId]: sentenceAttempt, [id]: clipAttempt })
        window.dispatchEvent(new StorageEvent('storage', { key: storageKey, newValue: localStorage.getItem(storageKey), storageArea: localStorage }))
        await flushPromises()

        await page.find('input').setValue('nope')
        await page.find('form').trigger('submit')
        await flushPromises()
        await page.find('form').trigger('submit')
        await flushPromises()

        expect(page.text()).toContain('Repaso terminado: 0 de 1')
        await button(page, 'Otra ronda (quedan 2)')!.trigger('click')
        await flushPromises()

        return page
      }

      /** The clip is asked with its content: prompt, solution and player, not the light index. */
      async function expectPlayableClip(page: Awaited<ReturnType<typeof mountSuspended>>) {
        await vi.waitFor(() => expect(current(page)?.id).toBe(id))

        // The round still takes first what this visit has not asked: the clip, not the sentence.
        expect(page.text()).toContain('Ejercicio 1 de 1')
        expect(current(page)!.prompt).toBe(exercise.prompt)
        expect(current(page)!.solution).toBe(exercise.solution)
        expect(current(page)!.clip?.videoId).toBe(clip.videoId)
        expect(page.text()).toContain(exercise.prompt)
        expect(player(page).exists()).toBe(true)
        expect(player(page).props('videoId')).toBe(clip.videoId)
        expect(load()[id]).toEqual(clipAttempt)
      }

      it('downloads it before the next round', async () => {
        importer.mockReset().mockImplementation(real)

        const page = await finishWrittenRound()

        await expectPlayableClip(page)
        expect(importer).toHaveBeenCalledTimes(1)
        expect(page.text()).not.toContain('No se han podido cargar los clips')
      })

      it('shows the error over the finished round, takes no round and loads the clip on retry', async () => {
        const page = await finishWrittenRound()

        expect(importer).toHaveBeenCalledTimes(1)
        expect(page.text()).toContain('No se han podido cargar los clips')
        expect(page.text()).not.toContain('Repaso terminado')
        expect(page.text()).toContain('Seguir sin los clips')
        expect(player(page).exists()).toBe(false)
        // A failed download is not an answer: the clip stays due with the attempt it had.
        expect(load()[id]).toEqual(clipAttempt)
        expect(isDue(load()[id]!)).toBe(true)

        await retry(page).trigger('click')

        await expectPlayableClip(page)
        expect(importer).toHaveBeenCalledTimes(2)
      })

      it('goes on with the written exercises left when the download fails', async () => {
        const page = await finishWrittenRound()

        expect(page.text()).toContain('No se han podido cargar los clips')

        await button(page, 'Seguir sin los clips')!.trigger('click')
        await flushPromises()

        expect(page.text()).toContain('Ejercicio 1 de 1')
        expect(page.text()).toContain('1 ejercicio de clips para después')
        expect(current(page)!.id).toBe(sentenceId)
        expect(player(page).exists()).toBe(false)
        expect(importer).toHaveBeenCalledTimes(1)
        expect(load()[id]).toEqual(clipAttempt)
      })
    })
  })

  it('reports imported attempts and keeps existing progress', async () => {
    const existing = review(undefined, 'x', false, today)
    const imported = review(undefined, 'y', true, today)

    save({ x: existing })

    const page = await mountSuspended(Progreso)
    onTestFinished(() => page.unmount())
    await flushPromises()

    const input = page.find<HTMLInputElement>('input[type="file"]')
    const file = new File([serialize({ y: imported })], 'progress.json', { type: 'application/json' })

    Object.defineProperty(input.element, 'files', { value: [file] })
    await input.trigger('change')
    await flushPromises()

    expect(page.text()).toContain('Importados 1 intentos, 1 nuevos')
    expect(load()).toEqual({ x: existing, y: imported })
  })

  it('ignores a future import and keeps the exercise in /repaso', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(`${today}T12:00:00Z`))
    onTestFinished(() => vi.useRealTimers())

    const id = frasesItemId(exercise)
    const existing = review(undefined, id, false, today)
    const future = { ...existing, last: addDays(today, 2), due: addDays(today, 2) }

    save({ [id]: existing })

    const progress = await mountSuspended(Progreso)
    onTestFinished(() => progress.unmount())
    await flushPromises()

    const input = progress.find<HTMLInputElement>('input[type="file"]')
    const file = new File([serialize({ [id]: future })], 'future.json', { type: 'application/json' })

    Object.defineProperty(input.element, 'files', { value: [file] })
    await input.trigger('change')
    await flushPromises()

    expect(progress.text()).toContain('El fichero no tiene ningún intento válido')
    expect(load()).toEqual({ [id]: existing })

    const reviewPage = await mountSuspended(Repaso)
    onTestFinished(() => reviewPage.unmount())
    await flushPromises()

    expect(reviewPage.text()).toContain(exercise.prompt)
  })

  it('keeps speaking attempts out of the shared review queue', async () => {
    const tense = tenses[0]!
    const example = tense.examples[0]!
    const id = speakingItemId(tense, example)

    save({ [id]: review(undefined, id, false, today) })

    const page = await mountSuspended(Repaso)
    onTestFinished(() => page.unmount())
    await flushPromises()

    expect(page.text()).toContain('Hoy no toca repasar nada')
    expect(page.text()).not.toContain('Ejercicio 1 de 1')
  })

  /** The cells of the /progreso tense row, the last of which is "Para hoy". */
  const tenseRow = (page: VueWrapper, tenseId: string) =>
    page.findAll('tbody tr').find(row => row.find('th').text() === tenseById(tenseId)!.name)!

  /** The /progreso card of a section, by its label. */
  const sectionCard = (page: VueWrapper, label: string) =>
    page.findAll('dl > div').find(card => card.find('dt').text() === label)!

  /** Every "N para repasar" on the section cards. */
  const reviewCounts = (page: VueWrapper) =>
    [...page.text().matchAll(/(\d+) para repasar/g)].map(match => Number(match[1]))

  it('shows nothing to review on /progreso when only speaking is due, and points to /speaking', async () => {
    const tense = tenses[0]!
    const example = tense.examples[0]!
    const id = speakingItemId(tense, example)

    save({ [id]: review(undefined, id, false, today) })

    const page = await mountSuspended(Progreso)
    onTestFinished(() => page.unmount())
    await flushPromises()

    expect(page.text()).toContain('Nada que repasar hoy')

    const link = page.findAll('a').find(a => a.text().includes('Nada que repasar hoy'))

    expect(link?.attributes('aria-disabled')).toBe('true')
    expect(tenseRow(page, tense.id).findAll('td').at(-1)!.text()).toBe('0')
    expect(reviewCounts(page).every(count => count === 0)).toBe(true)

    const speaking = sectionCard(page, itemKindLabels.speaking)

    expect(speaking.text()).not.toContain('para repasar')
    expect(speaking.find('a[href="/speaking"]').text()).toBe('1 para practicar en Speaking')

    const failure = page.findAll('li').find(item => item.text().includes(example.en))!

    expect(failure.text()).toContain('toca hoy en Speaking')
    expect(failure.find('a[href="/speaking"]').exists()).toBe(true)
  })

  it('does not link to /speaking from /progreso when no speaking is due', async () => {
    const tense = tenses[0]!
    const id = speakingItemId(tense, tense.examples[0]!)

    // Hit today: back in two days, so nothing is due now.
    save({ [id]: review(undefined, id, true, day()) })

    const page = await mountSuspended(Progreso)
    onTestFinished(() => page.unmount())
    await flushPromises()

    const speaking = sectionCard(page, itemKindLabels.speaking)

    expect(speaking.text()).toContain('1 de')
    expect(speaking.text()).not.toContain('para repasar')
    expect(speaking.find('a[href="/speaking"]').exists()).toBe(false)
  })

  it('counts no review on /progreso for a due clip whose video is hidden', async () => {
    // One that drills a tense, so its row in the tense table is there to check.
    const clip = clips.find(candidate => candidate.exercises[0]!.tenseId)!
    const exercise = clip.exercises[0]!
    const id = clipItemId(clip, exercise)
    const tenseId = exercise.tenseId

    save({ [id]: review(undefined, id, false, today) })
    saveUnavailable([clip.videoId])
    onTestFinished(() => clearUnavailable())

    const page = await mountSuspended(Progreso)
    onTestFinished(() => page.unmount())
    await flushPromises()

    expect(page.text()).toContain('Nada que repasar hoy')
    expect(sectionCard(page, itemKindLabels.clips).text()).toContain('0 para repasar')
    expect(reviewCounts(page).every(count => count === 0)).toBe(true)

    expect(tenseRow(page, tenseId).findAll('td').at(-1)!.text()).toBe('0')

    await vi.waitFor(() => expect(page.text()).toContain(exercise.prompt))

    const failure = page.findAll('li').find(item => item.text().includes(exercise.prompt))!

    expect(failure.text()).not.toContain('toca hoy')
    expect(failure.text()).toContain('vídeo oculto')
  })

  it('adds up the /progreso due figures to the "Repasar hoy" button', async () => {
    const tense = tenses[0]!
    const [playable, hidden] = [clips[0]!, clips.find(clip => clip.videoId !== clips[0]!.videoId)!]
    const reading = items().find(item => item.kind === 'reading')!
    const verb = items().find(item => item.kind === 'verbos')!
    const ids = [
      frasesItemId(exercise),
      verb.id,
      reading.id,
      clipItemId(playable, playable.exercises[0]!),
      clipItemId(hidden, hidden.exercises[0]!),
      speakingItemId(tense, tense.examples[0]!)
    ]

    save(Object.fromEntries(ids.map(id => [id, review(undefined, id, false, today)])))
    saveUnavailable([hidden.videoId])
    onTestFinished(() => clearUnavailable())

    const session = await progressSession()
    const page = await mountSuspended(Progreso)
    onTestFinished(() => page.unmount())
    await flushPromises()

    const byKind = itemKinds.map(kind => session.statsOf(itemsOfKind(kind)))
    const due = byKind.reduce((sum, stats) => sum + stats.due, 0)

    // The sentence, the verb, the reading question and the playable clip.
    expect(session.pending.value).toHaveLength(4)
    expect(due).toBe(session.pending.value.length)
    expect(byKind.reduce((sum, stats) => sum + stats.practiceDue, 0)).toBe(1)
    expect(session.statsOf(items())).toMatchObject({ due: 4, practiceDue: 1 })
    expect(session.isReviewable(itemById(ids[4]!)!)).toBe(false)
    expect(session.isReviewable(itemById(ids[5]!)!)).toBe(false)
    expect(session.isReviewable(itemById(ids[3]!)!)).toBe(true)

    expect(page.text()).toContain('Repasar hoy (4)')
    expect(reviewCounts(page).reduce((sum, count) => sum + count, 0)).toBe(4)
    expect(sectionCard(page, itemKindLabels.speaking).find('a[href="/speaking"]').text()).toBe('1 para practicar en Speaking')
  })

  it('rejects an empty import without changing saved progress', async () => {
    const existing = review(undefined, 'x', false, today)

    save({ x: existing })

    const page = await mountSuspended(Progreso)
    onTestFinished(() => page.unmount())
    await flushPromises()

    const input = page.find<HTMLInputElement>('input[type="file"]')
    const file = new File(['{}'], 'empty.json', { type: 'application/json' })

    Object.defineProperty(input.element, 'files', { value: [file] })
    await input.trigger('change')
    await flushPromises()

    expect(page.text()).toContain('El fichero no tiene ningún intento válido')
    expect(load()).toEqual({ x: existing })
  })

  it('only resets progress after confirmation', async () => {
    const attempt = review(undefined, 'x', false, today)

    save({ x: attempt })
    saveUnavailable(['video-id'])

    const page = await mountSuspended(Progreso)
    onTestFinished(() => page.unmount())
    await flushPromises()

    const resetButton = page.findAll('button').find(button => button.text().trim() === 'Reiniciar')!

    await resetButton.trigger('click')
    await flushPromises()

    expect(page.text()).toContain('¿Reiniciar progreso?')
    expect(page.text()).toContain('recuperarán los vídeos ocultos')

    const cancel = page.findAll('button').find(button => button.text().trim() === 'Cancelar')!

    await cancel.trigger('click')
    await flushPromises()
    expect(load()).toEqual({ x: attempt })

    await resetButton.trigger('click')
    await flushPromises()

    const confirm = page.findAll('button').find(button => button.text().trim() === 'Sí, reiniciar')!

    await confirm.trigger('click')
    expect(load()).toEqual({})
    expect(loadUnavailable()).toEqual([])
  })

  it('shows and restores unavailable clips from progress', async () => {
    saveUnavailable(['video-id'])

    const page = await mountSuspended(Progreso)
    onTestFinished(() => page.unmount())
    await flushPromises()
    onTestFinished(() => clearUnavailable())

    expect(page.text()).toContain('1 clip oculto porque el vídeo no se pudo reproducir')

    await page.findAll('button').find(button => button.text().trim() === 'Recuperar clips ocultos')!.trigger('click')
    await flushPromises()

    expect(loadUnavailable()).toEqual([])
    expect(page.text()).not.toContain('clip oculto porque el vídeo no se pudo reproducir')
  })
})

describe('clips that fail while /progreso is open', () => {
  const clip = clips[0]!
  const exercise = clip.exercises[0]!
  const id = clipItemId(clip, exercise)
  let importer: ReturnType<typeof vi.spyOn>
  let real: () => Promise<unknown>

  beforeEach(() => {
    clear()
    forgetClips()
    forgetClipItems()

    const [first] = Object.keys(lazyClipFiles)

    real = lazyClipFiles[first!]!
    importer = vi.spyOn(lazyClipFiles, first!)
    onTestFinished(() => {
      vi.restoreAllMocks()
      forgetClips()
    })
  })

  const retry = (page: Awaited<ReturnType<typeof mountSuspended>>) =>
    page.findAll('button').find(button => button.text().trim() === 'Reintentar')!

  async function importFailure(page: Awaited<ReturnType<typeof mountSuspended>>) {
    const input = page.find<HTMLInputElement>('input[type="file"]')
    const file = new File([serialize({ [id]: review(undefined, id, false, today) })], 'progreso.json', { type: 'application/json' })

    Object.defineProperty(input.element, 'files', { value: [file] })
    await input.trigger('change')
    await flushPromises()
  }

  it('does not download the clips while there are no failed clips', async () => {
    const page = await mountSuspended(Progreso)
    await flushPromises()

    expect(importer).not.toHaveBeenCalled()
    expect(itemById(id)!.prompt).toBe('')
    expect(page.text()).not.toContain('Cargando el enunciado')
  })

  it('completes an imported failed clip without leaving the page', async () => {
    const page = await mountSuspended(Progreso)
    await flushPromises()

    await importFailure(page)

    expect(page.text()).toContain('Importados 1 intentos, 1 nuevos')
    await vi.waitFor(() => {
      expect(page.text()).toContain(exercise.prompt)
      expect(page.text()).toContain(exercise.solution)
    })
    expect(page.text()).not.toContain('Cargando el enunciado')
    expect(load()[id]).toMatchObject({ hits: 0, misses: 1, box: 1 })
  })

  it('completes a failed clip that arrives from another tab, loading once for repeated changes', async () => {
    const page = await mountSuspended(Progreso)
    await flushPromises()

    const otherId = clipItemId(clips[1]!, clips[1]!.exercises[0]!)
    const write = (progress: Progress) => {
      save(progress)
      window.dispatchEvent(new StorageEvent('storage', { key: storageKey, newValue: serialize(progress), storageArea: localStorage }))
    }
    const first = { [id]: review(undefined, id, false, today) }

    write(first)
    write({ ...first, [otherId]: review(undefined, otherId, false, today) })
    await flushPromises()

    await vi.waitFor(() => expect(page.text()).toContain(exercise.prompt))
    expect(importer).toHaveBeenCalledTimes(1)
  })

  it('shows a loading state while the clips download', async () => {
    let release!: () => void

    importer.mockImplementation(() => new Promise(resolve => (release = () => resolve(real()))))

    const page = await mountSuspended(Progreso)
    await flushPromises()
    await importFailure(page)

    expect(page.text()).toContain('Cargando el enunciado del clip…')

    release()
    await vi.waitFor(() => expect(page.text()).toContain(exercise.prompt))
    expect(page.text()).not.toContain('Cargando el enunciado')
  })

  it('shows the error after a failed download and recovers on retry', async () => {
    importer
      .mockImplementationOnce(() => Promise.reject(new Error('Failed to fetch dynamically imported module')))
      .mockImplementation(real)

    const page = await mountSuspended(Progreso)
    await flushPromises()
    await importFailure(page)

    expect(page.text()).toContain('No se han podido cargar los clips')
    expect(importer).toHaveBeenCalledTimes(1)

    await retry(page).trigger('click')

    await vi.waitFor(() => expect(page.text()).toContain(exercise.prompt))
    expect(page.text()).not.toContain('No se han podido cargar los clips')
    expect(load()[id]).toMatchObject({ hits: 0, misses: 1, box: 1 })
  })
})

describe('items', () => {
  it('gives every exercise of every section a unique id', () => {
    const ids = items().map(item => item.id)

    expect(new Set(ids).size).toBe(ids.length)
    expect(new Set(items().map(item => item.kind))).toEqual(new Set(['frases', 'verbos', 'reading', 'clips', 'speaking']))
    expect(items().filter(item => item.kind === 'speaking')).toHaveLength(335)
    expect(items().filter(item => item.kind === 'speaking').every(item => item.tenseId !== '')).toBe(true)
  })

  it('finds back the exercise of a stored attempt', () => {
    const attempt = review(undefined, 'verbos:go:past', false, today)

    expect(itemById(attempt.id)?.solution).toBe('went')
    expect(itemById('verbos:go:third')?.solution).toBe('goes')
    expect(itemById('frases:does-not-exist')).toBeUndefined()
  })

  it('finds a speaking example by its tense and sentence', () => {
    const tense = tenses[0]!
    const example = tense.examples[0]!

    expect(itemById(speakingItemId(tense, example))).toMatchObject({
      kind: 'speaking',
      tenseId: tense.id,
      solution: example.en
    })
  })
})
