import { formatDay, nameDay, shiftDay } from './days'
import type { LogItem, Task } from './journal'

/** Each day with anything on it, under its date. */
export function logAsMarkdown(items: LogItem[], today: string): string {
  const days = [...new Set(items.map((item) => item.day))]
  return days
    .map((day) => section(formatDay(day, today), items.filter((item) => item.day === day)))
    .join('\n\n')
}

/** What was done on the last working day, and what is next. */
export function standupAsMarkdown(done: LogItem[], tasks: Task[], today: string): string {
  const day = done[0]?.day
  const yesterday = day === shiftDay(today, -1)
  return [
    ...(day === undefined
      ? []
      : [section(yesterday ? nameDay(day, today) : formatDay(day, today), done)]),
    ...(tasks.length === 0 ? [] : [section('Today', tasks)]),
  ].join('\n\n')
}

function section(title: string, items: { text: string; project: string | null }[]): string {
  const lines = items.map(({ text, project }) => `- ${text}${project === null ? '' : ` (${project})`}`)
  return [`**${title}**`, ...lines].join('\n')
}
