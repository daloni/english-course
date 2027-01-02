// Correction of the written answers: what the learner types is compared with the solution
// after normalizing what is not a mistake (capitals, extra spaces, contractions, US spellings).
import type { Exercise } from './content'

/**
 * Contractions expanded so that "don't" and "do not" are the same answer.
 * Order matters: the irregular ones go before the generic "n't" rule.
 * "'s" and "'d" are left alone: they can be is/has and would/had, so expanding them
 * would accept answers that are wrong.
 */
const contractions: [RegExp, string][] = [
  [/\bwon't\b/g, 'will not'],
  [/\bcan't\b/g, 'can not'],
  [/\bcannot\b/g, 'can not'],
  [/\bshan't\b/g, 'shall not'],
  [/n't\b/g, ' not'],
  [/'m\b/g, ' am'],
  [/'re\b/g, ' are'],
  [/'ve\b/g, ' have'],
  [/'ll\b/g, ' will']
]

/**
 * US spellings and the British ones the content is written in, the single list of
 * equivalences for written answers and for /speaking, whose recognizer speaks en-US.
 * ponytail: only the British spellings of the current examples; a new one in content needs its entry.
 */
const spellings: Record<string, string> = {
  traveling: 'travelling',
  traveled: 'travelled',
  neighbor: 'neighbour',
  neighborhood: 'neighbourhood'
}

const usSpelling = new RegExp(`\\b(${Object.keys(spellings).join('|')})\\b`, 'g')

/**
 * Lowercase, single spaces, straight apostrophes and contractions written in full.
 * The punctuation is dropped: the final full stop or question mark, and the commas and
 * semicolons inside, so that "Yes, she does" and "Yes she does" are the same answer.
 * Rewriting a sentence is about the auxiliary and the word order, not about the punctuation.
 * The result is trimmed once more after the expansion: a bare "'m" becomes "am", not " am".
 * Last, whole words in US spelling take the British one, so "traveled" is "travelled".
 */
export function normalize(answer: string): string {
  const text = answer
    .toLowerCase()
    .normalize('NFD').replace(/\p{Diacritic}/gu, '')
    .replace(/[’‘´`]/g, '\'')
    .replace(/[,;]/g, ' ')
    .trim()
    .replace(/[.!?]+$/, '')
    .trim()

  return contractions
    .reduce((result, [pattern, replacement]) => result.replace(pattern, replacement), text)
    .replace(/\s+/g, ' ')
    .trim()
    .replace(usSpelling, word => spellings[word] ?? word)
}

/**
 * A solution may list alternatives separated by " / ", as in "was / were". The spaces are
 * part of the separator: a slash glued to the text ("9/11") is one answer, not two.
 */
export const alternatives = (solution: string) =>
  solution.split(/\s+\/\s+/).map(normalize).filter(alternative => alternative !== '')

export const gapCount = (prompt: string) => (prompt.match(/___/g) ?? []).length

/** True when the answer matches the solution, or any of its alternatives. */
export function isCorrect(answer: string, solution: string, gaps = 1): boolean {
  if (gaps > 1) {
    const given = answer.split(/\s*\/\s*/).map(normalize)
    const expected = solution.split(/\s*\/\s*/).map(normalize)

    return given.length === expected.length && given.every((part, index) => part !== '' && part === expected[index])
  }

  const given = normalize(answer)

  return given !== '' && (given === normalize(solution) || alternatives(solution).includes(given))
}

/**
 * Corrects an answer against an exercise, gap count included: the single entry point every
 * screen that grades an `Exercise` must go through, so a prompt with two `___` is never graded
 * as if it had one.
 */
export const checkExercise = (answer: string, exercise: Exercise): boolean =>
  isCorrect(answer, exercise.solution, gapCount(exercise.prompt))

/** Third person singular of the present simple: goes, studies, watches. */
const irregularThirdPerson: Record<string, string> = { be: 'is', have: 'has' }

export function thirdPerson(infinitive: string): string {
  const verb = normalize(infinitive)

  if (irregularThirdPerson[verb]) {
    return irregularThirdPerson[verb]
  }

  // Sibilants take -es (watches, passes, fixes), and so does consonant + o (goes, does);
  // vowel + o only takes -s (videos, shampoos).
  if (/(ch|sh|s|x|z)$|[^aeiou]o$/.test(verb)) {
    return `${verb}es`
  }

  // Consonant + y turns into -ies (study → studies), vowel + y does not (play → plays).
  if (/[^aeiou]y$/.test(verb)) {
    return `${verb.slice(0, -1)}ies`
  }

  return `${verb}s`
}
