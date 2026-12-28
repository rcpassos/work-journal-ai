import { dayOf, nameDay, shiftDay, shiftMonth, timeOf, weekdayOf } from './days'

export type RepeatUnit = 'day' | 'week' | 'month' | 'year'

export interface Repeat {
  unit: RepeatUnit
  /** Every N units, 1 or more. */
  interval: number
  /** 1 (Monday) to 7 (Sunday), ascending. Only a weekly repeat has any. */
  weekdays: number[]
}

export interface Schedule {
  date: string
  time: string | null
  repeat: Repeat | null
}

/** A time that is gone today, or any earlier day. A day alone lasts all day. */
export function hasPassed(date: string, time: string | null, now: Date): boolean {
  const today = dayOf(now)
  if (date !== today) return date < today
  return time !== null && time <= timeOf(now)
}

/**
 * The first date in a series that `accept` takes. The series is counted from
 * `anchor`, so a monthly task started on the 31st comes back to the 31st after
 * a short month, and "every 2 weeks" keeps its weeks.
 */
export function firstSlot(
  anchor: string,
  repeat: Repeat,
  accept: (date: string) => boolean,
): string {
  const monday = shiftDay(anchor, 1 - weekdayOf(anchor))

  for (let step = 0; ; step += repeat.interval) {
    const dates =
      repeat.unit === 'day'
        ? [shiftDay(anchor, step)]
        : repeat.unit === 'week'
          ? repeat.weekdays.map((weekday) => shiftDay(monday, step * 7 + weekday - 1))
          : [shiftMonth(anchor, repeat.unit === 'month' ? step : step * 12)]
    const found = dates.find((date) => date >= anchor && accept(date))
    if (found !== undefined) return found
  }
}

/**
 * The schedule that what was asked for comes to: whatever is left open takes
 * the next moment it could mean, and a repeat starts on one of its own dates.
 */
export function settle(
  { date, time = null, repeat = null }: Partial<Schedule>,
  now: Date,
): Schedule | null {
  const today = dayOf(now)

  if (repeat !== null) {
    const weekdays =
      repeat.unit === 'week' && repeat.weekdays.length === 0
        ? [weekdayOf(date ?? today)]
        : repeat.weekdays
    const whole = { ...repeat, weekdays }
    const first = firstSlot(
      date ?? today,
      whole,
      (slot) => date !== undefined || !hasPassed(slot, time, now),
    )
    return { date: first, time, repeat: whole }
  }

  if (date !== undefined) return { date, time, repeat }
  if (time === null) return null
  return { date: hasPassed(today, time, now) ? shiftDay(today, 1) : today, time, repeat }
}

/** When a task is due, and what its next time round depends on. */
export interface Standing {
  schedule: Schedule | null
  /** The date its repeat is counted from. */
  anchor: string | null
  /** The latest date of its repeat already done, which never opens again. */
  lastDone: string | null
}

/**
 * Where a task stands once it is given a schedule: what is shown before saving,
 * and what is saved. A repeat opens on its first date from the one asked for,
 * past any already done.
 */
export function opening(
  { schedule, anchor, lastDone }: Standing,
  asked: Schedule | null,
): Omit<Standing, 'lastDone'> {
  if (sameSchedule(schedule, asked)) return { schedule, anchor }
  if (asked?.repeat == null) return { schedule: asked, anchor: null }

  // A new time alone does not move where a series is counted from, or a
  // monthly task edited in February would forget it falls on the 31st.
  const onlyTime = schedule !== null && sameSchedule({ ...schedule, time: null }, { ...asked, time: null })
  const from = (onlyTime ? anchor : null) ?? asked.date
  const date = firstSlot(
    from,
    asked.repeat,
    (slot) => slot >= asked.date && (lastDone === null || slot > lastDone),
  )
  return { schedule: { ...asked, date }, anchor: from }
}

/** Whether a task still to do can be put off to tomorrow: it is due by today, or has no date, and does not repeat. */
export function canWait(schedule: Schedule | null, today: string): boolean {
  return schedule === null || (schedule.date <= today && schedule.repeat === null)
}

export function sameSchedule(one: Schedule | null, other: Schedule | null): boolean {
  return JSON.stringify(one) === JSON.stringify(other)
}

const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']

/** In words the entry line would read. */
export function formatRepeat({ unit, interval, weekdays }: Repeat): string {
  const every = interval === 1 ? `every ${unit}` : `every ${interval} ${unit}s`
  if (unit !== 'week') return every
  if (interval === 1 && weekdays.join() === '1,2,3,4,5') return 'every weekday'
  const days = weekdays.map((weekday) => WEEKDAYS[weekday - 1]).join(', ')
  return interval === 1 ? `every ${days}` : `${every} on ${days}`
}

/** "Tomorrow 15:00, every month". */
export function formatSchedule({ date, time, repeat }: Schedule, today: string): string {
  const moment = [nameDay(date, today), time].filter(Boolean).join(' ')
  return repeat === null ? moment : `${moment}, ${formatRepeat(repeat)}`
}
