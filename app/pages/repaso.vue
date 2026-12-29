<script setup lang="ts">
// The review session: only what is due today, mixing sentences, verbs, reading and clips.
const { pending, record } = useProgress()
const { markUnavailable, load, loading, error } = useClips({ load: false })
const size = 10

// The queue is frozen when the session starts: correcting moves the boxes, and without the
// snapshot the session would shrink underfoot as you answer.
const session = ref<Item[]>([])
const index = ref(0)
const answer = ref('')
const checked = ref<{ correct: boolean, item: Item } | null>(null)
const results = ref<{ item: Item, answer: string, correct: boolean }[]>([])

const item = computed(() => session.value[index.value])
const hits = computed(() => results.value.filter(result => result.correct).length)
const mistakes = computed(() => results.value.filter(result => !result.correct))
const done = computed(() => session.value.length > 0 && index.value >= session.value.length)
useFocusOnChange(checked, done)

const shownAnswer = (item: Item) => item.kind === 'reading'
  ? item.solution.split(/\s+\/\s+/)[0]!.trim()
  : item.solution

/**
 * The English line the correction leads with: the completed sentence, or the line of the clip.
 * Verbs and reading have no sentence to complete, so they keep showing the answer on a hit.
 */
const shownSentence = ({ item, correct }: { item: Item, correct: boolean }): Segment[] => {
  if (item.kind === 'frases') return completed(item)
  if (item.clip) return [{ text: item.clip.text }]

  return correct ? [{ text: shownAnswer(item) }] : []
}

// A reading question is answered from its text, which /repaso would otherwise never show. The
// markdown is versioned content, and renderMarkdown() keeps executable links out of v-html.
const passage = computed(() => {
  const reading = item.value?.readingId ? readingById(item.value.readingId) : undefined

  return reading && { title: reading.title, html: renderMarkdown(reading.text) }
})

// A failed clip download need not block the rest: the learner can go on without the clips,
// which wait out of the rounds, untouched, until a later download works.
const deferred = ref(false)
const localPending = computed(() => pending.value.filter(item => item.kind !== 'clips'))
const queue = computed(() => deferred.value ? localPending.value : pending.value)
const deferredClips = computed(() => pending.value.length - queue.value.length)
const exercises = (count: number) => `${count} ${count === 1 ? 'ejercicio' : 'ejercicios'}`

/** Verbs and reading carry their question in the legend or the label: as large as a sentence. */
const prompt = 'text-2xl font-medium leading-snug text-highlighted sm:text-3xl'

// What this visit has already asked: a missed exercise stays due today, so without this the
// first ten would fill every round and the rest would never come up.
const asked = new Set<string>()

/**
 * Takes the round's snapshot: what has not been asked yet comes first, and once everything has
 * been covered, whatever is still pending starts a new lap. It never downloads anything, so it
 * runs only once the due clips are loaded or set aside: start() and nextRound() see to that.
 */
function restart() {
  let fresh = queue.value.filter(item => !asked.has(item.id))

  if (fresh.length === 0) {
    asked.clear()
    fresh = queue.value
  }

  // Reading options are shuffled with the snapshot, so they hold still while corrected; the
  // sentences shuffle their own in ExerciseChoice.
  session.value = fresh.slice(0, size).map(item => item.kind === 'reading' && item.options
    ? { ...item, options: shuffle(item.options) }
    : item)
  session.value.forEach(item => asked.add(item.id))
  index.value = 0
  answer.value = ''
  checked.value = null
  results.value = []
}

/**
 * Clips are lazy: a round with any due clip needs them downloaded before its snapshot, or the
 * clip would come from the light index with no prompt, solution or player. A failed download
 * takes no round and records nothing: the error offers to retry or to go on without the clips.
 */
async function start() {
  if (queue.value.some(item => item.kind === 'clips')) {
    await load()
  }

  if (!error.value) restart()
}

onMounted(start)

/**
 * A visit that opened with nothing due can see the queue fill later, at midnight or with
 * progress from another tab. Starting from scratch brings in any clip, through the same
 * download, error and "go on without them" states as a round started on mount.
 */
function startPending() {
  deferred.value = false
  return start()
}

/**
 * "Otra ronda": a clip can fall due during a round without any, from another tab or a reset
 * date, so the next round goes through the same download. Once the learner has chosen to go on
 * without the clips, the next written round starts straight away and downloads nothing.
 */
function nextRound() {
  if (deferred.value) return restart()

  return start()
}

/** Nothing is recorded for the clips: a dropped connection is not a wrong answer. */
function continueWithoutClips() {
  deferred.value = true
  restart()
}

/** After a round without clips: if the download works now, a new round starts with them. */
function retryClips() {
  deferred.value = false
  return start()
}

/** The same button corrects first and moves on to the next exercise afterwards. */
function submit(skip = false) {
  if (checked.value) {
    index.value += 1
    answer.value = ''
    checked.value = null
    return
  }

  if (!item.value || (!skip && !answer.value.trim())) {
    return
  }

  const correct = !skip && checkExercise(answer.value, item.value)

  record(item.value.id, correct)
  results.value.push({ item: item.value, answer: answer.value, correct })
  checked.value = { correct, item: item.value }

  // "No lo sé" answers nothing: a pick made before it is not marked as the learner's answer.
  if (skip) answer.value = ''
}

/** A dead embed takes what is left of its video out of the session instead of blocking it. */
function onUnavailable(videoId: string) {
  markUnavailable(videoId)

  session.value = [
    ...session.value.slice(0, index.value),
    ...session.value.slice(index.value).filter(item => item.clip?.videoId !== videoId)
  ]
  answer.value = ''
  checked.value = null
}

useSeo({
  title: 'Repaso de hoy',
  noindex: true,
  description: 'Sesión de repaso espaciado con los ejercicios de frases, verbos y reading que hoy te toca volver a ver.'
})
</script>

<template>
  <UPage>
    <UContainer>
      <UPageHeader
        title="Repaso de hoy"
        :description="`Tandas de hasta ${size} ejercicios. Hoy te tocan ${pending.length} en total.`"
      >
        <template #links>
          <UButton
            to="/progreso"
            label="Ver el progreso"
            icon="i-lucide-trending-up"
            color="neutral"
          />
        </template>
      </UPageHeader>
    </UContainer>

    <UPageSection>
      <div class="mx-auto w-full max-w-xl sm:max-w-2xl">
        <ClientOnly>
          <template #fallback>
            <p class="text-muted">
              Preparando el repaso…
            </p>
          </template>

          <p
            v-if="loading"
            role="status"
            aria-live="polite"
            class="text-muted"
          >
            Preparando el repaso…
          </p>

          <template v-else-if="error && !deferred">
            <ClipsLoadError @retry="start" />

            <div
              v-if="localPending.length > 0"
              class="mt-8 space-y-4"
            >
              <p class="text-muted">
                Mientras tanto puedes repasar {{ exercises(localPending.length) }} de frases, verbos
                y reading y dejar para después {{ exercises(pending.length - localPending.length) }}
                de clips: no cuentan como fallo y podrás reintentarlos al acabar la ronda.
              </p>

              <UButton
                type="button"
                label="Seguir sin los clips"
                icon="i-lucide-skip-forward"
                color="neutral"
                variant="outline"
                @click="continueWithoutClips"
              />
            </div>
          </template>

          <!-- The queue is live while no round is running: what falls due later can be started. -->
          <template v-else-if="session.length === 0 && pending.length > 0">
            <h2 class="text-xl font-semibold">
              Tienes {{ exercises(pending.length) }} para repasar
            </h2>

            <p class="mt-2 text-muted">
              Puedes empezar una tanda con lo que te toca ahora, sin recargar la página.
            </p>

            <UButton
              type="button"
              label="Empezar el repaso"
              icon="i-lucide-play"
              class="mt-6"
              @click="startPending"
            />
          </template>

          <template v-else-if="session.length === 0">
            <h2 class="text-xl font-semibold">
              Hoy no toca repasar nada
            </h2>

            <p class="mt-2 text-muted">
              Lo que has acertado vuelve solo cuando toque. Mientras tanto puedes practicar
              <ULink to="/frases">
                frases
              </ULink>,
              <ULink to="/verbos/practica">
                conjugación
              </ULink>
              o
              <ULink to="/reading">
                reading
              </ULink>.
            </p>
          </template>

          <template v-else-if="done">
            <h2
              data-focus-result
              tabindex="-1"
              class="text-xl font-semibold"
            >
              Repaso terminado: {{ hits }} de {{ results.length }}
            </h2>

            <p class="mt-2 text-muted">
              Lo acertado sube de caja y tardará más en volver; lo fallado sigue en la cola de hoy.
            </p>

            <p
              v-if="deferredClips > 0"
              class="mt-2 text-muted"
            >
              Has dejado para después {{ exercises(deferredClips) }} de clips que no se pudieron
              descargar: siguen pendientes y no cuentan como fallo.
            </p>

            <div
              v-if="mistakes.length > 0"
              class="mt-8"
            >
              <h3 class="mb-3 font-medium">
                Para repasar
              </h3>

              <ul class="space-y-4 text-sm">
                <li
                  v-for="mistake in mistakes"
                  :key="mistake.item.id"
                >
                  <p class="flex flex-wrap items-center gap-2">
                    <UBadge
                      :label="itemKindLabels[mistake.item.kind]"
                      variant="subtle"
                      color="neutral"
                    />
                    <ULink
                      v-if="mistake.item.tenseId"
                      :to="`/teoria/${mistake.item.tenseId}`"
                      :lang="mistake.item.kind === 'verbos' ? undefined : 'en'"
                      class="font-medium"
                    >
                      {{ mistake.item.prompt }}
                    </ULink>
                    <span
                      v-else
                      :lang="mistake.item.kind === 'verbos' ? undefined : 'en'"
                      class="font-medium"
                    >
                      {{ mistake.item.prompt }}
                    </span>
                  </p>
                  <p class="text-muted">
                    <template v-if="mistake.answer">
                      Escribiste “{{ mistake.answer }}”,
                    </template>
                    la respuesta correcta es
                    <strong
                      lang="en"
                      class="font-semibold"
                    >{{ shownAnswer(mistake.item) }}</strong>.
                  </p>
                  <p
                    v-if="explain(mistake.item)"
                    class="text-muted"
                  >
                    {{ explain(mistake.item) }}
                  </p>
                </li>
              </ul>
            </div>

            <div class="mt-8 flex flex-wrap gap-3">
              <UButton
                v-if="queue.length > 0"
                :label="`Otra ronda (quedan ${queue.length})`"
                icon="i-lucide-rotate-ccw"
                @click="nextRound"
              />

              <UButton
                v-if="deferredClips > 0"
                type="button"
                label="Reintentar los clips"
                icon="i-lucide-wifi"
                :color="queue.length > 0 ? 'neutral' : 'primary'"
                @click="retryClips"
              />

              <UButton
                to="/progreso"
                label="Ver el progreso"
                icon="i-lucide-trending-up"
                :color="pending.length > 0 ? 'neutral' : 'primary'"
              />
            </div>
          </template>

          <UCard v-else-if="item">
            <p class="text-sm text-muted">
              Ejercicio {{ index + 1 }} de {{ session.length }} ·
              {{ itemKindLabels[item.kind] }} ·
              {{ hits }} {{ hits === 1 ? 'acierto' : 'aciertos' }}
              <template v-if="deferredClips > 0">
                · {{ exercises(deferredClips) }} de clips para después
              </template>
            </p>

            <!-- The line above already says where the round is: the bar is not read out again. -->
            <UProgress
              :model-value="results.length"
              :max="session.length"
              size="sm"
              aria-hidden="true"
              class="mt-2"
            />

            <!-- A clip is heard before it is answered: the line is only in the video. -->
            <ClipPlayer
              v-if="item.clip"
              :video-id="item.clip.videoId"
              :start-ms="clipPlayStartMs(item.clip)"
              :end-ms="item.clip.endMs"
              class="mt-4"
              @unavailable="onUnavailable"
            />

            <!-- Outside the form: opening the text neither submits nor touches the answer. -->
            <UCollapsible
              v-if="passage"
              :key="item.id"
              class="mt-4"
            >
              <UButton
                icon="i-lucide-book-open"
                trailing-icon="i-lucide-chevron-down"
                color="neutral"
                variant="subtle"
              >
                Ver el texto: <span lang="en">{{ passage.title }}</span>
              </UButton>

              <template #content>
                <!-- eslint-disable vue/no-v-html -- raw HTML is rejected by test/reading.spec.ts and the links go through renderMarkdown() -->
                <div
                  lang="en"
                  class="mt-4 space-y-4 [&_em]:italic [&_strong]:font-semibold"
                  v-html="passage.html"
                />
                <!-- eslint-enable vue/no-v-html -->
              </template>
            </UCollapsible>

            <form
              class="mt-4"
              @submit.prevent="submit()"
            >
              <!-- Sentences and clips carry their own exercise type; the rest is asked plainly. -->
              <component
                :is="exerciseComponents[typeOf(item)]"
                v-if="item.kind === 'frases' || item.kind === 'clips'"
                :key="item.id"
                v-model="answer"
                :exercise="item"
                :disabled="!!checked"
              />

              <URadioGroup
                v-else-if="item.options"
                :key="item.id"
                v-model="answer"
                :items="item.options.map(option => ({ label: option, value: option }))"
                :legend="item.prompt"
                :disabled="!!checked"
                lang="en"
                variant="card"
                :ui="{ fieldset: 'gap-y-2', legend: `mb-4 ${prompt}` }"
                data-focus-input
                @keydown.enter="submitOnEnter"
              />

              <!-- The label is the prompt, and only the verbs ask it in Spanish ("Pasado
                   simple de…"): the answer typed in is English either way. -->
              <UFormField
                v-else
                :key="item.id"
                :label="item.prompt"
                :lang="item.kind === 'verbos' ? undefined : 'en'"
                size="xl"
                :ui="{ label: prompt }"
              >
                <UInput
                  v-model="answer"
                  :disabled="!!checked"
                  data-focus-input
                  lang="en"
                  autofocus
                  autocapitalize="off"
                  autocomplete="off"
                  spellcheck="false"
                  placeholder="Tu respuesta"
                  class="mt-4 w-full"
                />
              </UFormField>

              <!-- On a phone the actions share the width of the card. -->
              <div class="mt-6 flex gap-3">
                <UButton
                  data-focus-target
                  type="submit"
                  :label="checked ? 'Siguiente' : 'Comprobar'"
                  :icon="checked ? 'i-lucide-arrow-right' : 'i-lucide-check'"
                  size="xl"
                  class="flex-1 justify-center sm:flex-none"
                />
                <UButton
                  v-if="!checked"
                  type="button"
                  label="No lo sé"
                  icon="i-lucide-circle-help"
                  color="neutral"
                  variant="outline"
                  size="xl"
                  class="flex-1 justify-center sm:flex-none"
                  @click="submit(true)"
                />
              </div>
            </form>

            <div aria-live="polite">
              <ExerciseFeedback
                v-if="checked"
                :correct="checked.correct"
                :exercise="{ ...checked.item, solution: shownAnswer(checked.item) }"
                :sentence="shownSentence(checked)"
                class="mt-6"
              />
            </div>
          </UCard>
        </ClientOnly>
      </div>
    </UPageSection>
  </UPage>
</template>
