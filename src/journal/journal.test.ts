import { beforeEach, describe, expect, it } from 'vitest'
import { parseEntry, parseTask } from './entry'
import { createJournal, remindersFor, type Database, type Journal, type Task, type TaskChange } from './journal'
import { logAsMarkdown, standupAsMarkdown } from './markdown'
import { openTestDatabase } from './testing/database'

let database: Database
let journal: Journal
let now: Date

beforeEach(() => {
  now = new Date(2026, 11, 28, 10, 0) // a Monday
  database = openTestDatabase()
  journal = createJournal(database, () => now)
})

const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute)
const add = (line: string, day = '2026-12-28') => journal.add(parseEntry(line, now)!, day)
const edit = async (id: string, line: string, details: string | null = null) =>
  journal.editTask(id, { ...parseTask(line, now)!, details }, await task(id))
const note = async (id: string) =>
  (await journal.log('2026-12-28', '2026-12-28')).find((one) => one.id === id)!
const editNote = async (id: string, line: string) => journal.editNote(id, parseEntry(line, now)!, await note(id))
const task = async (id: string) => (await journal.tasks()).find((one) => one.id === id)!
const standing = async (id: string) => {
  const { schedule, anchor, lastDone } = await task(id)
  return { schedule, anchor, lastDone }
}
const when = ({ schedule }: Task) => schedule && [schedule.date, schedule.time].filter(Boolean).join(' ')
const complete = async (id: string) => {
  const { schedule } = (await journal.tasks()).find((task) => task.id === id)!
  return journal.complete(id, schedule?.date ?? null, schedule?.time ?? null)
}
/** Every row, to see what a change left alone. */
const stored = async () => ({
  tasks: await database.select<Record<string, unknown>>('SELECT * FROM tasks', []),
  occurrences: await database.select('SELECT * FROM task_occurrences ORDER BY id', []),
  notes: await database.select('SELECT * FROM notes', []),
})

describe('the log', () => {
  it('holds notes and completed tasks in the order they happened', async () => {
    const task = await add('[] Update staging #acme')
    await add('Fixed login #acme')
    now = at(28, 11, 15)
    await complete(task)

    expect(await journal.log('2026-12-28', '2026-12-28')).toMatchObject([
      { kind: 'note', text: 'Fixed login', project: 'acme', time: '10:00' },
      { kind: 'task', text: 'Update staging', project: 'acme', time: '11:15', undoable: true },
    ])
    expect(await journal.tasks()).toEqual([])
  })

  it('files a note under the day it was added to, with no time of its own', async () => {
    await add('Forgot this one', '2026-12-25')
    expect(await journal.log('2026-12-25', '2026-12-25')).toMatchObject([
      { text: 'Forgot this one', day: '2026-12-25', time: null },
    ])
    expect(await journal.log('2026-12-28', '2026-12-28')).toEqual([])
  })

  it('counts a day from local midnight to local midnight', async () => {
    now = new Date(2026, 6, 1, 0, 30) // still 30 June in UTC
    await complete(await add('[] Late night'))
    expect(await journal.log('2026-07-01', '2026-07-01')).toHaveLength(1)
    expect(await journal.log('2026-06-30', '2026-06-30')).toHaveLength(0)
  })

  it('finds the last day with anything on it', async () => {
    expect(await journal.dayBefore('2026-12-28')).toBeNull()
    await add('Note', '2026-12-20')
    now = at(23, 9)
    await complete(await add('[] Task'))
    expect(await journal.dayBefore('2026-12-28')).toBe('2026-12-23')
    expect(await journal.dayBefore('2026-12-23')).toBe('2026-12-20')
  })

  it('edits and deletes a note', async () => {
    const id = await add('Fixd login')
    expect(await editNote(id, 'Fixed login #acme')).toBe('saved')
    expect(await journal.log('2026-12-28', '2026-12-28')).toMatchObject([
      { text: 'Fixed login', project: 'acme', time: '10:00' },
    ])
    await journal.remove('note', id)
    expect(await journal.log('2026-12-28', '2026-12-28')).toEqual([])
  })

  it.each([
    ['#42: fixed login #acme', '#42: fixed login'],
    ['#acme #42 Fixed login', '#42 Fixed login'],
  ])('files the note "%s" under its project', async (line, text) => {
    await add(line)
    expect(await journal.log('2026-12-28', '2026-12-28')).toMatchObject([{ text, project: 'acme' }])
  })
})

describe('a note changed from an older version of it', () => {
  it.each(['Send invoice today', '[] Send invoice', 'Send invoice #globex'])(
    'changes nothing when "%s" would replace a newer line, and says which',
    async (line) => {
      const id = await add('Send invoice')
      const from = await note(id)
      await editNote(id, 'Send invoice 313 #acme')
      const before = await stored()
      const newer = { text: 'Send invoice 313', project: 'acme' }
      expect(await journal.editNote(id, parseEntry(line, now)!, from)).toEqual(newer)
      expect(await stored()).toEqual(before)
      expect(await journal.editNote(id, parseEntry(line, now)!, newer)).toBe('saved')
    },
  )

  it('takes a line that is stored already', async () => {
    const id = await add('Send invoice')
    const from = await note(id)
    await editNote(id, 'Send invoice 313 #acme')
    expect(await journal.editNote(id, parseEntry('Send invoice 313 #acme', now)!, from)).toBe('saved')
    expect(await note(id)).toMatchObject({ text: 'Send invoice 313', project: 'acme' })
  })
})

describe('tasks', () => {
  it('puts dated work first, in order, then the newest', async () => {
    await add('[] Undated, older')
    now = at(28, 10, 5)
    await add('[] Undated, newer')
    await add('[] Friday friday')
    await add('[] Today at three today 15:00')
    await add('[] Today, any time today')
    expect((await journal.tasks()).map((task) => task.text)).toEqual([
      'Today at three',
      'Today, any time',
      'Friday',
      'Undated, newer',
      'Undated, older',
    ])
  })

  it('goes back to do when undone', async () => {
    const id = await add('[] Send invoice tomorrow')
    await complete(id)
    const [done] = await journal.log('2026-12-28', '2026-12-28')
    await journal.undo(done)
    expect((await journal.tasks()).map(when)).toEqual(['2026-12-29'])
    expect(await journal.log('2026-12-28', '2026-12-28')).toEqual([])
  })

  it('changes its words, date and repeat', async () => {
    const id = await add('[] Send invoice')
    await edit(id, 'Send invoices #acme every friday 9:00')
    expect(await journal.tasks()).toMatchObject([
      {
        text: 'Send invoices',
        project: 'acme',
        schedule: { date: '2027-01-01', time: '09:00', repeat: { unit: 'week', weekdays: [5] } },
      },
    ])
    await edit(id, 'Send invoices')
    expect(await journal.tasks()).toMatchObject([{ project: null, schedule: null }])
  })

  it('can start as a note', async () => {
    const id = await add('Send invoice #acme')
    const typed = parseEntry('[] Send invoice #acme every friday 9:00', now)!
    const from = await note(id)
    // A double click must not make two, or fail.
    await Promise.all([journal.editNote(id, typed, from), journal.editNote(id, typed, from)])
    expect(await journal.log('2026-12-28', '2026-12-28')).toEqual([])
    expect(await journal.tasks()).toMatchObject([{ text: 'Send invoice', project: 'acme' }])
    await complete(id)
    expect((await journal.tasks()).map(when)).toEqual(['2027-01-08 09:00'])
  })

  it('starts from the note as it is stored once its turn comes, with its date counted from when it was written', async () => {
    const id = await add('Send invoice')
    const from = await note(id)
    now = at(30, 9)
    await Promise.all([
      journal.editNote(id, parseEntry('Send invoice 313 #acme tomorrow 15:00', now)!, from),
      journal.makeTask(id),
    ])
    const [task, ...others] = await journal.tasks()
    expect(others).toEqual([])
    expect(task).toMatchObject({ id, text: 'Send invoice 313', project: 'acme' })
    expect(when(task)).toBe('2026-12-29 15:00')
    expect((await stored()).notes).toEqual([])
  })

  it('starts from what was typed when a note is edited into one', async () => {
    const id = await add('Send invoice')
    expect(await editNote(id, '[] Call Ana today')).toBe('saved')
    expect((await journal.tasks()).map((task) => [task.text, when(task)])).toEqual([
      ['Call Ana', '2026-12-28'],
    ])
    expect((await stored()).notes).toEqual([])
  })

  it.each<[string, (id: string) => Promise<unknown>]>([
    ['deleted', (id) => journal.remove('note', id)],
    [
      'made a task and changed',
      async (id) => {
        await journal.makeTask(id)
        await edit(id, 'Send invoice 313 tomorrow', 'Include the VAT number')
      },
    ],
  ])('does not make a task of a note that was just %s', async (_, change) => {
    const id = await add('Send invoice')
    const from = await note(id)
    await change(id)
    const before = await stored()
    expect(await journal.makeTask(id)).toBe(false)
    expect(await journal.editNote(id, parseEntry('[] Call Ana', now)!, from)).toBe('gone')
    expect(await journal.editNote(id, parseEntry('Call Ana', now)!, from)).toBe('gone')
    expect(await stored()).toEqual(before)
  })

  it('keeps a description, into the log as well', async () => {
    const id = await add('[] Send invoice')
    await edit(id, 'Send invoice', 'Ask Rui for the VAT number.')
    expect(await journal.tasks()).toMatchObject([{ details: 'Ask Rui for the VAT number.' }])
    await complete(id)
    expect(await journal.search('vat number')).toMatchObject([{ text: 'Send invoice' }])
  })

  describe('changed from an older version of it', () => {
    const DUE = { date: '2026-12-30', time: null, repeat: null }

    it.each<[string, Partial<TaskChange>, Partial<TaskChange>]>([
      ['words', { text: 'Send both invoices' }, { project: 'globex', details: 'New.', schedule: DUE }],
      ['project', { project: null }, { text: 'Send both invoices', details: null, schedule: DUE }],
      ['description', { details: null }, { text: 'Send both invoices', project: null, schedule: null }],
      ['date', { schedule: null }, { text: 'Send both invoices', project: 'globex', details: 'New.' }],
    ])('takes a change of its %s and keeps every other field as stored', async (_, change, since) => {
      const id = await add('[] Send invoice #acme today 15:00')
      await edit(id, 'Send invoice #acme today 15:00', 'Old.')
      const from = await task(id)
      await journal.editTask(id, since, from)
      expect(await journal.editTask(id, change, from)).toEqual({ saved: change, standing: await standing(id) })
      expect(await task(id)).toMatchObject({ ...since, ...change })
    })

    it.each<[string, Partial<TaskChange>, Partial<TaskChange>]>([
      ['words', { text: 'Send both invoices' }, { text: 'Send no invoice' }],
      ['project', { project: null }, { project: 'globex' }],
      ['description', { details: null }, { details: 'New.' }],
      ['date', { schedule: null }, { schedule: DUE }],
    ])('changes nothing when its %s was changed since, and says to what', async (_, change, since) => {
      const id = await add('[] Send invoice #acme today 15:00')
      await edit(id, 'Send invoice #acme today 15:00', 'Old.')
      const from = await task(id)
      await journal.editTask(id, since, from)
      const before = await stored()
      expect(await journal.editTask(id, { ...change }, from)).toEqual({ newer: since, standing: await standing(id) })
      expect(await stored()).toEqual(before)
    })

    it('takes a value that is stored already', async () => {
      const id = await add('[] Send invoice')
      const from = await task(id)
      await journal.editTask(id, { details: 'Ask Rui.' }, from)
      const change = { details: 'Ask Rui.', project: 'acme' }
      expect(await journal.editTask(id, change, from)).toEqual({ saved: change, standing: await standing(id) })
      expect(await task(id)).toMatchObject(change)
    })

    it('does not read a project into newer words when theirs is taken away', async () => {
      const id = await add('[] Fix login #acme')
      const from = await task(id)
      await journal.editTask(id, { text: '#42 Fix login' }, from)
      const newer = { text: '#42 Fix login', project: 'acme' }
      expect(await journal.editTask(id, { project: null }, from)).toEqual({ newer, standing: await standing(id) })
      expect(await task(id)).toMatchObject(newer)
      const change = { text: 'Fix login', project: null }
      expect(await journal.editTask(id, change, { ...from, ...newer })).toEqual({ saved: change, standing: await standing(id) })
      expect(await task(id)).toMatchObject(change)
    })

    it('says when a repeat is due once its day is already done', async () => {
      const id = await add('[] Water plants today every day')
      await complete(id)
      const { schedule } = parseTask('Water plants today 14:00 every day', now)!
      expect(schedule!.date).toBe('2026-12-28')
      const due = { ...schedule, date: '2026-12-29' }
      expect(await journal.editTask(id, { schedule }, await task(id))).toEqual({
        saved: { schedule: due },
        standing: { schedule: due, anchor: '2026-12-28', lastDone: '2026-12-28' },
      })
      expect((await task(id)).schedule).toEqual(due)
    })

    it.each<[string, (id: string) => Promise<unknown>]>([
      ['deleted', (id) => journal.remove('task', id)],
      ['completed', complete],
    ])('changes nothing once it is %s, and says so', async (outcome, change) => {
      const id = await add('[] Send invoice')
      const from = await task(id)
      await change(id)
      const before = await stored()
      expect(await journal.editTask(id, { details: 'Ask Rui.' }, from)).toBe(outcome)
      expect(await stored()).toEqual(before)
    })

    it('keeps the day a series is counted from, its open time round and what was done', async () => {
      const id = await add('[] Rent 2027-01-31 every month')
      const from = await task(id)
      now = new Date(2027, 0, 31, 9)
      await complete(id)
      const { tasks, ...rest } = await stored()
      const change = { project: 'home', details: 'By transfer.' }
      expect(await journal.editTask(id, change, from)).toEqual({ saved: change, standing: await standing(id) })
      expect(await stored()).toEqual({
        tasks: [{ ...tasks[0], description: 'Rent #home', details: 'By transfer.' }],
        ...rest,
      })
      expect(when(await task(id))).toBe('2027-02-28')
    })
  })

  it('ignores a reminder answered after the task moved on', async () => {
    const id = await add('[] Call Ana today 15:00')
    await edit(id, 'Call Ana tomorrow 15:00')
    expect(await journal.complete(id, '2026-12-28', '15:00')).toBe(false)
    expect(await journal.tasks()).toHaveLength(1)
  })

  it.each(['', ' today', ' today 15:00', ' 2026-12-20 09:00'])(
    'changes only the date when "Send invoice #acme%s" is put off to tomorrow',
    async (due) => {
      const id = await add('[] Send invoice #acme')
      await edit(id, `Send invoice #acme${due}`, 'Include reference 313')
      const { tasks, ...rest } = await stored()
      await journal.postpone(id)
      expect(await stored()).toEqual({ tasks: [{ ...tasks[0], scheduled_date: '2026-12-29' }], ...rest })
    },
  )

  it.each<[string, (id: string) => Promise<unknown>]>([
    ['deleted', (id) => journal.remove('task', id)],
    ['completed', complete],
    ['made repeating', (id) => edit(id, 'Send invoice today every day')],
    ['moved to a later day', (id) => edit(id, 'Send invoice 2026-12-31')],
  ])('does not put off a task that was just %s', async (_, change) => {
    const id = await add('[] Send invoice')
    await change(id)
    const before = await stored()
    await journal.postpone(id)
    expect(await stored()).toEqual(before)
  })

  it('puts a task off by what is stored, and the day it is, once its turn comes', async () => {
    const sent = await add('[] Send invoice')
    const called = await add('[] Call Ana today 15:00')
    const [before, other] = [await task(sent), await task(called)]
    now = at(28, 23, 59)
    const changes = [
      journal.editTask(sent, { ...before, ...parseTask('Send invoice 2026-12-31', now)! }, before),
      journal.postpone(sent),
      journal.editTask(called, { ...other, ...parseTask('Call Ana and Rui today 16:00', now)! }, other),
      journal.postpone(called),
    ]
    now = at(29, 0, 1)
    await Promise.all(changes)
    expect((await journal.tasks()).map((task) => [task.text, when(task)])).toEqual([
      ['Call Ana and Rui', '2026-12-30 16:00'],
      ['Send invoice', '2026-12-31'],
    ])
  })
})

describe('a task whose words start with an issue number', () => {
  it.each([
    ['#acme #42 Fix login', '#42 Fix login'],
    ['#acme #42', '#42'],
    ['#42: fix login #acme', '#42: fix login'],
  ])('keeps its project and its words, added as "%s"', async (line, text) => {
    const kept = { text, project: 'acme' }
    const id = await add(`[] ${line}`)
    const [task] = await journal.tasks()
    expect(task).toMatchObject(kept)

    await journal.editTask(id, { ...task, details: 'Ask Rui.' }, task)
    expect(await journal.tasks()).toMatchObject([{ ...kept, details: 'Ask Rui.' }])
    const [described] = await journal.tasks()
    const schedule = { date: '2026-12-29', time: null, repeat: null }
    await journal.editTask(id, { ...described, schedule }, described)
    expect(await journal.tasks()).toMatchObject([{ ...kept, schedule: { date: '2026-12-29' } }])

    await complete(id)
    const [done] = await journal.log('2026-12-28', '2026-12-28')
    expect(done).toMatchObject({ kind: 'task', ...kept })
    await journal.undo(done)
    expect(await journal.tasks()).toMatchObject([kept])
  })

  it('leaves both in the log when it repeats and is deleted', async () => {
    const id = await add('[] #acme #42 Fix login every day')
    await complete(id)
    await journal.remove('task', id)
    expect(await journal.log('2026-12-28', '2026-12-28')).toMatchObject([
      { kind: 'note', text: '#42 Fix login', project: 'acme' },
    ])
  })
})

it.each([
  ['Fix login #acme', 'Fix login', 'acme'],
  ['Fix login', 'Fix login', null],
  ['Close #42 for good #acme', 'Close #42 for good', 'acme'],
  ['#42: fix login #acme', '#42: fix login', 'acme'],
  // Which one was meant cannot be told any more.
  ['#42 Fix login #acme', 'Fix login #acme', '42'],
])('reads a task stored earlier as "%s", also after it is saved again', async (line, text, project) => {
  await database.write([
    {
      sql: 'INSERT INTO tasks (id, description, created_at) VALUES (?, ?, ?)',
      params: ['earlier', line, now.toISOString()],
    },
  ])
  const [task] = await journal.tasks()
  expect(task).toMatchObject({ text, project })
  await journal.editTask('earlier', { ...task, details: 'Ask Rui.' }, task)
  expect(await journal.tasks()).toMatchObject([{ text, project, details: 'Ask Rui.' }])
})

describe('repeating tasks', () => {
  it('comes round again when completed, and logs each time', async () => {
    const id = await add('[] Standup every weekday 11:00')
    await complete(id)
    expect((await journal.tasks()).map(when)).toEqual(['2026-12-29 11:00'])
    now = at(29, 11)
    await complete(id)
    expect((await journal.tasks()).map(when)).toEqual(['2026-12-30 11:00'])
    expect((await journal.log('2026-12-28', '2026-12-29')).map((item) => [item.day, item.undoable])).toEqual([
      ['2026-12-28', false],
      ['2026-12-29', true],
    ])
  })

  it('skips what was missed instead of piling it up', async () => {
    const id = await add('[] Water plants every day')
    now = new Date(2027, 0, 20, 9)
    await complete(id)
    expect((await journal.tasks()).map(when)).toEqual(['2027-01-21'])
  })

  it('completes once on a double click', async () => {
    const id = await add('[] Water plants every day')
    const [first, second] = await Promise.all([
      journal.complete(id, '2026-12-28', null),
      journal.complete(id, '2026-12-28', null),
    ])
    expect([first, second]).toEqual([true, false])
    expect((await journal.tasks()).map(when)).toEqual(['2026-12-29'])
  })

  it('undoes the latest completion', async () => {
    const id = await add('[] Standup every day 11:00')
    await complete(id)
    const [done] = await journal.log('2026-12-28', '2026-12-28')
    await journal.undo(done)
    expect((await journal.tasks()).map(when)).toEqual(['2026-12-28 11:00'])
    await complete(id)
    expect((await journal.tasks()).map(when)).toEqual(['2026-12-29 11:00'])
  })

  it('never reopens a day already done when it is edited', async () => {
    const id = await add('[] Standup every day 9:00')
    now = at(29, 9)
    await complete(id)
    await edit(id, 'Standup 2026-12-29 every day 15:00')
    expect((await journal.tasks()).map(when)).toEqual(['2026-12-30 15:00'])
    await complete(id)
  })

  it('stays on the 31st when only its time changes in a short month', async () => {
    const id = await add('[] Rent 2027-01-31 every month')
    now = new Date(2027, 0, 31, 9)
    await complete(id)
    expect((await journal.tasks()).map(when)).toEqual(['2027-02-28'])
    await edit(id, 'Rent 2027-02-28 10:00 every month')
    now = new Date(2027, 1, 28, 9)
    await complete(id)
    expect((await journal.tasks()).map(when)).toEqual(['2027-03-31 10:00'])
  })

  describe('undone after its next time round was replaced', () => {
    const open = async () =>
      (
        await database.select<{ scheduled_date: string }>(
          'SELECT scheduled_date FROM task_occurrences WHERE completed_at IS NULL',
          [],
        )
      ).map((one) => one.scheduled_date)

    it('stays done when Undo was asked for while the repeat was being stopped', async () => {
      const id = await add('[] Standup every day')
      await complete(id)
      const [done] = await journal.log('2026-12-28', '2026-12-28')
      expect(done.undoable).toBe(true)

      const { write } = database
      let letSave = () => {}
      const held = new Promise<void>((resolve) => (letSave = resolve))
      let saving = () => {}
      const started = new Promise<void>((resolve) => (saving = resolve))
      database.write = async (statements) => {
        database.write = write
        saving()
        await held
        await write(statements)
      }
      const saved = edit(id, 'Standup 2026-12-29')
      await started
      const undone = journal.undo(done)
      letSave()
      await Promise.all([saved, undone])

      expect(await journal.tasks()).toMatchObject([
        { schedule: { date: '2026-12-29', time: null, repeat: null } },
      ])
      expect(await journal.log('2026-12-28', '2026-12-28')).toMatchObject([
        { occurrence: done.occurrence, undoable: false },
      ])
      expect(await open()).toEqual([])
    })

    it.each<[string, (id: string) => Promise<unknown>, string[]]>([
      ['a new time', (id) => edit(id, 'Standup 2026-12-29 every day 15:00'), ['2026-12-29']],
      ['a new date', (id) => edit(id, 'Standup 2027-01-04 every day'), ['2027-01-04']],
      ['the next one done', complete, ['2026-12-30']],
      ['the task deleted', (id) => journal.remove('task', id), []],
    ])('leaves everything as it is after %s', async (_, change, left) => {
      const id = await add('[] Standup every day')
      await complete(id)
      const [done] = await journal.log('2026-12-28', '2026-12-28')
      await change(id)
      const before = await stored()
      await journal.undo(done)
      expect(await stored()).toEqual(before)
      expect(await open()).toEqual(left)
    })

    it('still reopens the latest one, and only that one', async () => {
      const id = await add('[] Standup every day')
      await complete(id)
      await edit(id, 'Standup 2026-12-29 every day 15:00')
      now = at(28, 11)
      await complete(id)
      const [first, second] = await journal.log('2026-12-28', '2026-12-28')
      await journal.undo(second)
      await journal.undo(first)
      expect((await journal.tasks()).map(when)).toEqual(['2026-12-29 15:00'])
      expect(await open()).toEqual(['2026-12-29'])
    })
  })

  it('leaves what was done in the log when it is deleted', async () => {
    const id = await add('[] Standup #acme every day')
    await complete(id)
    await journal.remove('task', id)
    expect(await journal.tasks()).toEqual([])
    expect(await journal.log('2026-12-28', '2026-12-28')).toMatchObject([
      { kind: 'note', text: 'Standup', project: 'acme', time: '10:00' },
    ])
  })
})

it('reminds only about times still to come', async () => {
  await add('[] Later today 15:00')
  await add('[] No time today')
  await add('[] Gone 2026-12-28 09:00')
  expect(remindersFor(await journal.tasks(), now)).toMatchObject([
    { text: 'Later', date: '2026-12-28', time: '15:00' },
  ])
})

it('searches words, projects and literal wildcards, newest first', async () => {
  await add('Fixed login #acme', '2026-12-01')
  now = at(28, 11)
  await complete(await add('[] Fix queue at 50% #beta'))
  const found = async (term: string) => (await journal.search(term)).map((item) => item.text)
  expect(await found('FIX')).toEqual(['Fix queue at 50%', 'Fixed login'])
  expect(await found('#acme')).toEqual(['Fixed login'])
  expect(await found('0%')).toEqual(['Fix queue at 50%'])
  expect(await journal.projects()).toEqual(['acme'])
})

it('copies days and a standup as Markdown', async () => {
  await add('Fixed login #acme', '2026-12-25')
  await add('Reviewed PR')
  await add('[] Send invoice')
  const day = await journal.log('2026-12-25', '2026-12-28')
  expect(logAsMarkdown(day, '2026-12-28')).toBe(
    '**Fri 25 Dec**\n- Fixed login (acme)\n\n**Mon 28 Dec**\n- Reviewed PR',
  )
  const done = await journal.log('2026-12-25', '2026-12-25')
  expect(standupAsMarkdown(done, await journal.tasks(), '2026-12-28')).toBe(
    '**Fri 25 Dec**\n- Fixed login (acme)\n\n**Today**\n- Send invoice',
  )
})
