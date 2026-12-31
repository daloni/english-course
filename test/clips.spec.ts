import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import { defineComponent, onUnmounted } from 'vue'
import ClipsIndex from '../app/pages/clips/index.vue'
import ClipsPractice from '../app/pages/clips/practica.vue'
import { levels, tenses } from '../app/utils/content'
import { clipFiles as lazyClipFiles, forgetClips, loadClips } from '../app/utils/clips'
import { clipFiles, clips } from './fixtures/clips'
import { gapCount, normalize } from '../app/utils/check'
import { clipItemId, day, items, load, review, save, setClipItems, storageKey } from '../app/utils/progress'
import { clearUnavailable, loadUnavailable, saveUnavailable, unavailableKey } from '../app/utils/unavailable'
import { useClips } from '../app/composables/useClips'
import { useProgress } from '../app/composables/useProgress'

// Guards content/clips/ and the pages that play it: a window that does not last, a gap that
// does not fill back into the sentence, or a tense nobody teaches fails here.

/** Clips per round on /clips/practica. */
const roundSize = 10

const duplicates = (values: string[]) => values.filter((value, i) => values.indexOf(value) !== i)

setClipItems(clips)

function expectText(value: unknown, label: string) {
  expect(typeof value, `${label} must be a string`).toBe('string')
  expect((value as string).trim(), `${label} must not be empty`).not.toBe('')
}

// The iframe is never mounted in the tests: the API script only loads in a real browser, and
// what matters here is what the page does around it, including when it reports a dead video.
let playerMounts = 0
let playerUnmounts = 0

const stubs = {
  ClipPlayer: defineComponent({
    name: 'ClipPlayer',
    emits: ['unavailable'],
    setup() {
      playerMounts += 1
      onUnmounted(() => playerUnmounts += 1)
    },
    template: '<div data-testid="player" />'
  })
}

describe('content/clips', () => {
  it('keeps clip JSON behind async loaders', () => {
    expect(Object.values(lazyClipFiles).every(load => typeof load === 'function')).toBe(true)
  })

  it('has unique ids across every file', () => {
    expect(clips).toHaveLength(Object.values(clipFiles).flat().length)
    expect(duplicates(clips.map(clip => clip.id))).toEqual([])
  })

  describe.each(clips.map(clip => [clip.id, clip] as const))('%s', (_id, clip) => {
    // The id is derived, not assigned: ingesting the same source again has to produce the same
    // ids, or the attempts stored in localStorage would point at the wrong clips.
    it('is named after its video and its start', () => {
      expect(clip.videoId, 'videoId must be a YouTube id').toMatch(/^[\w-]{11}$/)
      expect(clip.id).toBe(`${clip.videoId}:${clip.startMs}`)
    })

    it('plays a window that lasts', () => {
      expect(Number.isInteger(clip.startMs) && clip.startMs >= 0, 'startMs').toBe(true)
      expect(clip.endMs).toBeGreaterThan(clip.startMs)
      // A whole scene is not a clip: one sentence, a few seconds of it.
      expect(clip.endMs - clip.startMs).toBeLessThanOrEqual(15_000)
    })

    it('has the required fields', () => {
      expectText(clip.text, 'text')
      expectText(clip.channel, 'channel')
      expect(levels).toContain(clip.level)
      expect(clip.exercises.length, 'a clip with no exercise cannot be studied').toBeGreaterThan(0)
      expect(duplicates(clip.exercises.map(exercise => exercise.id))).toEqual([])
    })

    // The invariant the whole section rests on: what the gap asks is what is said in the clip.
    // Compared after `normalize`, the same way an answer is corrected, so a contraction in the
    // captions ("We're") does not fight the full form in the solution ("are").
    it('fills every gap back into the sentence', () => {
      for (const exercise of clip.exercises) {
        expectText(exercise.solution, `${exercise.id}.solution`)
        expect(exercise.prompt, `${exercise.id}.prompt needs a ___ gap`).toContain('___')
        expect(normalize(exercise.prompt.replace('___', exercise.solution))).toBe(normalize(clip.text))
      }
    })

    // An expression gap drills no particular tense and says so with an empty tenseId, like the
    // reading questions. Anything else has to be a tense the site actually teaches.
    it('drills a tense that exists, or none at all', () => {
      for (const exercise of clip.exercises) {
        if (exercise.tenseId !== '') {
          expect(tenses.map(tense => tense.id), `${exercise.id}.tenseId`).toContain(exercise.tenseId)
        }
      }
    })

    // #94: a prompt with two ___ needs a solution with two slash-separated parts, or checkExercise
    // grades against the wrong gap count and a half-right answer is marked correct.
    it('has as many solution parts as gaps in its prompt', () => {
      for (const exercise of clip.exercises) {
        const gaps = gapCount(exercise.prompt)
        const parts = gaps > 1 ? exercise.solution.split(/\s*\/\s*/) : [exercise.solution]

        expect(parts.length, `${exercise.id}: ${gaps} gap(s) but solution "${exercise.solution}"`).toBe(gaps)
      }
    })
  })
})

describe('the review queue', () => {
  it('carries every clip gap, with its clip', () => {
    const clipItems = items().filter(item => item.kind === 'clips')

    expect(clipItems).toHaveLength(clips.flatMap(clip => clip.exercises).length)

    for (const item of clipItems) {
      // /repaso plays the video before asking, so the item has to know where it came from.
      expect(item.clip, `${item.id} must carry its clip`).toBeDefined()
      expect(item.id, 'the id has to name the clip it belongs to').toContain(`clips:${item.clip!.id}:`)
    }
  })

  // A dead video cannot be replayed, so its due gap must not promise a review /repaso can't ask.
  it('drops a due exercise from the queue once its clip is marked unavailable', async () => {
    localStorage.removeItem(storageKey)
    localStorage.removeItem(unavailableKey)
    onTestFinished(() => {
      localStorage.removeItem(storageKey)
      localStorage.removeItem(unavailableKey)
    })

    const clip = clips[0]!
    const exercise = clip.exercises[0]!
    const id = clipItemId(clip, exercise)

    save({ [id]: review(undefined, id, false, day()) })
    saveUnavailable([clip.videoId])

    let session!: ReturnType<typeof useProgress>
    const Harness = defineComponent({
      setup() {
        session = useProgress()
        return () => null
      }
    })

    await mountSuspended(Harness)
    await flushPromises()

    expect(session.pending.value.some(item => item.id === id)).toBe(false)
  })

  it('restores a marked clip to playable and pending after clearing the list', async () => {
    localStorage.removeItem(storageKey)
    localStorage.removeItem(unavailableKey)

    const clip = clips[0]!
    const exercise = clip.exercises[0]!
    const id = clipItemId(clip, exercise)

    save({ [id]: review(undefined, id, false, day()) })
    saveUnavailable([clip.videoId])

    let clipSession!: ReturnType<typeof useClips>
    let progressSession!: ReturnType<typeof useProgress>
    const Harness = defineComponent({
      setup() {
        clipSession = useClips({ load: false })
        progressSession = useProgress()
        return () => null
      }
    })

    const page = await mountSuspended(Harness)
    await clipSession.load()
    await flushPromises()
    onTestFinished(() => {
      clearUnavailable()
      page.unmount()
    })

    expect(clipSession.playable.value.some(candidate => candidate.videoId === clip.videoId)).toBe(false)
    expect(progressSession.pending.value.some(item => item.id === id)).toBe(false)

    clearUnavailable()
    await flushPromises()

    expect(clipSession.playable.value.some(candidate => candidate.videoId === clip.videoId)).toBe(true)
    expect(progressSession.pending.value.some(item => item.id === id)).toBe(true)
  })
})

describe('/clips', () => {
  type Page = Awaited<ReturnType<typeof mountSuspended>>

  const radioGroup = (page: Page, legend: string) =>
    page.findAll('[role="radiogroup"]').find(group => group.find('legend').text() === legend)!

  const radio = (page: Page, legend: string, value: string) =>
    radioGroup(page, legend).findAll('[role="radio"]').find(radio => radio.attributes('value') === value)!

  const checkedValue = (page: Page, legend: string) =>
    radioGroup(page, legend).find('[role="radio"][aria-checked="true"]').attributes('value')

  const loadMore = (page: Page) => page.findAll('button').find(button => button.text() === 'Mostrar más')!

  const mostCommon = (values: string[]) =>
    values.reduce((best, value, _i, all) =>
      all.filter(other => other === value).length > all.filter(other => other === best).length ? value : best)

  /**
   * One press of a key on the focused element, as the browser sends it. The roving focus of
   * Reka moves on keydown, and the radio it lands on checks itself in a `setTimeout` only while
   * an arrow key is held, so the timer has to run before the keyup.
   */
  async function press(key: string) {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
    await flushPromises()
    await new Promise(resolve => setTimeout(resolve, 0))
    document.activeElement!.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true }))
    await flushPromises()
  }

  it('excludes unavailable clips from the catalogue count and cards', async () => {
    const hiddenVideo = clips[0]!.videoId
    const available = clips.filter(clip => clip.videoId !== hiddenVideo)

    saveUnavailable([hiddenVideo])
    const page = await mountSuspended(ClipsIndex)
    await flushPromises()
    onTestFinished(() => clearUnavailable())

    expect(page.text()).toContain(`Mostrando ${Math.min(30, available.length)} de ${available.length} clips`)
    expect(page.findAll('[data-testid="clip-card"]').every(card => !card.text().includes(clips[0]!.text))).toBe(true)
  })

  it('renders the initial batch and reports the filtered total', async () => {
    const page = await mountSuspended(ClipsIndex)
    onTestFinished(() => page.unmount())
    await flushPromises()
    const cards = page.findAll('[data-testid="clip-card"]')

    expect(cards).toHaveLength(30)
    expect(page.text()).toContain(`Mostrando 30 de ${clips.length} clips`)
    expect(cards[0]!.text()).toContain(clips[0]!.text)
    expect(page.text()).not.toContain(clips[30]!.text)
  })

  it('filters by level', async () => {
    const level = clips[0]!.level
    const page = await mountSuspended(ClipsIndex)
    onTestFinished(() => page.unmount())
    await flushPromises()

    await page.findAll('[role="radio"]').find(radio => radio.attributes('value') === level)!.trigger('click')
    await flushPromises()

    const matching = clips.filter(clip => clip.level === level)
    const cards = page.findAll('[data-testid="clip-card"]')

    expect(cards).toHaveLength(Math.min(30, matching.length))
    expect(page.text()).toContain(`Mostrando ${Math.min(30, matching.length)} de ${matching.length} clips`)
    expect(cards.every((card, i) => card.text().includes(matching[i]!.text))).toBe(true)

    // The count is announced by the live region; it is not a place the focus goes to.
    const status = page.find('[role="status"]')
    expect(status.attributes('aria-live')).toBe('polite')
    expect(status.attributes('tabindex')).toBeUndefined()
  })

  it('moves through both filters with the arrow keys without leaving the group', async () => {
    const page = await mountSuspended(ClipsIndex, { attachTo: document.body })
    onTestFinished(() => page.unmount())
    await flushPromises()
    const focus = vi.spyOn(HTMLElement.prototype, 'focus')
    onTestFinished(() => focus.mockRestore())
    const status = page.find('[role="status"]')

    for (const legend of ['Nivel', 'Canal']) {
      const group = radioGroup(page, legend)
      const values = group.findAll('[role="radio"]').map(radio => radio.attributes('value'))

      ;(group.find('[role="radio"][aria-checked="true"]').element as HTMLElement).focus()

      for (let i = 1; i <= 3; i++) {
        await press('ArrowRight')

        const active = document.activeElement!
        expect(group.element.contains(active), `${legend}: el foco sale del grupo`).toBe(true)
        expect(active.getAttribute('value')).toBe(values[i])
        expect(active.getAttribute('aria-checked')).toBe('true')

        const level = checkedValue(page, 'Nivel')
        const channel = checkedValue(page, 'Canal')
        const matching = clips.filter(clip => (level === 'all' || clip.level === level)
          && (channel === 'all' || clip.channel === channel))

        expect(status.text()).toBe(`Mostrando ${Math.min(30, matching.length)} de ${matching.length} clips`)
        expect(page.findAll('[data-testid="clip-card"]')).toHaveLength(Math.min(30, matching.length))
      }
    }

    expect(focus.mock.instances).not.toContain(status.element)
    expect(document.activeElement).not.toBe(status.element)
  })

  it('loads another batch without duplicating cards and resets after filtering', async () => {
    const page = await mountSuspended(ClipsIndex)
    onTestFinished(() => page.unmount())
    await flushPromises()

    await loadMore(page).trigger('click')
    await flushPromises()

    expect(page.findAll('[data-testid="clip-card"]')).toHaveLength(60)
    expect(page.text()).toContain(`Mostrando 60 de ${clips.length} clips`)

    // The level and, within it, the channel with the most clips, so both have a second batch.
    const level = mostCommon(clips.map(clip => clip.level))
    await radio(page, 'Nivel', level).trigger('click')
    await flushPromises()

    const matching = clips.filter(clip => clip.level === level)
    expect(matching.length).toBeGreaterThan(30)
    expect(page.findAll('[data-testid="clip-card"]')).toHaveLength(30)
    expect(page.text()).toContain(`Mostrando 30 de ${matching.length} clips`)

    await loadMore(page).trigger('click')
    await flushPromises()
    expect(page.findAll('[data-testid="clip-card"]')).toHaveLength(Math.min(60, matching.length))

    const channel = mostCommon(matching.map(clip => clip.channel))
    await radio(page, 'Canal', channel).trigger('click')
    await flushPromises()

    const matchingChannel = matching.filter(clip => clip.channel === channel)
    const cards = page.findAll('[data-testid="clip-card"]')
    expect(cards).toHaveLength(Math.min(30, matchingChannel.length))
    expect(page.text()).toContain(`Mostrando ${Math.min(30, matchingChannel.length)} de ${matchingChannel.length} clips`)
    expect(cards.every((card, i) => card.text().includes(matchingChannel[i]!.text))).toBe(true)
  })

  it('shows the cards of the new filter when two choices have the same count', async () => {
    // Two channels with the same number of clips, which is the case where the status reads the
    // same before and after. The content has no such pair beyond 30 clips, so the reset to the
    // first batch after "Mostrar más" is checked with different counts in the test above; here
    // the list still has to start over with the cards of the second channel.
    const counts = Object.entries(Object.groupBy(clips, clip => clip.channel))
      .map(([channel, list]) => [channel, list!.length] as const)
      .sort(([, a], [, b]) => b - a)
    const pair = counts.find(([, count], i) => counts[i + 1]?.[1] === count)
    expect(pair, 'no hay dos canales con el mismo número de clips').toBeDefined()
    const [first, count] = pair!
    const second = counts[counts.indexOf(pair!) + 1]![0]

    const page = await mountSuspended(ClipsIndex)
    onTestFinished(() => page.unmount())
    await flushPromises()

    await loadMore(page).trigger('click')
    await radio(page, 'Canal', first).trigger('click')
    await flushPromises()
    const before = page.find('[role="status"]').text()

    await radio(page, 'Canal', second).trigger('click')
    await flushPromises()

    const matching = clips.filter(clip => clip.channel === second)
    const cards = page.findAll('[data-testid="clip-card"]')

    expect(page.find('[role="status"]').text()).toBe(before)
    expect(before).toBe(`Mostrando ${Math.min(30, count)} de ${count} clips`)
    expect(cards).toHaveLength(Math.min(30, count))
    expect(cards.every((card, i) => card.text().includes(matching[i]!.text))).toBe(true)
  })

  it('carries both filters to the practice link', async () => {
    const { level, channel } = clips[0]!
    const page = await mountSuspended(ClipsIndex)
    onTestFinished(() => page.unmount())
    await flushPromises()

    await radio(page, 'Nivel', level).trigger('click')
    await radio(page, 'Canal', channel).trigger('click')
    await flushPromises()

    const link = page.findAll('a').find(anchor => anchor.text() === 'Practicar')!
    const query = new URL(link.attributes('href')!, 'http://localhost').searchParams

    expect(query.get('nivel')).toBe(level)
    expect(query.get('canal')).toBe(channel)
  })

  // The prerender never mounts: what the first render shows is the HTML /clips ships.
  it('reports loading from the first render when it is going to load', async () => {
    const states: boolean[] = []
    const page = await mountSuspended(defineComponent({
      setup() {
        states.push(useClips().loading.value, useClips({ load: false }).loading.value)
        return () => null
      }
    }))
    onTestFinished(() => page.unmount())

    expect(states).toEqual([true, false])
  })

  it('shows only the loading status while the clips download', async () => {
    forgetClips()

    const [first] = Object.keys(lazyClipFiles)
    const real = lazyClipFiles[first!]!
    let finish!: () => void
    vi.spyOn(lazyClipFiles, first!).mockImplementation(() => new Promise(resolve => finish = () => resolve(real())))
    onTestFinished(() => {
      vi.restoreAllMocks()
      forgetClips()
    })

    const page = await mountSuspended(ClipsIndex)
    onTestFinished(() => page.unmount())
    await flushPromises()

    expect(page.get('[role="status"]').text()).toBe('Cargando clips…')
    expect(page.text()).not.toContain('No hay clips con ese filtro todavía')
    expect(page.text()).not.toContain('Mostrando 0 de 0 clips')
    expect(page.find('[role="radio"]').exists()).toBe(false)

    finish()
    await vi.waitFor(() => expect(page.findAll('[data-testid="clip-card"]')).toHaveLength(30))

    expect(page.text()).not.toContain('Cargando clips…')
    expect(page.text()).toContain(`Mostrando 30 de ${clips.length} clips`)
  })

  it('shows the empty message once loaded when the filters match no clip', async () => {
    const channels = [...new Set(clips.map(clip => clip.channel))]
    const emptyFilter = levels.filter(level => clips.some(clip => clip.level === level))
      .flatMap(level => channels.map(channel => [level, channel]))
      .find(([level, channel]) => !clips.some(clip => clip.level === level && clip.channel === channel))

    expect(emptyFilter, 'the fixture needs an empty level/channel combination').toBeDefined()

    const page = await mountSuspended(ClipsIndex)
    onTestFinished(() => page.unmount())
    await vi.waitFor(() => expect(page.find('[data-testid="clip-card"]').exists()).toBe(true))

    for (const value of emptyFilter!) {
      await page.findAll('[role="radio"]').find(radio => radio.attributes('value') === value)!.trigger('click')
      await flushPromises()
    }

    expect(page.findAll('[data-testid="clip-card"]')).toHaveLength(0)
    expect(page.text()).toContain('Mostrando 0 de 0 clips')
    expect(page.text()).toContain('No hay clips con ese filtro todavía.')
  })
})

describe('/clips/practica', () => {
  beforeEach(() => {
    playerMounts = 0
    playerUnmounts = 0
    localStorage.removeItem(storageKey)
    localStorage.removeItem(unavailableKey)
    // Pinned at the top of its range, `Math.random` makes every swap of the shuffle a swap with
    // itself: the round then comes out in file order, which is what these tests walk.
    vi.spyOn(Math, 'random').mockReturnValue(0.999_999)
    onTestFinished(() => vi.restoreAllMocks())
  })

  it('asks a gap per clip and records the attempt under its clip id', async () => {
    const round = clips.slice(0, roundSize)
    const page = await mountSuspended(ClipsPractice, { global: { stubs } })
    onTestFinished(() => page.unmount())
    await flushPromises()

    for (const [i, clip] of round.entries()) {
      const exercise = clip.exercises[0]!

      expect(page.text()).toContain(`Clip ${i + 1} de ${round.length}`)
      expect(page.text()).toContain(exercise.prompt)
      expect(page.find('[data-testid="player"]').exists(), 'the clip has to be playable').toBe(true)

      await page.find('input').setValue(exercise.solution)
      await page.find('form').trigger('submit')
      await flushPromises()

      expect(page.text()).toContain('¡Correcto!')

      await page.find('form').trigger('submit')
      await flushPromises()
    }

    const progress = load()

    for (const clip of round) {
      const id = clipItemId(clip, clip.exercises[0]!)

      expect(progress[id], `${id} must be recorded`).toBeDefined()
      expect(progress[id]!.hits).toBe(1)
    }
  })

  it('shows the whole line of the clip after a miss, in English', async () => {
    const clip = clips[0]!
    const page = await mountSuspended(ClipsPractice, { global: { stubs } })
    onTestFinished(() => page.unmount())
    await vi.waitFor(() => expect(page.text()).toContain(clip.exercises[0]!.prompt))

    await page.find('input').setValue('nope')
    await page.find('form').trigger('submit')
    await flushPromises()

    expect(page.text()).toContain('No es esa')
    expect(page.find('[aria-live="polite"] [lang="en"]').text()).toBe(clip.text)
    expect(page.text()).toContain(`La respuesta correcta es: ${clip.exercises[0]!.solution}`)
  })

  it('accepts the contraction heard in the clip and records a hit', async () => {
    const clip = clips.find(candidate => candidate.id === '2jLhZjfu5-o:1273520')!
    const exercise = clip.exercises.find(candidate => candidate.id === 'verb-0')!
    const id = clipItemId(clip, exercise)

    // Every other gap was just answered, so this one, still new, is the first of the round.
    save(Object.fromEntries(clips.flatMap(other => other.exercises.map(gap => clipItemId(other, gap)))
      .filter(other => other !== id)
      .map(other => [other, review(undefined, other, true, day())])))

    const page = await mountSuspended(ClipsPractice, { global: { stubs } })
    onTestFinished(() => page.unmount())
    await vi.waitFor(() => expect(page.text()).toContain(exercise.prompt))

    await page.find('input').setValue('\'m')
    await page.find('form').trigger('submit')
    await flushPromises()

    expect(page.text()).toContain('¡Correcto!')
    expect(load()[id]!.hits).toBe(1)
  })

  it('passes the active catalog filters to practice', async () => {
    const clip = clips[0]!
    const page = await mountSuspended(ClipsIndex)
    onTestFinished(() => page.unmount())
    await flushPromises()

    await page.findAll('[role="radio"]').find(radio => radio.attributes('value') === clip.level)!.trigger('click')
    await page.findAll('[role="radio"]').find(radio => radio.attributes('value') === clip.channel)!.trigger('click')
    await flushPromises()

    const practiceUrl = new URL(page.find('a[href*="/clips/practica?nivel="]').attributes('href')!, 'https://example.test')

    expect(practiceUrl.searchParams.get('nivel')).toBe(clip.level)
    expect(practiceUrl.searchParams.get('canal')).toBe(clip.channel)
  })

  it('only asks clips matching the practice filters', async () => {
    const clip = clips[0]!
    const matching = clips.filter(candidate => candidate.level === clip.level && candidate.channel === clip.channel)
    const page = await mountSuspended(ClipsPractice, {
      route: `/clips/practica?nivel=${clip.level}&canal=${encodeURIComponent(clip.channel)}`,
      global: { stubs }
    })
    onTestFinished(() => page.unmount())
    await flushPromises()

    expect(page.text()).toContain(`Filtro activo: Nivel ${clip.level} · ${clip.channel}`)

    for (let i = 0; i < Math.min(roundSize, matching.length); i++) {
      const shown = matching.find(candidate => candidate.exercises.some(exercise => page.text().includes(exercise.prompt)))!

      expect(shown, 'the question must belong to the filtered catalog').toBeDefined()
      expect(page.text()).toContain(`Clip ${i + 1} de ${Math.min(roundSize, matching.length)}`)

      const exercise = shown.exercises.find(candidate => page.text().includes(candidate.prompt))!

      await page.find('input').setValue(exercise.solution)
      await page.find('form').trigger('submit')
      await flushPromises()
      await page.find('form').trigger('submit')
      await flushPromises()
    }
  })

  it('keeps all clips for missing or invalid filters', async () => {
    const page = await mountSuspended(ClipsPractice, {
      route: '/clips/practica?nivel=C9&canal=not-a-channel',
      global: { stubs }
    })
    onTestFinished(() => page.unmount())
    await flushPromises()

    expect(page.text()).toContain(`Clip 1 de ${roundSize}`)
    expect(page.text()).not.toContain('Filtro activo:')
  })

  it('explains when a valid filter has no playable clips and offers to clear it', async () => {
    const channel = [...new Set(clips.map(clip => clip.channel))].find(channel =>
      !clips.some(clip => clip.level === levels[0] && clip.channel === channel))!

    expect(channel, 'the fixture needs an empty level/channel combination').toBeDefined()

    const page = await mountSuspended(ClipsPractice, {
      route: `/clips/practica?nivel=${levels[0]}&canal=${encodeURIComponent(channel)}`,
      global: { stubs }
    })
    onTestFinished(() => page.unmount())
    await flushPromises()

    expect(page.text()).toContain(`No hay clips practicables con el filtro «Nivel ${levels[0]} · ${channel}»`)
    expect(page.findAll('a[href="/clips/practica"]').some(link => link.text().includes('Quitar filtros'))).toBe(true)
  })

  it('reuses the player while moving to the next question', async () => {
    const page = await mountSuspended(ClipsPractice, { global: { stubs } })
    onTestFinished(() => page.unmount())
    await flushPromises()

    expect(playerMounts).toBe(1)

    const first = clips[0]!.exercises[0]!
    await page.find('input').setValue(first.solution)
    await page.find('form').trigger('submit')
    await flushPromises()
    await page.find('form').trigger('submit')
    await flushPromises()

    expect(page.text()).toContain('Clip 2 de')
    expect(playerMounts).toBe(1)
    expect(playerUnmounts).toBe(0)
  })

  it('never asks the same clip twice in a round', async () => {
    const page = await mountSuspended(ClipsPractice, { global: { stubs } })
    onTestFinished(() => page.unmount())
    await flushPromises()

    const asked: string[] = []

    while (!page.text().includes('Resultado:') && asked.length <= roundSize) {
      const shown = clips.find(clip => page.text().includes(clip.exercises[0]!.prompt))!

      asked.push(shown.id)

      await page.find('input').setValue('nope')
      await page.find('form').trigger('submit')
      await flushPromises()
      await page.find('form').trigger('submit')
      await flushPromises()
    }

    expect(duplicates(asked)).toEqual([])
  })

  it('drops a dead video from the round and remembers it', async () => {
    const dead = clips[0]!
    const page = await mountSuspended(ClipsPractice, { global: { stubs } })
    onTestFinished(() => page.unmount())
    await flushPromises()

    page.findComponent({ name: 'ClipPlayer' }).vm.$emit('unavailable', dead.videoId)
    await flushPromises()

    expect(loadUnavailable()).toContain(dead.videoId)

    // Not just the current clip: everything left from the same video goes with it.
    const survivors = clips.filter(clip => clip.videoId !== dead.videoId)

    if (survivors.length === 0) {
      expect(page.text()).toContain('No hay clips que practicar')
    } else {
      expect(page.text()).not.toContain(dead.exercises[0]!.prompt)
    }
  })
})

describe('a failed download of the clip content', () => {
  /** The first call of one chunk fails like a dropped connection; the next ones go through. */
  function failOnce() {
    forgetClips()

    const [first] = Object.keys(lazyClipFiles)
    const real = lazyClipFiles[first!]!
    const importer = vi.fn(real).mockRejectedValueOnce(new Error('Failed to fetch dynamically imported module'))

    vi.spyOn(lazyClipFiles, first!).mockImplementation(importer)
    onTestFinished(() => {
      vi.restoreAllMocks()
      forgetClips()
    })

    return importer
  }

  const retry = (page: Awaited<ReturnType<typeof mountSuspended>>) =>
    page.findAll('button').find(button => button.text().trim() === 'Reintentar')!

  it('downloads again on the next call, and shares what is already in flight', async () => {
    const importer = failOnce()

    await expect(loadClips()).rejects.toThrow('Failed to fetch')
    expect(importer).toHaveBeenCalledTimes(1)

    const [one, two] = [loadClips(), loadClips()]

    expect(one).toBe(two)
    expect(await one).toHaveLength(clips.length)
    expect(importer).toHaveBeenCalledTimes(2)

    await loadClips()
    expect(importer).toHaveBeenCalledTimes(2)
  })

  it('ends the loading state with an error and recovers on retry', async () => {
    failOnce()

    let session!: ReturnType<typeof useClips>
    const page = await mountSuspended(defineComponent({
      setup() {
        session = useClips({ load: false })
        return () => null
      }
    }))
    onTestFinished(() => page.unmount())

    await expect(session.load()).resolves.toBeUndefined()
    expect(session.loading.value).toBe(false)
    expect(session.error.value).toBe(true)
    expect(session.clips.value).toHaveLength(0)

    await session.load()
    expect(session.error.value).toBe(false)
    expect(session.clips.value).toHaveLength(clips.length)
  })

  it('shows the error on /clips instead of an empty catalogue, and the retry brings the cards', async () => {
    failOnce()

    const page = await mountSuspended(ClipsIndex)
    onTestFinished(() => page.unmount())
    await flushPromises()

    expect(page.text()).toContain('No se han podido cargar los clips')
    expect(page.text()).not.toContain('Cargando clips…')
    expect(page.text()).not.toContain('No hay clips')
    expect(page.find('[data-testid="clip-card"]').exists()).toBe(false)

    await retry(page).trigger('click')
    await vi.waitFor(() => expect(page.findAll('[data-testid="clip-card"]').length).toBeGreaterThan(0))

    expect(page.text()).not.toContain('No se han podido cargar los clips')
  })

  it('builds the round on /clips/practica after the retry, keeping the filter and the progress', async () => {
    const level = clips[0]!.level
    const id = clipItemId(clips[0]!, clips[0]!.exercises[0]!)

    localStorage.removeItem(unavailableKey)
    save({ [id]: review(undefined, id, false, day()) })
    failOnce()

    const page = await mountSuspended(ClipsPractice, { route: `/clips/practica?nivel=${level}`, global: { stubs } })
    onTestFinished(() => page.unmount())
    await flushPromises()

    expect(page.text()).toContain('No se han podido cargar los clips')
    expect(page.text()).not.toContain('No hay clips que practicar')
    expect(page.text()).toContain(`Filtro activo: Nivel ${level}`)
    expect(loadUnavailable()).toEqual([])

    await retry(page).trigger('click')
    await vi.waitFor(() => expect(page.text()).toContain('Clip 1 de'))

    expect(page.text()).toContain(`Filtro activo: Nivel ${level}`)
    expect(load()[id]).toBeDefined()
  })
})
