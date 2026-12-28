import { dayOf, shiftDay, startOf, timeOf } from './days'
import { joinProject, parseTask, splitProject, type Entry } from './entry'
import {
  canWait,
  firstSlot,
  hasPassed,
  opening,
  sameSchedule,
  type RepeatUnit,
  type Schedule,
  type Standing,
} from './schedule'

export interface Statement {
  sql: string
  params: (string | number | null)[]
}

export interface Database {
  select<Row>(sql: string, params: unknown[]): Promise<Row[]>
  /** Every statement, or none of them. */
  write(statements: Statement[]): Promise<void>
}

/** Something still to do. */
export interface Task extends Standing {
  id: string
  text: string
  project: string | null
  /** Longer text under the task: its description, on screen. */
  details: string | null
}

/** All of a task that can be changed. */
export type TaskChange = Omit<Task, 'id' | 'anchor' | 'lastDone'>

/**
 * What came of changing a task: the changed fields as they are now stored, where
 * a repeat may be due later than asked for. It is refused when the task is no
 * longer to do, or with what is stored where that is newer than what was being
 * changed. Either way it says where the task now stands, which something else
 * may have changed.
 */
export type EditOutcome =
  | { saved: Partial<TaskChange>; standing: Standing }
  | { newer: Partial<TaskChange>; standing: Standing }
  | 'completed'
  | 'deleted'

/** What a note says. */
export type Words = Pick<Entry, 'text' | 'project'>

/**
 * What came of changing a note. It is refused when the note is no longer in the
 * log, or with what is stored when that is newer than what was being changed.
 */
export type NoteOutcome = 'saved' | 'gone' | Words

/** Something done: a note, or a task on the day it was ticked off. */
export interface LogItem {
  kind: 'note' | 'task'
  id: string
  /** Which time round, for a repeating task. */
  occurrence: string | null
  text: string
  project: string | null
  details: string | null
  day: string
  /** The instant it was logged, in UTC. */
  at: string
  /** Null for a note added to its day later on. */
  time: string | null
  /** Whether a task can go back to being to do. */
  undoable: boolean
}

export interface Reminder {
  id: string
  text: string
  date: string
  time: string
}

export type Journal = ReturnType<typeof createJournal>

/**
 * The journal, in the database earlier versions wrote. The schema is unchanged,
 * so either version opens the same file.
 *
 * No change saves over a newer value: the row on screen may be older, so one
 * that writes back what it was shown reads the stored row first. When one breaks
 * this, check them all.
 */
export function createJournal(database: Database, now: () => Date = () => new Date()) {
  // One change at a time: each reads before it writes, and a double click must
  // not complete the next occurrence as well.
  let last: Promise<unknown> = Promise.resolve()
  function inTurn<Args extends unknown[], Result>(change: (...args: Args) => Promise<Result>) {
    return (...args: Args): Promise<Result> => {
      const result = last.then(() => change(...args))
      last = result.catch(() => {})
      return result
    }
  }

  async function readTask(id: string): Promise<TaskRow | undefined> {
    return (await database.select<TaskRow>(`${TASKS} WHERE id = ?`, [id]))[0]
  }

  async function readLog(where: string, params: unknown[]): Promise<LogItem[]> {
    const rows = await database.select<LogRow>(`${LOG} ${where}`, params)
    return rows
      .map(toLogItem)
      .sort((one, other) => compare(one.day, other.day) || compare(one.at, other.at))
  }

  async function readNote(id: string): Promise<(Words & { at: string }) | undefined> {
    const [note] = await database.select<Words & { at: string }>(
      'SELECT body AS text, project, captured_at AS at FROM notes WHERE id = ?',
      [id],
    )
    return note
  }

  const noteToTask = (id: string, entry: Entry): Statement[] => [
    { sql: 'DELETE FROM notes WHERE id = ?', params: [id] },
    ...insertTask(id, entry),
  ]

  function insertTask(id: string, entry: Entry): Statement[] {
    const { schedule, anchor } = opening({ schedule: null, anchor: null, lastDone: null }, entry.schedule)
    return [
      {
        // A task has no project column, so its project stays in its text.
        sql: 'INSERT INTO tasks (id, description, created_at) VALUES (?, ?, ?)',
        params: [id, joinProject(entry), now().toISOString()],
      },
      ...reschedule(id, schedule, anchor),
    ]
  }

  /** Points a task at a schedule, replacing the occurrence it had open. */
  function reschedule(id: string, schedule: Schedule | null, anchor: string | null): Statement[] {
    const repeat = schedule?.repeat ?? null
    return [
      { sql: 'DELETE FROM task_occurrences WHERE task_id = ? AND completed_at IS NULL', params: [id] },
      {
        sql: `UPDATE tasks SET scheduled_date = ?, scheduled_time = ?, recurrence_unit = ?,
                recurrence_interval = ?, recurrence_weekdays = ?, recurrence_anchor_date = ?
              WHERE id = ?`,
        params: [
          schedule?.date ?? null,
          schedule?.time ?? null,
          repeat?.unit ?? null,
          repeat?.interval ?? null,
          repeat?.weekdays.length ? repeat.weekdays.join(',') : null,
          anchor,
          id,
        ],
      },
      ...(repeat === null ? [] : [openOccurrence(id, schedule!, null)]),
    ]
  }

  function openOccurrence(taskId: string, { date, time }: Omit<Schedule, 'repeat'>, after: string | null): Statement {
    return {
      sql: `INSERT INTO task_occurrences
              (id, task_id, scheduled_date, scheduled_time, completed_at, created_at, advanced_from)
            VALUES (?, ?, ?, ?, NULL, ?, ?)`,
      params: [crypto.randomUUID(), taskId, date, time, now().toISOString(), after],
    }
  }

  return {
    /** Everything still to do: dated first, then the newest. */
    async tasks(): Promise<Task[]> {
      const rows = await database.select<TaskRow>(
        `${TASKS} WHERE completed_at IS NULL
         ORDER BY scheduled_date IS NULL, scheduled_date, scheduled_time IS NULL, scheduled_time,
                  created_at DESC`,
        [],
      )
      return rows.map(toTask)
    },

    /** What was done from one day to another, both included, oldest first. */
    log(from: string, to: string): Promise<LogItem[]> {
      return readLog('WHERE day BETWEEN ? AND ? OR (day IS NULL AND at >= ? AND at < ?)', [
        from,
        to,
        startOf(from).toISOString(),
        startOf(shiftDay(to, 1)).toISOString(),
      ])
    },

    /** The last day before this one with anything on it. */
    async dayBefore(day: string): Promise<string | null> {
      const [row] = await database.select<{ day: string | null; at: string | null }>(
        `SELECT MAX(day) AS day, MAX(CASE WHEN day IS NULL THEN at END) AS at
         FROM (${LOG} WHERE day < ? OR (day IS NULL AND at < ?))`,
        [day, startOf(day).toISOString()],
      )
      const days = [row.day, row.at && dayOf(new Date(row.at))].filter((one) => one !== null)
      return days.length === 0 ? null : (days.sort().at(-1) as string)
    },

    /** The newest 200 things done that mention a term, newest first. */
    async search(term: string): Promise<LogItem[]> {
      const items = await readLog(
        String.raw`WHERE text || COALESCE(' #' || project, '') || ' ' || COALESCE(details, '')
                   LIKE ? ESCAPE '\' ORDER BY at DESC LIMIT 200`,
        [`%${term.trim().replace(/[\\%_]/g, String.raw`\$&`)}%`],
      )
      return items.reverse()
    },

    async projects(): Promise<string[]> {
      const rows = await database.select<{ project: string }>(
        `SELECT project FROM notes WHERE project IS NOT NULL
         GROUP BY project ORDER BY MAX(captured_at) DESC`,
        [],
      )
      return rows.map((row) => row.project)
    },

    /** Adds a note to a day, or a task to do. Answers with its id. */
    add: inTurn(async (entry: Entry, day: string): Promise<string> => {
      const id = crypto.randomUUID()
      await database.write(
        entry.kind === 'note'
          ? [insertNote(id, entry, now().toISOString(), day)]
          : insertTask(id, entry),
      )
      return id
    }),

    /**
     * Takes a note out of the log and puts it to do, under the same id. The task
     * is made from the stored note: the row that asks may be older. Answers
     * whether it became one.
     */
    makeTask: inTurn(async (id: string): Promise<boolean> => {
      const note = await readNote(id)
      // "Tomorrow" is counted from when it was written.
      const entry = note && parseTask(joinProject(note), new Date(note.at))
      if (!entry) return false
      await database.write(noteToTask(id, entry))
      return true
    }),

    /**
     * Gives a note the line that was typed, which may make it a task. `from` is
     * what it said when that began, which may be older than what is stored:
     * nothing is saved over a newer line.
     */
    editNote: inTurn(async (id: string, typed: Entry, from: Words): Promise<NoteOutcome> => {
      const note = await readNote(id)
      if (note === undefined) return 'gone'
      const line = joinProject(note)
      if (line !== joinProject(from) && line !== joinProject(typed)) {
        return { text: note.text, project: note.project }
      }
      await database.write(
        typed.kind === 'task'
          ? noteToTask(id, typed)
          : [
              {
                sql: 'UPDATE notes SET body = ?, project = ?, edited_at = ? WHERE id = ?',
                params: [typed.text, typed.project, now().toISOString(), id],
              },
            ],
      )
      return 'saved'
    }),

    /**
     * Changes the fields it is given and leaves the rest as stored. `from` is
     * the task they were changed from, which may be older than what is stored:
     * nothing is saved over a newer value of the same field.
     */
    editTask: inTurn(
      async (id: string, change: Partial<TaskChange>, from: TaskChange): Promise<EditOutcome> => {
        const row = await readTask(id)
        if (row === undefined) return 'deleted'
        if (row.completed_at !== null) return 'completed'
        const before = toTask(row)
        const after = { ...before, ...change }

        const since = changes(from, before)
        const newer: Partial<TaskChange> = Object.fromEntries(
          Object.entries(changes(after, before)).filter(([field]) => field in since),
        )
        // They share a line, and new words beside an older project, or none, can
        // read as another project.
        if (splitProject(joinProject(after)).text !== after.text) {
          Object.assign(newer, { text: before.text, project: before.project })
        }
        const standing = { schedule: before.schedule, anchor: before.anchor, lastDone: before.lastDone }
        if (Object.keys(newer).length > 0) return { newer, standing }

        const statements: Statement[] = [
          {
            sql: 'UPDATE tasks SET description = ?, details = ? WHERE id = ?',
            params: [joinProject(after), after.details, id],
          },
        ]
        const saved = { ...change }
        if (!sameSchedule(before.schedule, after.schedule)) {
          const { schedule, anchor } = opening(before, after.schedule)
          statements.push(...reschedule(id, schedule, anchor))
          saved.schedule = schedule
          Object.assign(standing, { schedule, anchor })
        }
        await database.write(statements)
        return { saved, standing }
      },
    ),

    /**
     * Puts a task off to tomorrow, if it can still wait: the row that asks may
     * be older than what is stored. Only its date changes.
     */
    postpone: inTurn(async (id: string): Promise<void> => {
      const row = await readTask(id)
      const today = dayOf(now())
      if (row === undefined || row.completed_at !== null || !canWait(toTask(row).schedule, today)) return
      await database.write([
        { sql: 'UPDATE tasks SET scheduled_date = ? WHERE id = ?', params: [shiftDay(today, 1), id] },
      ])
    }),

    /**
     * Ticks a task off, if it is still due when the caller thinks it is: a
     * reminder may be answered long after the task moved on.
     */
    complete: inTurn(async (id: string, date: string | null, time: string | null): Promise<boolean> => {
      const row = await readTask(id)
      if (
        row === undefined ||
        row.completed_at !== null ||
        row.scheduled_date !== date ||
        row.scheduled_time !== time
      ) {
        return false
      }

      const at = now()
      const { schedule } = toTask(row)
      if (schedule?.repeat == null) {
        await database.write([
          { sql: 'UPDATE tasks SET completed_at = ? WHERE id = ?', params: [at.toISOString(), id] },
        ])
        return true
      }

      const [open] = await database.select<{ id: string }>(
        'SELECT id FROM task_occurrences WHERE task_id = ? AND completed_at IS NULL',
        [id],
      )
      // Missed dates are skipped, not piled up. Doing yesterday's today counts
      // for today as well, unless today has a time of its own still to come.
      const next = firstSlot(
        row.recurrence_anchor_date ?? schedule.date,
        schedule.repeat,
        (slot) =>
          slot > schedule.date && (time === null ? slot > dayOf(at) : !hasPassed(slot, time, at)),
      )
      await database.write([
        {
          sql: 'UPDATE task_occurrences SET completed_at = ? WHERE id = ?',
          params: [at.toISOString(), open.id],
        },
        openOccurrence(id, { date: next, time }, open.id),
        { sql: 'UPDATE tasks SET scheduled_date = ? WHERE id = ?', params: [next, id] },
      ])
      return true
    }),

    /**
     * Puts a completed task back to do. A repeating one goes back only while
     * the time round that followed is still open: the log on screen may be
     * older than a change that replaced it.
     */
    undo: inTurn(async ({ id, occurrence }: LogItem): Promise<void> => {
      if (occurrence === null) {
        await database.write([
          { sql: 'UPDATE tasks SET completed_at = NULL WHERE id = ?', params: [id] },
        ])
        return
      }

      const [next] = await database.select<{ id: string }>(
        'SELECT id FROM task_occurrences WHERE advanced_from = ? AND completed_at IS NULL',
        [occurrence],
      )
      if (next === undefined) return
      await database.write([
        { sql: 'DELETE FROM task_occurrences WHERE id = ?', params: [next.id] },
        { sql: 'UPDATE task_occurrences SET completed_at = NULL WHERE id = ?', params: [occurrence] },
        {
          sql: `UPDATE tasks SET (scheduled_date, scheduled_time) =
                  (SELECT scheduled_date, scheduled_time FROM task_occurrences WHERE id = ?)
                WHERE id = ?`,
          params: [occurrence, id],
        },
      ])
    }),

    /**
     * Deletes a note or a task. The times a repeating task was done stay in the
     * log, as notes: giving up a habit does not undo it.
     */
    remove: inTurn(async (kind: 'note' | 'task', id: string): Promise<void> => {
      if (kind === 'note') {
        await database.write([{ sql: 'DELETE FROM notes WHERE id = ?', params: [id] }])
        return
      }
      const row = await readTask(id)
      if (row === undefined) return
      const done = await database.select<{ id: string; completed_at: string }>(
        'SELECT id, completed_at FROM task_occurrences WHERE task_id = ? AND completed_at IS NOT NULL',
        [id],
      )
      await database.write([
        ...done.map((one) =>
          insertNote(one.id, toTask(row), one.completed_at, dayOf(new Date(one.completed_at))),
        ),
        { sql: 'DELETE FROM task_occurrences WHERE task_id = ?', params: [id] },
        { sql: 'DELETE FROM tasks WHERE id = ?', params: [id] },
      ])
    }),
  }
}

/** The fields that differ from one version of a task to another, as the other has them. */
export function changes(from: TaskChange, to: TaskChange): Partial<TaskChange> {
  const fields = ['text', 'project', 'details', 'schedule'] as const
  return Object.fromEntries(
    fields
      .filter((field) => JSON.stringify(from[field]) !== JSON.stringify(to[field]))
      .map((field) => [field, to[field]]),
  )
}

/** The tasks macOS should remind about: due at a time that is still to come. */
export function remindersFor(tasks: Task[], now: Date): Reminder[] {
  return tasks.flatMap(({ id, text, schedule }) =>
    schedule === null || schedule.time === null || hasPassed(schedule.date, schedule.time, now)
      ? []
      : [{ id, text, date: schedule.date, time: schedule.time }],
  )
}

/** Tasks, each with the latest date of its repeat already done. */
const TASKS = `
  SELECT *, (SELECT MAX(done.scheduled_date) FROM task_occurrences AS done
             WHERE done.task_id = tasks.id AND done.completed_at IS NOT NULL) AS last_done
  FROM tasks`

/** Notes and completed tasks as one list. Only a note has a day of its own. */
const LOG = `
  SELECT * FROM (
    SELECT 'note' AS kind, id, NULL AS occurrence, body AS text, project, NULL AS details,
           journal_day AS day, captured_at AS at, 0 AS undoable
    FROM notes
    UNION ALL
    SELECT 'task', id, NULL, description, NULL, details, NULL, completed_at, 1
    FROM tasks WHERE completed_at IS NOT NULL
    UNION ALL
    SELECT 'task', done.task_id, done.id, description, NULL, details, NULL, done.completed_at,
           EXISTS (SELECT 1 FROM task_occurrences AS next
                   WHERE next.advanced_from = done.id AND next.completed_at IS NULL)
    FROM task_occurrences AS done JOIN tasks ON tasks.id = done.task_id
    WHERE done.completed_at IS NOT NULL
  )`

interface LogRow {
  kind: 'note' | 'task'
  id: string
  occurrence: string | null
  text: string
  project: string | null
  details: string | null
  day: string | null
  at: string
  undoable: number
}

interface TaskRow {
  id: string
  description: string
  details: string | null
  completed_at: string | null
  scheduled_date: string | null
  scheduled_time: string | null
  recurrence_unit: RepeatUnit | null
  recurrence_interval: number | null
  recurrence_weekdays: string | null
  recurrence_anchor_date: string | null
  last_done: string | null
}

function toLogItem({ day, at, undoable, ...row }: LogRow): LogItem {
  const instant = new Date(at)
  return {
    ...row,
    ...(row.kind === 'task' && splitProject(row.text)),
    day: day ?? dayOf(instant),
    at,
    time: day === null || day === dayOf(instant) ? timeOf(instant) : null,
    undoable: undoable === 1,
  }
}

function toTask(row: TaskRow): Task {
  return {
    id: row.id,
    ...splitProject(row.description),
    details: row.details,
    anchor: row.recurrence_anchor_date,
    lastDone: row.last_done,
    schedule:
      row.scheduled_date === null
        ? null
        : {
            date: row.scheduled_date,
            time: row.scheduled_time,
            repeat:
              row.recurrence_unit === null
                ? null
                : {
                    unit: row.recurrence_unit,
                    interval: row.recurrence_interval ?? 1,
                    weekdays: (row.recurrence_weekdays ?? '').split(',').filter(Boolean).map(Number),
                  },
          },
  }
}

function insertNote(
  id: string,
  { text, project }: { text: string; project: string | null },
  at: string,
  day: string,
): Statement {
  return {
    sql: 'INSERT INTO notes (id, body, project, captured_at, journal_day) VALUES (?, ?, ?, ?, ?)',
    params: [id, text, project, at, day],
  }
}

function compare(one: string, other: string): number {
  return one < other ? -1 : one > other ? 1 : 0
}
