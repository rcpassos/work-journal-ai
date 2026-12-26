/**
 * Calendar days as `YYYY-MM-DD` labels and times as `HH:mm`, both in the
 * user's own time zone. Labels sort and compare as plain strings.
 */

export function dayOf(instant: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${instant.getFullYear()}-${pad(instant.getMonth() + 1)}-${pad(instant.getDate())}`
}

export function timeOf(instant: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${pad(instant.getHours())}:${pad(instant.getMinutes())}`
}

/** Local midnight at the start of a day. */
export function startOf(day: string): Date {
  const [year, month, date] = day.split('-').map(Number)
  return new Date(year, month - 1, date)
}

export function shiftDay(day: string, days: number): string {
  const [year, month, date] = day.split('-').map(Number)
  return dayOf(new Date(year, month - 1, date + days))
}

/** The same date some months later, or the last day of a shorter month. */
export function shiftMonth(day: string, months: number): string {
  const [year, month, date] = day.split('-').map(Number)
  const lastDay = new Date(year, month + months, 0).getDate()
  return dayOf(new Date(year, month - 1 + months, Math.min(date, lastDay)))
}

/** 1 is Monday, 7 is Sunday. */
export function weekdayOf(day: string): number {
  return ((startOf(day).getDay() + 6) % 7) + 1
}

export function weekOf(day: string): { from: string; to: string } {
  const from = shiftDay(day, 1 - weekdayOf(day))
  return { from, to: shiftDay(from, 6) }
}

export function monthOf(day: string): { from: string; to: string } {
  const from = `${day.slice(0, 8)}01`
  return { from, to: shiftDay(shiftMonth(from, 1), -1) }
}

export function isDay(text: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(text) && dayOf(startOf(text)) === text
}

/** "Sat 26 Dec", with the year when it is not this one. */
export function formatDay(day: string, today: string): string {
  return startOf(day)
    .toLocaleDateString('en-GB', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      year: day.slice(0, 4) === today.slice(0, 4) ? undefined : 'numeric',
    })
    .replace(',', '')
}

/** "Today", "Tomorrow", "Yesterday", or the date. */
export function nameDay(day: string, today: string): string {
  if (day === today) return 'Today'
  if (day === shiftDay(today, 1)) return 'Tomorrow'
  if (day === shiftDay(today, -1)) return 'Yesterday'
  return formatDay(day, today)
}
