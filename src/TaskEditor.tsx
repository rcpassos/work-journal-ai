import { useEffect, useRef, useState } from 'react'
import { Plus, X, type LucideIcon } from 'lucide-react'
import { dayOf, weekdayOf } from './journal/days'
import { joinProject, splitProject } from './journal/entry'
import { changes, type EditOutcome, type Task, type TaskChange } from './journal/journal'
import {
  formatSchedule,
  opening,
  sameSchedule,
  settle,
  type RepeatUnit,
  type Schedule,
  type Standing,
} from './journal/schedule'
import { completeProject, suggestion } from './projects'

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

const FIELD = 'rounded border border-line bg-page px-2 py-1 outline-none focus:border-amber'

/** Everything about a task, in place of its row. */
export function TaskEditor({
  task,
  projects,
  onSave,
  onClose,
}: {
  task: Task
  projects: string[]
  /** Takes what was changed, and from what. Answers what came of it, or null when it failed. */
  onSave: (change: Partial<TaskChange>, from: Task) => Promise<EditOutcome | null>
  /** Called once what is typed is saved, or is not to be. */
  onClose: () => void
}) {
  const now = new Date()
  const today = dayOf(now)
  const [title, setTitle] = useState(() => joinProject(task))
  const [details, setDetails] = useState(task.details ?? '')
  // Null has no field: macOS fills an empty one with today, as if it were set.
  const [date, setDate] = useState(task.schedule?.date ?? null)
  const [time, setTime] = useState(task.schedule?.time ?? null)
  const [unit, setUnit] = useState<RepeatUnit | ''>(task.schedule?.repeat?.unit ?? '')
  const [interval, setInterval] = useState(String(task.schedule?.repeat?.interval ?? 1))
  const [weekdays, setWeekdays] = useState(task.schedule?.repeat?.weekdays ?? [])
  const [refused, setRefused] = useState<'completed' | 'deleted' | { newer: Partial<TaskChange> } | null>(null)
  /** What is stored where that is newer than what was opened, once that is known. */
  const newer = typeof refused === 'object' ? (refused?.newer ?? null) : null

  // Save stays in sight, also when more fields push it down.
  const dated = date !== null
  const timed = time !== null
  const form = useRef<HTMLFormElement>(null)
  useEffect(() => {
    // In braces: newer browsers return a promise, which React would call to clean up.
    form.current?.scrollIntoView({ block: 'nearest' })
  }, [unit, dated, timed, refused])

  const said = splitProject(title.replace(/\s+/g, ' ').trim())
  const schedule = settle(
    {
      date: date || undefined,
      time: time || null,
      repeat:
        unit === ''
          ? null
          : {
              unit,
              // Half typed, it may be empty or 0, and a series has to move on.
              interval: Math.min(99, Math.max(1, Math.trunc(Number(interval)))),
              weekdays: unit === 'week' ? weekdays : [],
            },
    },
    now,
  )
  const typed: TaskChange = { ...said, details: details.trim() || null, schedule }
  // Not the task itself: an older version may have stored what these fields
  // tidy up, and that alone changes nothing.
  const [untouched] = useState(typed)
  /**
   * Where the task stood when it was opened, or at the latest save since, and
   * the schedule in the fields that stands for it.
   */
  const [known, setKnown] = useState<{ standing: Standing; schedule: Schedule | null }>({
    standing: task,
    schedule,
  })
  // Saved as asked for, and shown as what that comes to. One that was not
  // changed is not saved, so what is stored stays.
  const due = sameSchedule(schedule, known.schedule)
    ? known.standing.schedule
    : opening(known.standing, schedule).schedule
  const finish = suggestion(title, projects)

  // A save may take a while, and typing goes on meanwhile.
  const latest = useRef(typed)
  useEffect(() => {
    latest.current = typed
  })
  /**
   * What this editor has saved, which is then what its next save starts from:
   * as typed, to tell what is changed since, and as stored, to tell what
   * something else changed. A repeat may be stored as due later than asked for.
   */
  const saved = useRef<{ typed: Partial<TaskChange>; stored: Partial<TaskChange> }>({ typed: {}, stored: {} })
  const lastSave = useRef(Promise.resolve())

  /**
   * Saves over nothing newer than what was opened or saved here, except for what
   * is `seen`. One at a time: each starts from what the one before it saved.
   */
  function save(seen: Partial<TaskChange> | null) {
    if (said.text === '') return
    const savedThen = saved.current
    const thisSave = lastSave.current.then(async () => {
      // What was seen is out of date once a save made since is done.
      const still = saved.current === savedThen ? seen : null
      const before = {
        typed: { ...saved.current.typed, ...still },
        stored: { ...saved.current.stored, ...still },
      }
      const change = changes({ ...untouched, ...before.typed }, typed)
      const outcome = await onSave(change, { ...task, ...before.stored })
      if (outcome === null || typeof outcome === 'string') return setRefused(outcome)
      const base = { ...untouched, ...before.typed, ...('newer' in outcome ? outcome.newer : change) }
      setKnown({ standing: outcome.standing, schedule: base.schedule })
      if ('newer' in outcome) return setRefused({ newer: { ...still, ...outcome.newer } })
      setRefused(null)
      saved.current = {
        typed: { ...before.typed, ...change },
        stored: { ...before.stored, ...outcome.saved },
      }
      // A later save has yet to store something else, or to say that it could not.
      const isLatest = lastSave.current === thisSave
      if (isLatest && Object.keys(changes(typed, latest.current)).length === 0) onClose()
    })
    lastSave.current = thisSave
  }

  function changeDate(changed: string) {
    // Weekly on the day it was due moves along with that day.
    if (changed !== '' && date && weekdays.join() === String(weekdayOf(date))) {
      setWeekdays([weekdayOf(changed)])
    }
    setDate(changed)
  }

  function changeUnit(changed: RepeatUnit | '') {
    setUnit(changed)
    if (changed !== '' && date === null) setDate(today)
    if (changed === 'week' && weekdays.length === 0) setWeekdays([weekdayOf(date || today)])
  }

  function toggle(weekday: number) {
    const others = weekdays.filter((one) => one !== weekday)
    if (others.length === weekdays.length) setWeekdays([...weekdays, weekday].sort())
    else if (others.length > 0) setWeekdays(others)
  }

  return (
    <form
      ref={form}
      aria-label={`Edit ${task.text}`}
      className="scroll-mb-5 space-y-2"
      onSubmit={(event) => {
        event.preventDefault()
        save(null)
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && event.metaKey) {
          event.preventDefault()
          event.currentTarget.requestSubmit()
        }
        if (event.key === 'Escape') {
          event.preventDefault()
          onClose()
        }
      }}
    >
      <input
        autoFocus
        aria-label="Task"
        className={`w-full ${FIELD}`}
        value={title}
        onChange={(event) => setTitle(event.target.value)}
        onKeyDown={(event) => completeProject(event, title, projects, setTitle)}
      />
      <textarea
        aria-label="Description"
        placeholder="Add a description"
        rows={Math.min(10, Math.max(2, details.split('\n').length))}
        className={`block w-full resize-none placeholder:text-soft ${FIELD}`}
        value={details}
        onChange={(event) => setDetails(event.target.value)}
      />

      <Fields label="Due">
        {date === null ? (
          <TextButton icon={Plus} onClick={() => setDate(today)}>
            Add date
          </TextButton>
        ) : (
          <>
            <input
              type="date"
              aria-label="Date"
              min="2000-01-01"
              max="2999-12-31"
              className={FIELD}
              value={date}
              onChange={(event) => changeDate(event.target.value)}
            />
            {time === null ? (
              <TextButton icon={Plus} onClick={() => setTime('09:00')}>
                Add time
              </TextButton>
            ) : (
              <>
                <input
                  type="time"
                  aria-label="Time"
                  className={FIELD}
                  value={time}
                  onChange={(event) => setTime(event.target.value)}
                />
                <TextButton icon={X} onClick={() => setTime(null)}>
                  No time
                </TextButton>
              </>
            )}
            <TextButton
              icon={X}
              onClick={() => {
                setDate(null)
                setTime(null)
                setUnit('')
              }}
            >
              No date
            </TextButton>
          </>
        )}
      </Fields>

      <Fields label="Repeat">
        <select
          aria-label="Repeat"
          className={FIELD}
          value={unit}
          onChange={(event) => changeUnit(event.target.value as RepeatUnit | '')}
        >
          <option value="">Never</option>
          <option value="day">Daily</option>
          <option value="week">Weekly</option>
          <option value="month">Monthly</option>
          <option value="year">Yearly</option>
        </select>
        {unit !== '' && (
          <label className="flex items-center gap-2 text-soft">
            every
            <input
              type="number"
              aria-label={`Number of ${unit}s between repeats`}
              required
              min={1}
              max={99}
              className={`w-14 text-ink ${FIELD}`}
              value={interval}
              onChange={(event) => setInterval(event.target.value)}
            />
            {interval === '1' ? unit : `${unit}s`}
          </label>
        )}
      </Fields>

      {unit === 'week' && (
        <div role="group" aria-label="Weekdays" className="flex flex-wrap gap-1 pl-14">
          {WEEKDAYS.map((name, index) => {
            const on = weekdays.includes(index + 1)
            return (
              <button
                key={name}
                type="button"
                aria-label={name}
                aria-pressed={on}
                className={`rounded border px-1.5 py-0.5 text-xs ${on ? 'border-transparent bg-amber text-black' : 'border-line text-soft hover:text-ink'}`}
                onClick={() => toggle(index + 1)}
              >
                {name.slice(0, 3)}
              </button>
            )
          })}
        </div>
      )}

      {refused !== null && (
        <div role="alert" className="space-y-1 text-xs">
          {refused === 'completed' && (
            <p>
              Not saved: this task was completed in the meantime. Put it back to do under Done, then
              save again.
            </p>
          )}
          {refused === 'deleted' && (
            <p>
              Not saved: this task was deleted in the meantime. Copy what you want to keep into a new
              entry, then cancel.
            </p>
          )}
          {newer !== null && (
            <>
              <p>Not saved: this task was changed in the meantime. It now has:</p>
              <dl className="max-h-40 overflow-y-auto select-text">
                {stored(newer, today).map(([name, value]) => (
                  <div key={name} className="flex gap-2">
                    <dt className="w-16 shrink-0 text-soft">{name}</dt>
                    <dd className="min-w-0 flex-1 break-words whitespace-pre-wrap">{value ?? 'None'}</dd>
                  </div>
                ))}
              </dl>
              <p>
                <button
                  type="button"
                  disabled={said.text === ''}
                  className="mr-1 rounded border border-line px-2 py-0.5 font-medium hover:border-amber disabled:opacity-50"
                  onClick={() => {
                    if (form.current!.reportValidity()) save(newer)
                  }}
                >
                  Use mine
                </button>
                to replace that with what is in the fields above, or cancel to keep it.
              </p>
            </>
          )}
        </div>
      )}

      <div className="flex items-center gap-2 pt-1">
        <p role="status" className="min-w-0 flex-1 text-xs text-soft">
          {due === null ? (
            'No date'
          ) : (
            <span className="font-medium text-amber-ink">{formatSchedule(due, today)}</span>
          )}
          {finish !== null && ` · ${finish}`}
        </p>
        <button type="button" className="rounded px-2 py-1 text-soft hover:text-ink" onClick={onClose}>
          Cancel
        </button>
        <button
          disabled={said.text === ''}
          className="rounded bg-amber px-3 py-1 font-medium text-black disabled:opacity-50"
        >
          Save
        </button>
      </div>
    </form>
  )
}

/** What is stored in the fields that hold something newer, by the names they have on screen. */
function stored({ text, project, details, schedule }: Partial<TaskChange>, today: string) {
  const fields: [string, string | null | undefined][] = [
    ['Task', text],
    ['Project', project && `#${project}`],
    ['Description', details],
    ['Due', schedule && formatSchedule(schedule, today)],
  ]
  return fields.filter(([, value]) => value !== undefined)
}

function Fields({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline gap-2">
      <span className="w-12 shrink-0 text-xs text-soft">{label}</span>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">{children}</div>
    </div>
  )
}

function TextButton({
  icon: Icon,
  children,
  ...props
}: { icon: LucideIcon } & React.ComponentProps<'button'>) {
  return (
    <button
      type="button"
      className="flex items-center gap-0.5 rounded px-1 text-xs text-soft hover:text-ink"
      {...props}
    >
      <Icon size={12} />
      {children}
    </button>
  )
}
