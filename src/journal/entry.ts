import { isDay, shiftDay, shiftMonth, dayOf, weekdayOf } from './days'
import {
  firstSlot,
  formatRepeat,
  hasPassed,
  type Repeat,
  type RepeatUnit,
  type Schedule,
} from './schedule'

/** What one typed or spoken line says. */
export interface Entry {
  kind: 'note' | 'task'
  text: string
  project: string | null
  /** Only a task has one. */
  schedule: Schedule | null
}

/**
 * Reads one line, in Portuguese or English.
 *
 * - `[]`, `task:`, `todo:` or `tarefa:` in front makes it a task. Speech has no
 *   brackets or colons, so a spoken line only needs to start with "tarefa",
 *   "lembra-me de", "task" or "remind me to".
 * - `#name` first or last files it under a project.
 * - A task may end with when it is due: "amanhã às 15h", "every monday 9:00".
 */
export function parseEntry(
  line: string,
  now: Date,
  { spoken = false }: { spoken?: boolean } = {},
): Entry | null {
  let text = line.normalize('NFC').replace(/\s+/g, ' ').trim()
  if (spoken) text = text.replace(/\.$/, '')

  const marker = (spoken ? SPOKEN_TASK : TYPED_TASK).exec(fold(text))
  if (marker === null) {
    const note = splitProject(text)
    return note.text === '' ? null : { kind: 'note', ...note, schedule: null }
  }

  const said = text.slice(marker[0].length)
  return parseTask(spoken ? sentence(dueLast(said, now)) : said, now)
}

/** A line already known to be a task. */
export function parseTask(line: string, now: Date): Entry | null {
  // The project may sit on either side of when it is due.
  const outer = splitProject(line.normalize('NFC').replace(/\s+/g, ' ').trim())
  const { text, schedule } = splitSchedule(outer.text, now)
  const inner = outer.project === null ? splitProject(text) : { text, project: outer.project }
  return inner.text === '' ? null : { kind: 'task', ...inner, schedule }
}

const TYPED_TASK = /^(?:(?:- ?)?\[ ?\]|(?:task|todo|to-do|tarefa):) ?/
const SPOKEN_TASK =
  /^(?:(?:- ?)?\[ ?\]|(?:nova tarefa|tarefa|new task|task|to-do|todo|to do|lembrete|reminder)[:,.]?|(?:lembra-me|lembrar-me|lembrar|lembre-me|me lembra|me lembre)(?: de| que| para)?|remind me(?: to)?)(?: |$)/

/** `#name` as the first or the last word. Anywhere else it is just text. */
export function splitProject(text: string): { text: string; project: string | null } {
  const match = /^#([\w-]+)(?: (.*))?$/.exec(text) ?? /^(.*) #([\w-]+)$/.exec(text)
  if (match === null) return { text, project: null }
  const [project, rest] = text.startsWith('#') ? [match[1], match[2] ?? ''] : [match[2], match[1]]
  return { text: rest.trim(), project: project.toLowerCase() }
}

/** The line that would create this again. What an edit starts from. */
export function formatEntry({ text, project, schedule }: Omit<Entry, 'kind'>): string {
  return [
    text,
    schedule?.date,
    schedule?.time,
    schedule?.repeat && formatRepeat(schedule.repeat),
    project && `#${project}`,
  ]
    .filter(Boolean)
    .join(' ')
}

/** Lowercase without accents, one character for each in the original. */
function fold(text: string): string {
  return Array.from({ length: text.length }, (_, at) =>
    text[at].normalize('NFD')[0].toLowerCase()[0],
  ).join('')
}

function sentence(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/**
 * Speech often says when before what: "lembra-me amanhã às 15h de ligar ao
 * João". This moves the when to the end, where a task's due date is read.
 */
function dueLast(said: string, now: Date): string {
  const words = said.split(' ')
  for (let count = Math.min(words.length - 1, 8); count > 0; count -= 1) {
    const when = words.slice(0, count).join(' ').replace(/,$/, '')
    const { text, schedule } = splitSchedule(`: ${when}`, now)
    if (text !== ':' || schedule === null) continue

    const what = words.slice(count).join(' ')
    const linked = /^(?:de|que|to) /.exec(what)
    // "Segunda versão do relatório" starts with a weekday and is not due on one.
    const sure = linked !== null || schedule.time !== null || /^(?:hoje|amanha|today|tomorrow)$/.test(fold(when))
    return sure ? `${what.slice(linked?.[0].length ?? 0)} ${when}` : said
  }
  return said
}

// Everything below reads when a task is due, from the end of its line.
//
// chrono-node was tried first and does not know "às 15h", "3 da tarde",
// "dia 31", "daqui a 3 dias", or any repeat.

const NUMBERS: Record<string, number> = {
  a: 1, an: 1, one: 1, um: 1, uma: 1, two: 2, dois: 2, duas: 2, three: 3, tres: 3,
  four: 4, quatro: 4, five: 5, cinco: 5, six: 6, seis: 6, seven: 7, sete: 7,
  eight: 8, oito: 8, nine: 9, nove: 9, ten: 10, dez: 10, eleven: 11, onze: 11,
  twelve: 12, doze: 12,
}
const NUMBER = `(\\d{1,2}|${Object.keys(NUMBERS).join('|')})`

const WEEKDAY_WORDS: [RegExp, number][] = [
  [/^(?:mon|segunda)/, 1],
  [/^(?:tue|terca)/, 2],
  [/^(?:wed|quarta)/, 3],
  [/^(?:thu|quinta)/, 4],
  [/^(?:fri|sexta)/, 5],
  [/^(?:sat|sabado)/, 6],
  [/^(?:sun|domingo)/, 7],
]
const WEEKDAY =
  '(?:mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:rs|rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?|(?:segunda|terca|quarta|quinta|sexta)(?:[- ]feira)?|sabado|domingo)'
const WEEKDAYS_PLURAL =
  '(?:(?:segundas|tercas|quartas|quintas|sextas)(?:[- ]feiras?)?|sabados|domingos)'
const listOf = (day: string) => `${day}(?:(?:, | e as | e aos | e | and |, and )${day})*`

const MONTHS = [
  'jan(?:uary|eiro)?', '(?:feb(?:ruary)?|fev(?:ereiro)?)', 'mar(?:ch|co)?',
  '(?:apr(?:il)?|abr(?:il)?)', '(?:may|maio)', '(?:june?|junho)', '(?:july?|julho)',
  '(?:aug(?:ust)?|ago(?:sto)?)', '(?:sep(?:t|tember)?|set(?:embro)?)',
  '(?:oct(?:ober)?|out(?:ubro)?)', 'nov(?:ember|embro)?', '(?:dec(?:ember)?|dez(?:embro)?)',
]
const MONTH = `(${MONTHS.join('|')})`

const UNITS: [RegExp, RepeatUnit][] = [
  [/^d/, 'day'],
  [/^(?:w|s)/, 'week'],
  [/^m/, 'month'],
  [/^(?:y|a)/, 'year'],
]
const UNIT = '(days?|dias?|weeks?|semanas?|months?|mes(?:es)?|years?|anos?)'

interface When {
  date?: string
  time?: string | null
  repeat?: Repeat | null
}

type Rule = [pattern: RegExp, read: (match: RegExpExecArray, now: Date) => When | null]

/** A rule for the last words of a line: a whole phrase, after a space or alone. */
const rule = (pattern: string, read: Rule[1]): Rule => [
  new RegExp(`(?:^|[ ,])(?:${pattern})$`),
  read,
]

const AT = '(?:at|by|as|a|ate as|para as|pelas)'

const TIMES: Rule[] = [
  rule(`(?:${AT} )?(\\d{1,2})(?::|h)(\\d{2})(?: ?(am|pm))?`, ([, hour, minute, half]) =>
    time(Number(hour), Number(minute), half)),
  rule(`(?:${AT} )?(\\d{1,2}) ?(h|am|pm)`, ([, hour, half]) => time(Number(hour), 0, half)),
  rule(`(?:at|as|a|ate as|para as) ${NUMBER} horas?`, ([, hour]) => time(number(hour), 0)),
  rule(
    `(?:at|as|a|ate as|para as) ${NUMBER}( e meia)?(?: horas)? (?:da|de|in the) (manha|tarde|noite|morning|afternoon|evening)`,
    ([, hour, half, part]) => time(number(hour), half ? 30 : 0, part),
  ),
  rule(`(?:at|as) ${NUMBER}( e meia)?`, ([, hour, half]) => time(number(hour), half ? 30 : 0)),
  rule('(?:at |ao )?(?:noon|meio[- ]dia)', () => ({ time: '12:00' })),
  rule('(?:de|da|in the|pela) (?:manha|morning)|morning', () => ({ time: '09:00' })),
  rule('(?:a|da|de|in the|pela) (?:tarde|afternoon)|afternoon', () => ({ time: '15:00' })),
  rule('(?:a|da|de|in the|pela) (?:noite|evening)|evening', () => ({ time: '20:00' })),
]

const REPEATS: Rule[] = [
  rule('every ?day|daily|todos os dias|todo o? ?dia|diariamente', () => every('day')),
  rule('(?:every |on )?weekdays?|(?:todos os |nos )?dias uteis|de segunda a sexta(?:-feira)?', () =>
    every('week', 1, [1, 2, 3, 4, 5])),
  rule('every week|weekly|todas as semanas|toda a? ?semana|semanalmente', () => every('week')),
  rule('every month|monthly|todos os meses|todo o? ?mes|mensalmente', () => every('month')),
  rule('every year|yearly|todos os anos|todo o? ?ano|anualmente', () => every('year')),
  rule('every other (day|week|month|year)', ([, unit]) => every(unitOf(unit), 2)),
  rule(`(?:every|(?:a )?cada) ${NUMBER} ${UNIT}`, ([, count, unit]) =>
    every(unitOf(unit), number(count))),
  rule(`de ${NUMBER} em ${NUMBER} ${UNIT}`, ([, count, again, unit]) =>
    count === again ? every(unitOf(unit), number(count)) : null),
  rule(`every ${NUMBER} weeks on (${listOf(WEEKDAY)})`, ([, count, days]) =>
    every('week', number(count), weekdays(days))),
  rule(`(?:every|todas? as?|toda|todos? os?|todo) (${listOf(`(?:${WEEKDAYS_PLURAL}|${WEEKDAY})`)})`, ([, days]) =>
    every('week', 1, weekdays(days))),
  rule(`(?:as|aos) (${listOf(WEEKDAYS_PLURAL)})`, ([, days]) => every('week', 1, weekdays(days))),
]

const ON = '(?:(?:on|by|for|due|this|next|na|no|em|a|ate|ate a|para|para a|esta|este|proxima|proximo|na proxima|no proximo) )?'

const DATES: Rule[] = [
  rule(`${ON}(\\d{4}-\\d{2}-\\d{2})`, ([, date]) => (isDay(date) ? { date } : null)),
  rule('(?:(?:for|by|para|ate) )?(?:(?:the )?day after tomorrow|depois de amanha)', (_, now) => ({
    date: shiftDay(dayOf(now), 2),
  })),
  rule('(?:(?:for|by|para|ate|due) )?(?:today|hoje)', (_, now) => ({ date: dayOf(now) })),
  rule('(?:(?:for|by|para|ate|due) )?(?:tomorrow|amanha)', (_, now) => ({
    date: shiftDay(dayOf(now), 1),
  })),
  rule(`${ON}(${WEEKDAY})(?: que vem)?`, ([, day], now) => ({
    date: nextDay(now, (date) => weekdayOf(date) === weekdays(day)[0]),
  })),
  rule(`(?:in|em|daqui a|dentro de) ${NUMBER} ${UNIT}`, ([, count, unit], now) => ({
    date: later(dayOf(now), unitOf(unit), number(count)),
  })),
  rule('(?:na |para a )?(?:next week|proxima semana|semana que vem)|para a semana', (_, now) => ({
    date: nextDay(now, (date) => weekdayOf(date) === 1),
  })),
  rule('(?:no |para o )?(?:next month|proximo mes|mes que vem)', (_, now) => ({
    date: nextDay(now, (date) => date.endsWith('-01')),
  })),
  rule(`(?:on the (\\d{1,2})(?:st|nd|rd|th)|(?:(?:no|ate|ate ao|para o|ao) )?dia (\\d{1,2}))`, ([, en, pt], now) =>
    dayOfMonth(Number(en ?? pt), now)),
  rule(
    `(?:(?:on|by|a|em|ate|ate a|no|para) )?(?:dia )?(\\d{1,2})(?:st|nd|rd|th)?(?: de| of)? ${MONTH}(?:(?: de)? (\\d{4}))?`,
    ([, day, month, year], now) => dayAndMonth(Number(day), month, year, now),
  ),
  rule(`(?:(?:on|by) )?${MONTH} (\\d{1,2})(?:st|nd|rd|th)?`, ([, month, day], now) =>
    dayAndMonth(Number(day), month, undefined, now)),
]

function splitSchedule(line: string, now: Date): { text: string; schedule: Schedule | null } {
  let text = line
  const when: When = {}

  // Time, date and repeat may come in any order, each once.
  for (let found = true; found; ) {
    found = false
    // A repeat before a date: "every monday" is not "monday".
    for (const [part, rules] of [
      ['time', TIMES],
      ['repeat', REPEATS],
      ['date', DATES],
    ] as const) {
      if (when[part] !== undefined) continue
      for (const [pattern, read] of rules) {
        const match = pattern.exec(fold(text))
        const said = match && read(match, now)
        if (!said) continue
        const rest = text.slice(0, match.index).replace(/[\s,;–-]+$/, '')
        // "Friday" alone is what the task is called, not when it is due.
        if (rest === '') return { text: line, schedule: null }
        Object.assign(when, said)
        text = rest
        found = true
        break
      }
    }
  }

  return { text, schedule: settle(when, now) }
}

/** Fills in what a phrase leaves open, with the next moment it could mean. */
function settle({ date, time = null, repeat = null }: When, now: Date): Schedule | null {
  const today = dayOf(now)

  if (repeat !== null) {
    const weekdays =
      repeat.unit === 'week' && repeat.weekdays.length === 0
        ? [weekdayOf(date ?? today)]
        : repeat.weekdays
    const whole = { ...repeat, weekdays }
    const next = () => firstSlot(today, whole, (slot) => !hasPassed(slot, time, now))
    return { date: date ?? next(), time, repeat: whole }
  }

  if (date !== undefined) return { date, time, repeat }
  if (time === null) return null
  return { date: hasPassed(today, time, now) ? shiftDay(today, 1) : today, time, repeat }
}

function time(hour: number, minute: number, half?: string): When | null {
  const late = half !== undefined && /^(?:pm|tarde|noite|afternoon|evening)$/.test(half)
  const early = half !== undefined && /^(?:am|manha|morning)$/.test(half)
  const on24 = late && hour < 12 ? hour + 12 : early && hour === 12 ? 0 : hour
  if (on24 > 23 || minute > 59) return null
  return { time: `${String(on24).padStart(2, '0')}:${String(minute).padStart(2, '0')}` }
}

function number(word: string): number {
  return NUMBERS[word] ?? Number(word)
}

function unitOf(word: string): RepeatUnit {
  return UNITS.find(([pattern]) => pattern.test(word))![1]
}

function every(unit: RepeatUnit, interval = 1, days: number[] = []): When | null {
  return interval < 1 ? null : { repeat: { unit, interval, weekdays: days } }
}

function weekdays(list: string): number[] {
  const named = list
    .split(/, and |, | e as | e aos | e | and /)
    .map((word) => WEEKDAY_WORDS.find(([pattern]) => pattern.test(word))![1])
  return [...new Set(named)].sort()
}

/** The first day after today that `accept` takes. */
function nextDay(now: Date, accept: (date: string) => boolean): string {
  let date = shiftDay(dayOf(now), 1)
  while (!accept(date)) date = shiftDay(date, 1)
  return date
}

function later(day: string, unit: RepeatUnit, count: number): string {
  if (unit === 'day') return shiftDay(day, count)
  if (unit === 'week') return shiftDay(day, count * 7)
  return shiftMonth(day, unit === 'month' ? count : count * 12)
}

function dayOfMonth(day: number, now: Date): When | null {
  if (day < 1 || day > 31) return null
  return { date: nextDay(now, (date) => Number(date.slice(8)) === day) }
}

function dayAndMonth(day: number, name: string, year: string | undefined, now: Date): When | null {
  const month = MONTHS.findIndex((pattern) => new RegExp(`^${pattern}$`).test(name)) + 1
  const inYear = (value: number) =>
    `${value}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
  const thisYear = now.getFullYear()
  const date =
    year !== undefined
      ? inYear(Number(year))
      : inYear(thisYear) >= dayOf(now)
        ? inYear(thisYear)
        : inYear(thisYear + 1)
  return isDay(date) ? { date } : null
}
