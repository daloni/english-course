import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import type { YTPlayer, YTPlayerOptions } from '../app/composables/useYouTubePlayer'

// Guards the two ways playing a clip can go wrong. A video that no longer exists is gone for
// good and leaves the rotation; a network that dropped is not the video's fault and has to be
// retryable, both in the API loader and in what the player tells the user.

const scriptSelector = 'script[src*="youtube.com/iframe_api"]'

const apiScripts = () => document.querySelectorAll<HTMLScriptElement>(scriptSelector)

const instances: FakePlayer[] = []

/** Stands in for the real iframe player, which needs a browser and a network. */
class FakePlayer implements YTPlayer {
  readonly iframe = document.createElement('iframe')
  readonly mountNode: HTMLElement
  readonly container: HTMLElement | null
  readonly loads: Parameters<YTPlayer['loadVideoById']>[0][] = []
  readonly seeks: number[] = []
  ready = false
  destroyed = false
  playCalls = 0
  pauseCalls = 0
  currentTime = 0

  constructor(el: HTMLElement | string, readonly options: YTPlayerOptions) {
    const node = typeof el === 'string' ? document.getElementById(el) : el
    if (!node?.isConnected) throw new Error('YouTube needs an attached mount node')
    this.mountNode = node
    this.container = node.parentElement
    node.replaceWith(this.iframe)
    instances.push(this)
  }

  reportReady() {
    this.ready = true
    this.options.events.onReady({ target: this })
  }

  reportError(data: number) {
    this.options.events.onError({ target: this, data })
  }

  reportState(data: number) {
    this.options.events.onStateChange({ target: this, data })
  }

  private requireReady() {
    if (!this.ready || this.destroyed) throw new Error('Playback command sent to an unready or destroyed player')
  }

  playVideo() {
    this.requireReady()
    this.playCalls += 1
  }

  pauseVideo() {
    this.requireReady()
    this.pauseCalls += 1
  }

  seekTo(seconds: number) {
    this.requireReady()
    this.seeks.push(seconds)
  }

  getCurrentTime() {
    this.requireReady()
    return this.currentTime
  }

  getPlayerState() { return 0 }

  loadVideoById(options: Parameters<YTPlayer['loadVideoById']>[0]) {
    this.requireReady()
    this.loads.push(options)
  }

  destroy() {
    this.destroyed = true
    this.iframe.remove()
  }

  mute() {}
  unMute() {}
}

// One namespace object for the whole file: the loader caches whatever it resolved with, so a
// later test has to keep talking to the same fake.
const fakeApi = {
  Player: FakePlayer,
  PlayerState: { ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 }
}

function installApi() {
  window.YT = fakeApi
}

/** Fails the pending load the way a dropped network does. */
function failScript() {
  const script = apiScripts()[0]

  expect(script, 'the loader has to have injected a script to fail').toBeDefined()
  script!.dispatchEvent(new Event('error'))
}

const props = { videoId: 'dQw4w9WgXcQ', startMs: 1000, endMs: 4000 }
const nextProps = { videoId: 'abcdefghijk', startMs: 2500, endMs: 6500 }
const firstWindow = { videoId: props.videoId, startSeconds: 1, endSeconds: 4 }
const nextWindow = { videoId: nextProps.videoId, startSeconds: 2.5, endSeconds: 6.5 }

async function mountClip() {
  vi.resetModules()

  const { default: ClipPlayer } = await import('../app/components/ClipPlayer.vue')
  const player = await mountSuspended(ClipPlayer, { props, attachTo: document.body })
  onTestFinished(() => {
    if (player.exists()) player.unmount()
  })

  return player
}

async function startClip() {
  installApi()
  const player = await mountClip()
  await player.find('button').trigger('click')
  await flushPromises()
  return player
}

beforeEach(() => {
  instances.length = 0
  delete window.YT
  delete window.onYouTubeIframeAPIReady
  for (const script of apiScripts()) script.remove()
})

afterEach(() => vi.restoreAllMocks())

describe('useYouTubeApi', () => {
  // The loader is a page-wide singleton on purpose, so each case takes a fresh copy of the
  // module instead of inheriting the state the previous one left behind.
  async function freshLoader() {
    vi.resetModules()

    return (await import('../app/composables/useYouTubePlayer')).useYouTubeApi
  }

  it('shares one script and one promise while a load is in flight', async () => {
    const useYouTubeApi = await freshLoader()
    const pending = useYouTubeApi()

    expect(useYouTubeApi()).toBe(pending)
    expect(apiScripts()).toHaveLength(1)

    failScript()
    await expect(pending).rejects.toThrow()
  })

  it('starts a new load after a failed one instead of replaying the rejection', async () => {
    const useYouTubeApi = await freshLoader()
    const first = useYouTubeApi()

    failScript()

    await expect(first).rejects.toThrow('No se pudo cargar el reproductor de YouTube')
    // The dead tag goes with the promise, or the next attempt would find it and wait forever.
    expect(apiScripts()).toHaveLength(0)

    const second = useYouTubeApi()

    expect(second).not.toBe(first)
    expect(apiScripts()).toHaveLength(1)

    installApi()
    window.onYouTubeIframeAPIReady!()

    await expect(second).resolves.toBe(fakeApi)
  })
})

describe('ClipPlayer', () => {
  it('does not load YouTube until the user asks to play', async () => {
    const player = await mountClip()

    expect(apiScripts()).toHaveLength(0)
    expect(player.find('iframe').exists()).toBe(false)
    expect(player.text()).toContain('se conectará con YouTube')
    expect(player.find('button').text()).toContain('Reproducir')
    expect(player.findAll('button'), 'no pause control before there is anything to pause').toHaveLength(1)

    await player.find('button').trigger('click')
    expect(apiScripts()).toHaveLength(1)

    installApi()
    window.onYouTubeIframeAPIReady!()
    await flushPromises()
    expect(instances).toHaveLength(1)

    const frame = instances[0]!
    expect(frame.playCalls).toBe(0)
    frame.reportReady()
    expect(frame.loads).toEqual([firstWindow])
    expect(frame.playCalls).toBe(1)
  })

  it('offers a retry when the API script fails, and plays after it', async () => {
    const player = await mountClip()

    await player.find('button').trigger('click')
    failScript()
    await flushPromises()

    expect(player.emitted('unavailable'), 'a network failure says nothing about the video').toBeUndefined()
    expect(player.text()).not.toContain('Se excluirá')
    expect(player.text()).toContain('Comprueba tu conexión')

    installApi()
    await player.find('button').trigger('click')
    await flushPromises()

    const frame = instances[0]!
    expect(frame.playCalls).toBe(0)
    frame.reportReady()
    await flushPromises()

    expect(player.text()).not.toContain('Comprueba tu conexión')
    expect(frame.playCalls).toBe(1)
  })

  it('creates one player for the latest exercise after the pending API load', async () => {
    const player = await mountClip()
    await player.find('button').trigger('click')
    await player.setProps(nextProps)

    expect(apiScripts()).toHaveLength(1)
    expect(instances).toHaveLength(0)

    installApi()
    window.onYouTubeIframeAPIReady!()
    await flushPromises()

    expect(instances).toHaveLength(1)
    const frame = instances[0]!
    expect(frame.options.videoId).toBe(nextProps.videoId)
    frame.reportReady()
    expect(frame.loads).toEqual([nextWindow])
    expect(frame.playCalls).toBe(1)
  })

  it('does not create an iframe if unmounted while the API is loading', async () => {
    const player = await mountClip()
    await player.find('button').trigger('click')
    player.unmount()

    installApi()
    window.onYouTubeIframeAPIReady!()
    await flushPromises()

    expect(instances).toHaveLength(0)
  })

  it('replaces an unready iframe and plays only the latest exercise', async () => {
    const player = await startClip()
    const first = instances[0]!
    const container = first.container!
    expect(container.isConnected).toBe(true)
    expect(container.firstElementChild).toBe(first.iframe)

    await player.setProps(nextProps)
    expect(instances).toHaveLength(2)
    const second = instances[1]!
    expect(first.destroyed).toBe(true)
    expect(first.iframe.isConnected).toBe(false)
    expect(second.mountNode).not.toBe(first.mountNode)
    expect(second.container).toBe(container)
    expect(container.isConnected).toBe(true)
    expect(container.firstElementChild).toBe(second.iframe)
    expect(second.options.videoId).toBe(nextProps.videoId)

    first.reportReady()
    first.reportState(fakeApi.PlayerState.PLAYING)
    expect(first.loads).toEqual([])
    expect(first.seeks).toEqual([])
    expect(first.playCalls).toBe(0)
    expect(second.loads).toEqual([])
    expect(second.playCalls).toBe(0)

    second.reportReady()
    expect(second.loads).toEqual([nextWindow])
    expect(second.playCalls).toBe(1)

    player.unmount()
    expect(second.destroyed).toBe(true)
    expect(second.iframe.isConnected).toBe(false)
  })

  it.each([100, 101, 150])('ignores retired error %i and excludes an active failure', async (code) => {
    const player = await startClip()
    const first = instances[0]!
    const destroy = first.destroy.bind(first)
    vi.spyOn(first, 'destroy').mockImplementationOnce(() => {
      first.reportError(code)
      destroy()
    })

    await player.setProps(nextProps)
    const second = instances[1]!
    second.reportReady()
    first.reportError(code)
    await flushPromises()

    expect(player.emitted('unavailable')).toBeUndefined()
    expect(player.text()).not.toContain('Este vídeo ya no está disponible')
    expect(second.loads).toEqual([nextWindow])
    expect(second.playCalls).toBe(1)

    second.reportError(code)
    await flushPromises()

    expect(player.emitted('unavailable')).toEqual([[nextProps.videoId]])
    expect(player.text()).toContain('Este vídeo ya no está disponible')
    expect(player.text()).not.toContain('Reintentar')
  })

  it('applies the latest time window to the same iframe during startup', async () => {
    const player = await startClip()
    const frame = instances[0]!
    await player.setProps({ startMs: 2500, endMs: 6500 })

    expect(instances).toHaveLength(1)
    expect(frame.destroyed).toBe(false)
    expect(frame.loads).toEqual([])

    frame.reportReady()
    expect(frame.loads).toEqual([{ ...nextWindow, videoId: props.videoId }])
    expect(frame.playCalls).toBe(1)
  })

  it('retries a transient startup failure with a fresh iframe and waits for readiness', async () => {
    const player = await startClip()
    const first = instances[0]!
    first.reportError(5)
    await flushPromises()

    expect(player.emitted('unavailable')).toBeUndefined()
    expect(player.text()).toContain('Comprueba tu conexión')
    // Error feedback can end the loading indicator before the iframe is ready.
    await player.findAll('button')[1]!.trigger('click')
    player.vm.$.exposed!.replay()
    expect(first.playCalls).toBe(0)
    expect(first.seeks).toEqual([])

    await player.find('button').trigger('click')
    await flushPromises()

    expect(instances).toHaveLength(2)
    expect(first.destroyed).toBe(true)
    const second = instances[1]!
    first.reportReady()
    expect(first.playCalls).toBe(0)
    expect(second.playCalls).toBe(0)

    second.reportReady()
    expect(second.loads).toEqual([firstWindow])
    expect(second.playCalls).toBe(1)
    expect(player.text()).not.toContain('Comprueba tu conexión')
  })

  it.each([2, 5])('retries error %i on a ready iframe without replacing it', async (code) => {
    const player = await startClip()
    const frame = instances[0]!
    frame.reportReady()
    frame.reportError(code)
    await flushPromises()

    expect(player.emitted('unavailable'), 'a transient error excludes nothing').toBeUndefined()
    expect(player.text()).toContain('Comprueba tu conexión')

    await player.find('button').trigger('click')
    await flushPromises()

    expect(instances).toHaveLength(1)
    expect(frame.destroyed).toBe(false)
    expect(frame.loads).toEqual([firstWindow, firstWindow])
    expect(frame.playCalls).toBe(2)
    expect(player.text()).not.toContain('Comprueba tu conexión')
  })

  it('reuses the player and loads every part of the next clip', async () => {
    const player = await startClip()
    const frame = instances[0]!
    frame.reportReady()

    await player.setProps(nextProps)

    expect(instances).toHaveLength(1)
    expect(frame.destroyed).toBe(false)
    expect(frame.loads).toEqual([firstWindow, nextWindow])
    expect(frame.playCalls).toBe(2)

    await player.setProps({ endMs: 7000 })
    expect(frame.loads.at(-1)).toEqual({ ...nextWindow, endSeconds: 7 })

    frame.reportError(100)
    expect(player.emitted('unavailable')).toEqual([[nextProps.videoId]])
  })

  it.each([100, 2])('clears the previous %i error on the next clip', async (code) => {
    const player = await startClip()
    const frame = instances[0]!
    frame.reportReady()
    frame.reportError(code)
    await flushPromises()
    await player.setProps(nextProps)

    expect(player.text()).not.toContain('Este vídeo ya no está disponible')
    expect(player.text()).not.toContain('Comprueba tu conexión')
  })

  it('cancels the previous window when the clip changes', async () => {
    const player = await startClip()
    const frame = instances[0]!
    frame.reportReady()
    frame.reportState(fakeApi.PlayerState.PLAYING)
    const cancelAnimationFrame = vi.spyOn(globalThis, 'cancelAnimationFrame')
    await player.setProps(nextProps)

    expect(cancelAnimationFrame).toHaveBeenCalled()
  })

  describe('playback control', () => {
    // With YouTube's own controls and keyboard disabled, this button is the only way to stop a
    // looping clip, so its label has to follow what the player reports, not what was clicked.
    const { PLAYING, PAUSED } = fakeApi.PlayerState

    const control = (player: Awaited<ReturnType<typeof startClip>>) => player.find('button')

    async function report(player: Awaited<ReturnType<typeof startClip>>, state: number) {
      instances[0]!.reportState(state)
      await flushPromises()

      return control(player)
    }

    it('hands focus to a native button that pauses and resumes the clip', async () => {
      const player = await startClip()
      const frame = instances[0]!
      const button = control(player)

      expect(button.element.tagName, 'a native button answers Enter and Space').toBe('BUTTON')
      expect(document.activeElement, 'focus stays on a control after the overlay goes').toBe(button.element)

      // The control waits for onReady before sending any playback commands.
      await button.trigger('click')
      expect(frame.playCalls).toBe(0)
      expect(frame.pauseCalls).toBe(0)

      frame.reportReady()
      expect(frame.playCalls).toBe(1)

      expect((await report(player, PLAYING)).text()).toBe('Pausar')
      await control(player).trigger('click')
      expect(frame.pauseCalls).toBe(1)
      expect(control(player).text(), 'the label waits for the player to confirm').toBe('Pausar')

      expect((await report(player, PAUSED)).text()).toBe('Reanudar')
      await control(player).trigger('click')
      expect(frame.playCalls).toBe(2)
      expect(frame.pauseCalls).toBe(1)

      expect((await report(player, PLAYING)).text()).toBe('Pausar')
    })

    it('stops looping while paused, so the clip stays stopped until resumed', async () => {
      const frames: FrameRequestCallback[] = []
      vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(frame => frames.push(frame))
      const cancelAnimationFrame = vi.spyOn(globalThis, 'cancelAnimationFrame')

      const player = await startClip()
      const frame = instances[0]!
      frame.reportReady()
      await report(player, PLAYING)

      // Past the end of the window, a playing clip loops back to its start.
      frame.currentTime = 5
      frames.at(-1)!(0)
      expect(frame.seeks.at(-1)).toBe(1)
      expect(frames).toHaveLength(2)

      await control(player).trigger('click')
      await report(player, PAUSED)

      expect(cancelAnimationFrame, 'the pending tick would seek the paused clip').toHaveBeenLastCalledWith(frames.length)
      expect(frames).toHaveLength(2)
      expect(frame.playCalls).toBe(1)

      await control(player).trigger('click')
      await report(player, PLAYING)

      expect(frame.playCalls).toBe(2)
      expect(frames).toHaveLength(3)
    })

    it('keeps the control through a clip change and labels the new clip by its state', async () => {
      const player = await startClip()
      const frame = instances[0]!
      frame.reportReady()
      await report(player, PLAYING)
      await control(player).trigger('click')
      const button = await report(player, PAUSED)

      expect(button.text()).toBe('Reanudar')

      await player.setProps(nextProps)

      // A new clip is a new exercise and plays on the session's first gesture, like before.
      expect(frame.loads.at(-1)).toEqual(nextWindow)
      expect(frame.playCalls).toBe(2)
      expect(control(player).element, 'the same button, so focus is not lost').toBe(button.element)
      expect(control(player).text()).toBe('Reanudar')

      expect((await report(player, PLAYING)).text()).toBe('Pausar')
    })
  })
})
