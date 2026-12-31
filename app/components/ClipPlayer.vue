<script setup lang="ts">
import { useYouTubeApi, type YTPlayer } from '~/composables/useYouTubePlayer'

const props = withDefaults(defineProps<{
  videoId: string
  startMs: number
  endMs: number
  loop?: boolean
}>(), { loop: true })

const emit = defineEmits<{ unavailable: [videoId: string] }>()

// The only YouTube error codes that mean the video itself is gone: removed, private or
// with embedding disabled. Everything else (a network blip, a player hiccup) is worth
// another try and must not cost the video its place in the rotation.
const goneCodes = new Set([100, 101, 150])

const host = useTemplateRef<HTMLDivElement>('host')
const toggleButton = useTemplateRef<{ $el: HTMLElement }>('toggleButton')
const started = ref(false)
// Follows the player's own state events, so the control never claims what the video isn't doing.
const playing = ref(false)
const failed = ref(false)
const loadError = ref(false)
const loading = ref(false)

interface PlayerSession {
  player: YTPlayer | null
  videoId: string
  ready: boolean
}

// The same session guards the pending API load and the iframe's callbacks.
let active: PlayerSession | null = null
let rafId = 0

const startS = computed(() => props.startMs / 1000)
const endS = computed(() => props.endMs / 1000)

/**
 * Keep the clip inside its window by polling.
 *
 * The player's own `end` parameter is not reliable for tight loops — it
 * overshoots by a variable margin and, once it stops, will not resume without
 * a reload. Polling getCurrentTime() is the only way to get a clean cut, so
 * `end` is passed too but only as a backstop.
 */
function watchWindow(p: YTPlayer) {
  cancelAnimationFrame(rafId)
  const tick = () => {
    const t = p.getCurrentTime()
    if (t >= endS.value) {
      if (props.loop) {
        p.seekTo(startS.value, true)
      } else {
        p.pauseVideo()
        rafId = 0
        return
      }
    }
    // A seek before the clip (user scrubbing) snaps back to its start.
    if (t < startS.value - 0.5) p.seekTo(startS.value, true)
    rafId = requestAnimationFrame(tick)
  }
  rafId = requestAnimationFrame(tick)
}

function loadClip(session: PlayerSession) {
  const p = session.player
  if (!session.ready || !p) return

  cancelAnimationFrame(rafId)
  session.videoId = props.videoId
  p.loadVideoById({ videoId: session.videoId, startSeconds: startS.value, endSeconds: endS.value })
  p.playVideo()
}

function retirePlayer() {
  const session = active
  active = null
  cancelAnimationFrame(rafId)
  session?.player?.destroy()
}

async function mount() {
  const container = host.value
  if (!container || active) return

  const session: PlayerSession = { player: null, videoId: props.videoId, ready: false }
  active = session
  loadError.value = false
  loading.value = true
  try {
    const YT = await useYouTubeApi()
    if (active !== session) return

    // YouTube replaces this node with the iframe and removes the iframe on destroy.
    const node = document.createElement('div')
    container.appendChild(node)
    session.videoId = props.videoId
    session.player = new YT.Player(node, {
      videoId: session.videoId,
      host: 'https://www.youtube-nocookie.com',
      playerVars: {
        start: Math.floor(startS.value),
        end: Math.ceil(endS.value),
        controls: 0,
        rel: 0,
        modestbranding: 1,
        cc_load_policy: 0,
        disablekb: 1,
        playsinline: 1,
        iv_load_policy: 3
      },
      events: {
        onReady: ({ target }) => {
          if (active !== session) return
          session.player = target
          session.ready = true
          loading.value = false
          if (!failed.value && !loadError.value) loadClip(session)
        },
        onStateChange: ({ target, data }) => {
          if (active !== session || !session.ready) return
          if (data === YT.PlayerState.PLAYING) {
            playing.value = true
            watchWindow(target)
          } else if (data !== YT.PlayerState.BUFFERING) {
            playing.value = false
            // A paused clip stays put: the loop must not seek it back into motion. ENDED keeps
            // polling, because that is how the `end` backstop gets looped back to the start.
            if (data === YT.PlayerState.PAUSED) cancelAnimationFrame(rafId)
          }
        },
        onError: ({ data }) => {
          if (active !== session) return
          loading.value = false

          // Only a dead clip leaves the rotation; a transient one just offers a retry.
          if (goneCodes.has(data)) {
            failed.value = true
            emit('unavailable', session.videoId)
          } else {
            loadError.value = true
          }
        }
      }
    })
  } catch {
    if (active !== session) return
    retirePlayer()
    container.replaceChildren()
    // A failure initializing the API or player is retryable.
    loadError.value = true
    loading.value = false
  }
}

/** A ready player can retry in place. A startup failure needs a fresh player. */
function retry() {
  if (!active?.ready) {
    retirePlayer()
    return mount()
  }

  loadError.value = false
  loadClip(active)
}

/** Mobile blocks autoplay without a gesture, so the first tap starts the load and playback. */
async function play() {
  started.value = true
  // The overlay button this tap came from goes away; focus moves to the control that stays.
  nextTick(() => toggleButton.value?.$el.focus())
  await mount()
}

/** YouTube's own controls and keyboard are off, so this is the only way to stop a looping clip. */
function toggle() {
  // The iframe can receive playback commands after onReady.
  const p = active?.ready ? active.player : null
  if (!p) return
  if (playing.value) p.pauseVideo()
  else p.playVideo()
}

function replay() {
  const p = active?.ready ? active.player : null
  if (!p) return
  p.seekTo(startS.value, true)
  p.playVideo()
}

defineExpose({ replay })

// Reuse a ready iframe across cards to keep playback on the first play gesture.
watch(() => [props.videoId, props.startMs, props.endMs], () => {
  const session = active
  if (!session?.player) return
  if (!session.ready && session.videoId === props.videoId) return

  failed.value = false
  loadError.value = false
  if (!session.ready) {
    retirePlayer()
    return mount()
  }

  loadClip(session)
})

onBeforeUnmount(retirePlayer)
</script>

<template>
  <div>
    <div class="relative aspect-video w-full overflow-hidden rounded-xl bg-black">
      <div
        ref="host"
        class="size-full [&>iframe]:size-full"
      />

      <div
        v-if="!started || failed || loadError || loading"
        class="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/80 text-center"
      >
        <template v-if="failed">
          <UIcon
            name="i-lucide-video-off"
            class="size-8 text-neutral-400"
          />
          <p class="px-6 text-sm text-neutral-400">
            Este vídeo ya no está disponible. Se excluirá del repaso, pero puedes recuperarlo desde Progreso.
          </p>
        </template>
        <template v-else-if="loadError">
          <UIcon
            name="i-lucide-wifi-off"
            class="size-8 text-neutral-400"
          />
          <p
            role="status"
            class="px-6 text-sm text-neutral-400"
          >
            No se pudo cargar el vídeo. Comprueba tu conexión.
          </p>
          <UButton
            icon="i-lucide-rotate-ccw"
            size="sm"
            color="neutral"
            variant="solid"
            @click="retry"
          >
            Reintentar
          </UButton>
        </template>
        <template v-else-if="loading">
          <UIcon
            name="i-lucide-loader-circle"
            class="size-8 animate-spin text-neutral-500"
          />
        </template>
        <template v-else>
          <p
            id="youtube-connection-notice"
            class="px-6 text-sm text-neutral-400"
          >
            Al reproducir, este vídeo se conectará con YouTube.
            <ULink
              to="/cookies"
              class="underline"
            >Consulta la política de cookies</ULink>.
          </p>
          <UButton
            icon="i-lucide-play"
            size="xl"
            color="neutral"
            variant="solid"
            aria-describedby="youtube-connection-notice"
            @click="play"
          >
            Reproducir
          </UButton>
        </template>
      </div>
    </div>

    <UButton
      v-if="started && !failed"
      ref="toggleButton"
      :icon="playing ? 'i-lucide-pause' : 'i-lucide-play'"
      :label="playing ? 'Pausar' : 'Reanudar'"
      size="sm"
      color="neutral"
      variant="outline"
      class="mt-2"
      @click="toggle"
    />
  </div>
</template>
