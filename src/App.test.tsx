// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import type { Desktop, Message } from './desktop'
import { dayOf, shiftDay } from './journal/days'
import { parseEntry, parseTask } from './journal/entry'
import { createJournal, type Journal, type TaskChange } from './journal/journal'
import { formatSchedule } from './journal/schedule'
import { openTestDatabase } from './journal/testing/database'

const today = dayOf(new Date())
let journal: Journal
let desktop: { [Name in keyof Desktop]: ReturnType<typeof vi.fn<Desktop[Name]>> }
let send: (message: Message) => void

// jsdom has no layout to scroll. Newer browsers answer with a promise.
Element.prototype.scrollIntoView = () => Promise.resolve()

beforeEach(() => {
  journal = createJournal(openTestDatabase())
  desktop = {
    onMessage: vi.fn((handle) => {
      send = (message) => act(() => handle(message))
      return () => {}
    }),
    hideWindow: vi.fn(async () => {}),
    startDictation: vi.fn(async () => true),
    stopDictation: vi.fn(async () => {}),
    copy: vi.fn(async () => {}),
    syncReminders: vi.fn(async () => true),
    backUp: vi.fn(async () => {}),
    checkForUpdate: vi.fn(async () => null),
    installUpdate: vi.fn(async () => {}),
  }
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const open = () => render(<App journal={journal} desktop={desktop} />)
const entryLine = () => screen.getByRole('textbox', { name: 'New entry' })
const section = (title: string) => within(screen.getByRole('heading', { name: title }).parentElement!)
/** Lets time pass in steps, so that React keeps up with it. */
async function pass(ms: number) {
  for (let passed = 0; passed < ms; passed += 100) await act(() => vi.advanceTimersByTimeAsync(100))
}
const add = (line: string, day = today) => journal.add(parseEntry(line, new Date())!, day)
/** Changes a task apart from what is on screen, which stays as it was read. */
const changeTask = async (id: string, fields: Partial<TaskChange>) => {
  const task = (await journal.tasks()).find((task) => task.id === id)!
  return journal.editTask(id, { ...task, ...fields }, task)
}

it('adds a note to the log and a task to what there is to do', async () => {
  open()
  await userEvent.type(entryLine(), 'Fixed login #acme{Enter}')
  expect(await section('Done').findByText('Fixed login')).toBeTruthy()

  await userEvent.type(entryLine(), '[[] Send invoice{Enter}')
  expect(await section('To do').findByText('Send invoice')).toBeTruthy()
  expect((entryLine() as HTMLInputElement).value).toBe('')
})

it('says how it understood a task before saving it', async () => {
  open()
  await userEvent.type(entryLine(), '[[] Fatura amanhã às 15h')
  expect(screen.getByText('Tomorrow 15:00')).toBeTruthy()
})

it('moves a task to the log when it is ticked off, and back', async () => {
  await add('[] Send invoice')
  open()
  await userEvent.click(await screen.findByRole('checkbox', { name: 'Complete Send invoice' }))
  await userEvent.click(await section('Done').findByRole('checkbox', { name: 'Put Send invoice back to do' }))
  expect(await section('To do').findByText('Send invoice')).toBeTruthy()
})

it('keeps later work out of the way until asked', async () => {
  await add('[] Plan 2027 in 3 days')
  open()
  const later = await screen.findByRole('button', { name: 'Later (1)' })
  expect(screen.queryByText('Plan 2027')).toBeNull()
  await userEvent.click(later)
  expect(screen.getByText('Plan 2027')).toBeTruthy()
})

const field = (name: string) => screen.getByLabelText(name)
const set = (name: string, value: string) => fireEvent.change(field(name), { target: { value } })
const save = () => userEvent.click(screen.getByRole('button', { name: 'Save' }))

it('edits everything about a task', async () => {
  await add('[] Send invoice')
  open()
  await userEvent.click(await screen.findByRole('button', { name: 'Send invoice' }))
  await userEvent.type(field('Task'), ' #acme')
  await userEvent.type(field('Description'), 'Ask Rui first.{Enter}Then send.')
  await userEvent.click(screen.getByRole('button', { name: 'Add date' }))
  set('Date', '2030-01-07') // a Monday
  await userEvent.click(screen.getByRole('button', { name: 'Add time' }))
  set('Time', '09:30')
  await userEvent.selectOptions(field('Repeat'), 'Weekly')
  await userEvent.click(screen.getByRole('button', { name: 'Thursday' }))
  expect(screen.getByText('Mon 7 Jan 2030 09:30, every mon, thu')).toBeTruthy()
  await save()

  await waitFor(() => expect(screen.queryByRole('form')).toBeNull())
  expect(await journal.tasks()).toMatchObject([
    {
      text: 'Send invoice',
      project: 'acme',
      details: 'Ask Rui first.\nThen send.',
      schedule: {
        date: '2030-01-07',
        time: '09:30',
        repeat: { unit: 'week', interval: 1, weekdays: [1, 4] },
      },
    },
  ])
})

it('opens a task from its date, and can take the date away', async () => {
  await add('[] Standup today 23:59 every day')
  open()
  await userEvent.click(await screen.findByText('Today 23:59, every day'))
  await userEvent.click(screen.getByRole('button', { name: 'No date' }))
  await save()
  await waitFor(async () => expect(await journal.tasks()).toMatchObject([{ text: 'Standup', schedule: null }]))
})

it.each([
  ['a day already done', `${today} every day`, today, 'Tomorrow, every day', shiftDay(today, 1)],
  [
    'a day before one already done',
    '2030-01-07 every mon, thu', // a Monday
    '2030-01-06',
    'Thu 10 Jan 2030, every mon, thu',
    '2030-01-10',
  ],
  ['a month end already done', '2030-01-31 every month', '2030-01-31', 'Thu 28 Feb 2030, every month', '2030-02-28'],
])('says when a repeating task is due next, if asked for %s', async (_, schedule, asked, said, saved) => {
  const id = await add(`[] Review ${schedule}`)
  await journal.complete(id, schedule.slice(0, 10), null)
  open()
  await userEvent.click(await screen.findByRole('button', { name: 'Later (1)' }))
  await userEvent.click(screen.getByRole('button', { name: /^Review/ }))
  set('Date', asked)
  expect(within(screen.getByRole('form')).getByRole('status').textContent).toBe(said)
  await save()
  await waitFor(() => expect(screen.queryByRole('form')).toBeNull())
  expect(await journal.tasks()).toMatchObject([{ schedule: { date: saved } }])
})

/** Opens a task done today, whose project another one starts with. */
async function openReview() {
  await add('Kept #acme')
  const id = await add('[] Review every day #ac')
  await journal.complete(id, today, null)
  open()
  await userEvent.click(await screen.findByRole('button', { name: 'Later (1)' }))
  await userEvent.click(screen.getByRole('button', { name: /^Review/ }))
  return within(screen.getByRole('form')).getByRole('status')
}

it('says when a repeating task is due next though its project could be finished', async () => {
  const said = await openReview()
  await userEvent.click(field('Date'))
  set('Date', today)
  expect(document.activeElement).toBe(field('Date'))
  expect(within(said).getByText('Tomorrow, every day')).toBeTruthy()
  await save()
  await waitFor(() => expect(screen.queryByRole('form')).toBeNull())
  expect(await journal.tasks()).toMatchObject([{ project: 'ac', schedule: { date: shiftDay(today, 1) } }])
  expect(section('Done').getByText('Review')).toBeTruthy()
})

it('says when a task is due while Tab finishes its project', async () => {
  const said = await openReview()
  expect(document.activeElement).toBe(field('Task'))
  expect(said.textContent).toBe('Tomorrow, every day · Tab for #acme')
  await userEvent.tab()
  expect(document.activeElement).toBe(field('Task'))
  expect((field('Task') as HTMLInputElement).value).toBe('Review #acme ')
  expect(said.textContent).toBe('Tomorrow, every day')
  await save()
  await waitFor(async () => expect(await journal.tasks()).toMatchObject([{ project: 'acme' }]))
})

it('says a stopped task starts again after the last day it was done', async () => {
  const id = await add('[] Review every day')
  await journal.complete(id, today, null)
  await changeTask(id, parseTask('Review today', new Date())!)
  open()
  await userEvent.click(await section('To do').findByRole('button', { name: /^Review/ }))
  await userEvent.selectOptions(field('Repeat'), 'Daily')
  expect(screen.getByText('Tomorrow, every day')).toBeTruthy()
  await save()
  await waitFor(() => expect(screen.queryByRole('form')).toBeNull())
  expect(await journal.tasks()).toMatchObject([{ schedule: { date: shiftDay(today, 1) } }])
})

it('keeps a task on the 31st when its time is changed in a short month', async () => {
  const id = await add('[] Rent 2030-01-31 every month')
  await journal.complete(id, '2030-01-31', null)
  open()
  await userEvent.click(await screen.findByRole('button', { name: 'Later (1)' }))
  await userEvent.click(screen.getByRole('button', { name: /^Rent/ }))
  await userEvent.click(screen.getByRole('button', { name: 'Add time' }))
  expect(screen.getByText('Thu 28 Feb 2030 09:00, every month')).toBeTruthy()
  await save()
  await waitFor(() => expect(screen.queryByRole('form')).toBeNull())
  expect(await journal.complete(id, '2030-02-28', '09:00')).toBe(true)
  expect(await journal.tasks()).toMatchObject([{ schedule: { date: '2030-03-31', time: '09:00' } }])
})

it('moves a weekly task along with its date', async () => {
  await add('[] Review 2030-01-07 every monday')
  open()
  await userEvent.click(await screen.findByRole('button', { name: 'Later (1)' }))
  await userEvent.click(screen.getByRole('button', { name: /^Review/ }))
  set('Date', '2030-01-09')
  expect(screen.getByText('Wed 9 Jan 2030, every wed')).toBeTruthy()
})

it('forgets an edit on Escape, without putting the window away', async () => {
  await add('[] Send invoice')
  open()
  await userEvent.click(await screen.findByRole('button', { name: 'Send invoice' }))
  await userEvent.type(field('Description'), 'Never mind{Escape}')
  expect(screen.queryByText('Never mind')).toBeNull()
  expect(desktop.hideWindow).not.toHaveBeenCalled()
})

it('keeps an edit open when it could not be saved', async () => {
  await add('[] Send invoice')
  journal.editTask = () => Promise.reject(new Error('disk full'))
  open()
  await userEvent.click(await screen.findByRole('button', { name: 'Send invoice' }))
  await userEvent.type(field('Description'), 'Long thoughts')
  await save()
  expect(await screen.findByText('That did not work: disk full')).toBeTruthy()
  expect((field('Description') as HTMLTextAreaElement).value).toBe('Long thoughts')
})

it('leaves a description being written alone when the window comes back', async () => {
  await add('[] Send invoice')
  open()
  await userEvent.click(await screen.findByRole('button', { name: 'Send invoice' }))
  await userEvent.click(field('Description'))
  act(() => void window.dispatchEvent(new Event('focus')))
  expect(document.activeElement).toBe(field('Description'))
})

it('keeps the description of a task moved to tomorrow', async () => {
  const id = await add('[] Send invoice')
  await changeTask(id, { details: 'Ask Rui.' })
  open()
  await userEvent.click(await screen.findByRole('button', { name: 'Move Send invoice to tomorrow' }))
  await waitFor(async () =>
    expect(await journal.tasks()).toMatchObject([
      { details: 'Ask Rui.', schedule: { date: shiftDay(today, 1) } },
    ]),
  )
})

it('makes a task of a note logged by mistake', async () => {
  await add('Send invoice tomorrow 15:00 #acme')
  open()
  await userEvent.click(
    await screen.findByRole('button', { name: 'Make Send invoice tomorrow 15:00 a task' }),
  )
  expect(await screen.findByText('Now a task.')).toBeTruthy()
  // In sight, though it is for later.
  expect(screen.getByText('Tomorrow 15:00')).toBeTruthy()
  expect(await journal.log(today, today)).toEqual([])
  expect(await journal.tasks()).toMatchObject([
    { text: 'Send invoice', project: 'acme', schedule: { date: shiftDay(today, 1), time: '15:00' } },
  ])
})

it('makes a task of a note once its line starts with []', async () => {
  await add('Send invoice')
  open()
  await userEvent.click(await screen.findByRole('button', { name: 'Send invoice' }))
  const line = screen.getByRole('textbox', { name: 'Edit Send invoice' })
  await userEvent.clear(line)
  await userEvent.type(line, '[[] Send invoice{Enter}')
  expect(await section('To do').findByText('Send invoice')).toBeTruthy()
  expect(await journal.log(today, today)).toEqual([])
})

it('edits a note as its line', async () => {
  await add('Fixed logn')
  open()
  await userEvent.click(await screen.findByRole('button', { name: 'Fixed logn' }))
  const line = screen.getByRole('textbox', { name: 'Edit Fixed logn' })
  await userEvent.clear(line)
  await userEvent.type(line, 'Fixed login #acme{Enter}')
  expect(await section('Done').findByRole('button', { name: /^Fixed login/ })).toBeTruthy()
})

it('keeps the project of a task that starts with an issue number when only its description changes', async () => {
  await add('[] #acme #42 Fix login')
  open()
  await userEvent.click(await screen.findByRole('button', { name: /^#42 Fix login/ }))
  expect((field('Task') as HTMLInputElement).value).toBe('#acme #42 Fix login')
  await userEvent.type(field('Description'), 'Ask Rui.')
  await save()
  await waitFor(async () =>
    expect(await journal.tasks()).toMatchObject([
      { text: '#42 Fix login', project: 'acme', details: 'Ask Rui.' },
    ]),
  )
})

it('keeps the project of a note that starts with an issue number when its words change', async () => {
  await add('#acme #42 Fixed logn')
  open()
  await userEvent.click(await screen.findByRole('button', { name: /^#42 Fixed logn/ }))
  await userEvent.type(screen.getByRole('textbox', { name: 'Edit #42 Fixed logn' }), ' again{Enter}')
  await waitFor(async () =>
    expect(await journal.log(today, today)).toMatchObject([{ text: '#42 Fixed logn again', project: 'acme' }]),
  )
})

it('makes a task of a note that starts with an issue number, under the same project', async () => {
  await add('#acme #42 Fix login')
  open()
  await userEvent.click(await screen.findByRole('button', { name: 'Make #42 Fix login a task' }))
  await waitFor(async () =>
    expect(await journal.tasks()).toMatchObject([{ text: '#42 Fix login', project: 'acme' }]),
  )
})

it('asks before deleting', async () => {
  await add('Mistake')
  open()
  await userEvent.click(await screen.findByRole('button', { name: 'Delete Mistake' }))
  expect(await journal.log(today, today)).toHaveLength(1)
  await userEvent.click(screen.getByRole('button', { name: 'Delete?' }))
  await waitFor(() => expect(screen.queryByText('Mistake')).toBeNull())
})

it('deletes though WebKit takes focus from a pressed button', async () => {
  await add('Mistake')
  open()
  await userEvent.click(await screen.findByRole('button', { name: 'Delete Mistake' }))
  const confirm = screen.getByRole('button', { name: 'Delete?' })
  if (fireEvent.mouseDown(confirm)) act(() => confirm.blur())
  fireEvent.click(confirm)
  await waitFor(() => expect(screen.queryByText('Mistake')).toBeNull())
})

it('adds to the day on screen', async () => {
  const yesterday = shiftDay(today, -1)
  open()
  await userEvent.click(screen.getByRole('button', { name: 'Previous day' }))
  expect(screen.queryByRole('heading', { name: 'To do' })).toBeNull()
  await userEvent.type(entryLine(), 'Forgot this{Enter}')
  expect(await section('Done').findByText('Forgot this')).toBeTruthy()
  expect(await journal.log(yesterday, yesterday)).toHaveLength(1)
})

it('finds things and goes to their day', async () => {
  await add('Fixed login', shiftDay(today, -40))
  open()
  await userEvent.type(screen.getByRole('searchbox'), 'login')
  await userEvent.click(await screen.findByRole('button', { name: /Fixed login/ }))
  expect(await section('Done').findByText('Fixed login')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Go to today' })).toBeTruthy()
})

it('finds a task by its line, project and description, and by nothing it lacks', async () => {
  await add('[] Pay rent')
  await add('[] Read issue #12 again')
  const untagged = await add('[] Fix null pointer')
  await changeTask(untagged, { details: 'Ask Rui.' })
  const tagged = await add('[] Send invoice')
  await changeTask(tagged, { project: 'acme', details: 'Null VAT.' })
  open()
  await screen.findByText('Pay rent')
  const found = (term: string) => {
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: term } })
    return screen
      .queryAllByRole('checkbox')
      .map((box) => box.getAttribute('aria-label')!.replace('Complete ', ''))
      .sort()
  }
  expect(found('#')).toEqual(['Read issue #12 again', 'Send invoice'])
  expect(found('null')).toEqual(['Fix null pointer', 'Send invoice'])
  expect(found('#null')).toEqual([])
  expect(found('RENT')).toEqual(['Pay rent'])
  expect(found('#Acme')).toEqual(['Send invoice'])
  expect(found('invoice #acme null vat')).toEqual(['Send invoice'])
  expect(found('ask rui')).toEqual(['Fix null pointer'])
  expect(found('pointer ask')).toEqual([])
})

it('copies a standup', async () => {
  await add('Fixed login', shiftDay(today, -1))
  await add('[] Send invoice')
  await add('[] Not yet in 5 days')
  open()
  await userEvent.click(screen.getByRole('button', { name: 'Standup' }))
  await screen.findByText('Copied your standup.')
  expect(desktop.copy).toHaveBeenCalledWith('**Yesterday**\n- Fixed login\n\n**Today**\n- Send invoice')
})

it('puts the window away on Escape, once there is nothing to cancel', async () => {
  open()
  await userEvent.type(entryLine(), 'Half a thou{Escape}')
  expect((entryLine() as HTMLInputElement).value).toBe('')
  expect(desktop.hideWindow).not.toHaveBeenCalled()
  await userEvent.keyboard('{Escape}')
  expect(desktop.hideWindow).toHaveBeenCalled()
})

it('says when a change could not be saved', async () => {
  journal.add = () => Promise.reject(new Error('disk full'))
  open()
  await userEvent.type(entryLine(), 'Lost?{Enter}')
  expect(await screen.findByText('That did not work: disk full')).toBeTruthy()
  expect((entryLine() as HTMLInputElement).value).toBe('Lost?')
})

it('completes a task from its reminder', async () => {
  const id = await add(`[] Call Ana ${shiftDay(today, 1)} 15:00`)
  open()
  await waitFor(() =>
    expect(desktop.syncReminders).toHaveBeenLastCalledWith([
      { id, text: 'Call Ana', date: shiftDay(today, 1), time: '15:00' },
    ]),
  )
  send({ kind: 'complete', id, date: shiftDay(today, 1), time: '15:00' })
  expect(await section('Done').findByText('Call Ana')).toBeTruthy()
  expect(desktop.syncReminders).toHaveBeenLastCalledWith([])
})

it('saves a spoken entry once the talking stops, then goes away', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  open()
  send({ kind: 'speak' })
  await pass(100)
  expect(desktop.startDictation).toHaveBeenCalled()
  expect(document.activeElement).toBe(entryLine())

  await user.keyboard('Tarefa enviar fatura')
  await pass(1500)
  await user.keyboard(' hoje às 23h59.')
  expect(await journal.tasks()).toEqual([])

  await pass(3000)
  expect(await journal.tasks()).toMatchObject([
    { text: 'Enviar fatura', schedule: { date: today, time: '23:59' } },
  ])
  await pass(2500)
  expect(desktop.hideWindow).toHaveBeenCalled()
})

it('starts Dictation only once macOS can see the focused field', async () => {
  const frames: FrameRequestCallback[] = []
  const nextFrame = () => act(async () => frames.splice(0).forEach((run) => run(0)))
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((run) => frames.push(run))
  open()
  await userEvent.click(screen.getByRole('button', { name: 'Speak an entry' }))
  expect(document.activeElement).toBe(entryLine())
  await nextFrame()
  expect(desktop.startDictation).not.toHaveBeenCalled()
  await nextFrame()
  expect(desktop.startDictation).toHaveBeenCalledOnce()
})

it('stays when it is spoken to from its own window', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  open()
  await user.click(screen.getByRole('button', { name: 'Speak an entry' }))
  await user.keyboard('Tarefa rever o contrato amanhã')
  await pass(8000)
  // In sight, though it is for later.
  expect(screen.getByText('Rever o contrato')).toBeTruthy()
  expect(desktop.hideWindow).not.toHaveBeenCalled()
})

it('clears the line though Dictation holds on to its words until it is stopped', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  open()
  const line = entryLine() as HTMLInputElement
  const dictate = (value: string) => fireEvent.change(line, { target: { value } })
  let dictating = false
  desktop.startDictation.mockImplementation(async () => (dictating = true))
  desktop.stopDictation.mockImplementation(async () => {
    dictating = false
    setTimeout(() => dictate('Corrigi o login.'), 200)
  })
  send({ kind: 'speak' })
  await pass(100)
  dictate('corrigi o login')
  for (let passed = 0; passed < 5000; passed += 100) {
    await pass(100)
    if (dictating && line.value === '') dictate('corrigi o login')
  }
  expect(await journal.log(today, today)).toMatchObject([{ text: 'Corrigi o login' }])
  expect(line.value).toBe('')
})

it('saves right away when the microphone is pressed again', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  open()
  const microphone = screen.getByRole('button', { name: 'Speak an entry' })
  fireEvent.click(microphone)
  await pass(100)
  fireEvent.change(entryLine(), { target: { value: 'Corrigi o login' } })
  fireEvent.click(microphone)
  await pass(600)
  expect(desktop.startDictation).toHaveBeenCalledOnce()
  expect(desktop.stopDictation).toHaveBeenCalledOnce()
  expect(await journal.log(today, today)).toHaveLength(1)
})

it('forgets a spoken entry on Escape', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  open()
  send({ kind: 'speak' })
  await user.keyboard('Não era isto{Escape}')
  await pass(10_000)
  expect(await journal.log(today, today)).toEqual([])
})

/** What Dictation writes: the field changes though no key was pressed. */
const dictate = (value: string) => fireEvent.change(entryLine(), { target: { value } })
const lineSays = () => (entryLine() as HTMLInputElement).value
const microphone = () => screen.getByRole('button', { name: 'Speak an entry' })
const logged = async () => (await journal.log(today, today)).map((item) => item.text).sort()

/** Opens the app with a line being typed, and time that only moves with `pass`. */
async function openWithDraft(draft: string) {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  open()
  if (draft !== '') await user.type(entryLine(), draft)
  return user
}

const waysToSpeak: [string, () => void][] = [
  ['the microphone', () => void fireEvent.click(microphone())],
  ['the hotkey', () => send({ kind: 'speak' })],
]

it.each(waysToSpeak)('gives the draft back when speaking from %s is cancelled', async (_, speak) => {
  const user = await openWithDraft('Half a thought #ac')
  speak()
  await pass(100)
  expect(lineSays()).toBe('')
  dictate('não era isto')
  await user.keyboard('{Escape}')
  await pass(200)
  dictate('Não era isto.')
  await pass(10_000)
  expect(lineSays()).toBe('Half a thought #ac')
  expect(await logged()).toEqual([])
  expect(desktop.hideWindow).not.toHaveBeenCalled()

  await user.keyboard('me{Enter}')
  await pass(100)
  expect(await logged()).toEqual(['Half a thought'])
})

it('saves every line typed after a cancelled one, once', async () => {
  const user = await openWithDraft('')
  send({ kind: 'speak' })
  await pass(100)
  dictate('não era isto')
  await user.keyboard('{Escape}')
  await pass(1000)
  await user.keyboard('First{Enter}')
  await pass(100)
  await user.keyboard('Second{Enter}')
  await pass(100)
  expect(await logged()).toEqual(['First', 'Second'])
  expect(desktop.startDictation).toHaveBeenCalledOnce()
})

it('keeps what is typed right after cancelling, whatever Dictation still writes', async () => {
  const user = await openWithDraft('')
  send({ kind: 'speak' })
  await pass(100)
  dictate('não era isto')
  await user.keyboard('{Escape}')
  await user.keyboard('First{Enter}')
  dictate('Não era isto.')
  await user.keyboard('Sec')
  dictate('Não era isto.')
  await user.keyboard('ond')
  await pass(1000)
  expect(lineSays()).toBe('Second')
  expect(await logged()).toEqual(['First'])
})

/** Speaks over a draft and cancels it, with Dictation's late words still to come. */
async function cancelSpeaking(speak: () => void, draft = 'Remember to send the invoice') {
  const user = await openWithDraft(draft)
  speak()
  await pass(100)
  dictate('cancel this')
  await user.keyboard('{Escape}')
  await pass(100)
  expect(lineSays()).toBe(draft)
  return user
}

it.each(
  waysToSpeak.flatMap(([way, speak]) =>
    ['Shift', 'Control', 'Alt', 'Meta'].map((key) => [key, way, speak] as const),
  ),
)('keeps late words out of the draft while %s is held, after %s', async (key, _, speak) => {
  const user = await cancelSpeaking(speak)
  await user.keyboard(`{${key}>}`)
  dictate('Cancel this.')
  expect(lineSays()).toBe('Remember to send the invoice')
  await user.keyboard(`{/${key}}`)
  await pass(600)
  expect(lineSays()).toBe('Remember to send the invoice')
  expect(await logged()).toEqual([])

  await user.keyboard('{Enter}')
  await pass(100)
  await user.keyboard('Second{Enter}')
  await pass(100)
  expect(await logged()).toEqual(['Remember to send the invoice', 'Second'])
})

it.each(['{Meta>}a', '{Meta>}c', '{Control>}e'])('keeps late words out after %s, which types nothing', async (keys) => {
  const user = await cancelSpeaking(() => send({ kind: 'speak' }))
  await user.keyboard(keys.replace(/(.)$/, '{$1>}'))
  dictate('Cancel this.')
  await pass(600)
  expect(lineSays()).toBe('Remember to send the invoice')
})

it('keeps late words out while the keys of the hotkey are still held', async () => {
  const user = await openWithDraft('Half a thought')
  await user.keyboard('{Control>}{Alt>}')
  send({ kind: 'speak' })
  await pass(100)
  dictate('cancel this')
  await user.keyboard('{Escape}')
  dictate('Cancel this.')
  await user.keyboard('{/Alt}')
  dictate('Cancel this.')
  await user.keyboard('{/Control}{Shift>}')
  dictate('Cancel this.')
  await user.keyboard('{/Shift}')
  await pass(600)
  expect(lineSays()).toBe('Half a thought')
})

/** Presses a key that leaves the line saying this, and holds it. */
function hold(key: string, value: string, modifiers = {}) {
  fireEvent.keyDown(entryLine(), { key, ...modifiers })
  fireEvent.input(entryLine(), { target: { value } })
}
const letGo = (key: string) => fireEvent.keyUp(entryLine(), { key })

it.each(waysToSpeak)('takes a capital typed right after cancelling, and no late words with it, after %s', async (_, speak) => {
  const user = await cancelSpeaking(speak, 'Call ')
  await user.keyboard('{Shift>}')
  hold('M', 'Call M')
  expect(lineSays()).toBe('Call M')
  // Both keys are still down, but this is not what they typed.
  dictate('Cancel this.')
  expect(lineSays()).toBe('Call M')
  letGo('M')
  dictate('Cancel this.')
  await user.keyboard('{/Shift}aria{Enter}')
  dictate('Cancel this.')
  await pass(600)
  expect(await logged()).toEqual(['Call Maria'])
  expect(lineSays()).toBe('')

  await user.keyboard('Second{Enter}')
  await pass(100)
  expect(await logged()).toEqual(['Call Maria', 'Second'])
})

it('takes every other edit made right after cancelling', async () => {
  const user = await cancelSpeaking(() => send({ kind: 'speak' }), 'Cost')
  await user.keyboard('{Backspace}')
  expect(lineSays()).toBe('Cos')
  await user.keyboard('{Alt>}')
  hold('€', 'Cos€')
  letGo('€')
  await user.keyboard('{/Alt}')
  expect(lineSays()).toBe('Cos€')
  // Shift let go before the letter it was pressed for.
  await user.keyboard('{Shift>}')
  hold('A', 'Cos€A')
  await user.keyboard('{/Shift}')
  dictate('Cancel this.')
  letGo('a')
  expect(lineSays()).toBe('Cos€A')
  // macOS does not tell when a key pressed with Command is let go.
  await user.keyboard('{Meta>}')
  hold('v', 'Cos€A pasted', { metaKey: true })
  dictate('Cancel this.')
  expect(lineSays()).toBe('Cos€A pasted')
  await user.keyboard('{/Meta}')
  dictate('Cancel this.')
  await user.keyboard('{Enter}')
  await pass(600)
  expect(await logged()).toEqual(['Cos€A pasted'])
})

/** What a key that composes writes, and what an input method could write with no key. */
const compose = (value: string, data: string) =>
  fireEvent.input(entryLine(), { target: { value }, isComposing: true, data })
/** Dictation composes too, a letter at a time. */
function composeWords(line: string, words: string) {
  fireEvent.compositionStart(entryLine())
  for (let end = 1; end <= words.length; end++) compose(line + words.slice(0, end), words.slice(0, end))
}
/** WebKit's code for a key that an input method took. */
const composingKey = () => fireEvent.keyDown(entryLine(), { key: '~', keyCode: 229 })

it.each([
  ['after', (write: () => void) => (write(), composingKey(), letGo('~'))],
  ['before', (write: () => void) => (composingKey(), write(), letGo('~'))],
])('takes an accent typed right after cancelling, its key told %s its text', async (_, press) => {
  const user = await cancelSpeaking(() => send({ kind: 'speak' }), 'Cart')
  fireEvent.compositionStart(entryLine())
  press(() => compose('Cart~', '~'))
  await pass(100)
  expect(lineSays()).toBe('Cart~')
  press(() => {
    compose('Cart', '')
    compose('Cartã', 'ã')
  })
  await pass(100)
  expect(lineSays()).toBe('Cartã')
  // Its key says nothing about what comes next, even while held.
  composingKey()
  dictate('Cancel this.')
  expect(lineSays()).toBe('Cartã')
  fireEvent.compositionEnd(entryLine())
  composeWords('Cartã', 'Cancel')
  expect(lineSays()).toBe('Cartã')
  await user.keyboard('o{Enter}')
  await pass(600)
  expect(await logged()).toEqual(['Cartão'])
})

// The last two are how the Brazilian and US International layouts write ´ and ¨.
it.each(['´', '`', '^', '~', '¨', 'ˆ', '˜', "'", '"'])('takes an accent composed from %s right after cancelling', async (mark) => {
  await cancelSpeaking(() => send({ kind: 'speak' }), 'Half a thought')
  fireEvent.compositionStart(entryLine())
  compose(`Half a thought${mark}`, mark)
  compose('Half a thoughté', 'é')
  await pass(600)
  expect(lineSays()).toBe('Half a thoughté')
})

it.each(['Cancel this.', 'É.'])('refuses "%s" that comes composed, though the next key looks composed too', async (late) => {
  await cancelSpeaking(() => send({ kind: 'speak' }), 'Half a thought')
  composeWords('Half a thought', late)
  composingKey()
  await pass(600)
  expect(lineSays()).toBe('Half a thought')
})

it('does not lose the draft to a second Escape', async () => {
  const user = await openWithDraft('Half a thought')
  send({ kind: 'speak' })
  await pass(100)
  await user.keyboard('{Escape}{Escape}')
  await pass(1000)
  expect(lineSays()).toBe('Half a thought')
  expect(desktop.hideWindow).not.toHaveBeenCalled()
})

it('never starts Dictation for a session cancelled before it could', async () => {
  const frames: FrameRequestCallback[] = []
  const nextFrame = () => act(async () => frames.splice(0).forEach((run) => run(0)))
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((run) => frames.push(run))
  open()
  await userEvent.click(microphone())
  await userEvent.keyboard('{Escape}')
  await nextFrame()
  await nextFrame()
  expect(desktop.startDictation).not.toHaveBeenCalled()
})

it('gives the draft back once a spoken entry is saved, then goes away', async () => {
  await openWithDraft('Half a thought')
  send({ kind: 'speak' })
  await pass(100)
  dictate('Corrigi o login')
  await pass(3200)
  expect(await logged()).toEqual(['Corrigi o login'])
  expect(lineSays()).toBe('Half a thought')
  await pass(2500)
  expect(desktop.hideWindow).toHaveBeenCalledOnce()
  expect(await logged()).toEqual(['Corrigi o login'])
})

it('gives the draft back when Speak is pressed again to stop', async () => {
  await openWithDraft('Half a thought')
  send({ kind: 'speak' })
  await pass(100)
  dictate('Corrigi o login')
  send({ kind: 'speak' })
  await pass(600)
  expect(desktop.startDictation).toHaveBeenCalledOnce()
  expect(desktop.stopDictation).toHaveBeenCalledOnce()
  expect(await logged()).toEqual(['Corrigi o login'])
  expect(lineSays()).toBe('Half a thought')
})

it('gives the draft back when nobody speaks', async () => {
  await openWithDraft('Half a thought')
  send({ kind: 'speak' })
  await pass(19_000)
  expect(desktop.stopDictation).not.toHaveBeenCalled()
  await pass(2000)
  expect(desktop.stopDictation).toHaveBeenCalledOnce()
  expect(lineSays()).toBe('Half a thought')
  expect(await logged()).toEqual([])
})

it.each<[string, () => Promise<boolean>]>([
  ['macOS has none', async () => false],
  ['asking for it fails', () => Promise.reject(new Error('no answer'))],
])('goes back to typing when Dictation does not start because %s', async (_, start) => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  desktop.startDictation.mockImplementation(start)
  const user = await openWithDraft('[[] Half a thought')
  send({ kind: 'speak' })
  await pass(100)
  expect(screen.getByText(/Dictation did not start/)).toBeTruthy()
  expect(lineSays()).toBe('[] Half a thought')
  // Nothing saves by itself: this is typing again.
  await pass(25_000)
  expect(await journal.tasks()).toEqual([])

  await user.keyboard(' more{Enter}')
  await pass(100)
  expect(await journal.tasks()).toMatchObject([{ text: 'Half a thought more' }])
  expect(screen.queryByText(/Dictation did not start/)).toBeNull()
})

it('leaves alone what is typed before Dictation says it did not start', async () => {
  let answer: (started: boolean) => void
  desktop.startDictation.mockImplementation(() => new Promise((resolve) => (answer = resolve)))
  const user = await openWithDraft('Half a thought')
  send({ kind: 'speak' })
  await pass(100)
  await user.keyboard('Newer')
  answer!(false)
  await pass(5000)
  expect(lineSays()).toBe('Newer')
  await user.keyboard('{Enter}')
  await pass(100)
  expect(await logged()).toEqual(['Newer'])
  expect(lineSays()).toBe('Half a thought')
})

it('ignores a failed start of a session that is already over', async () => {
  let answer: (started: boolean) => void
  desktop.startDictation.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
  const user = await openWithDraft('Half a thought')
  send({ kind: 'speak' })
  await pass(100)
  await user.keyboard('{Escape}')
  await pass(1000)
  send({ kind: 'speak' })
  await pass(100)
  dictate('Corrigi o login')
  answer!(false)
  await pass(3200)
  expect(await logged()).toEqual(['Corrigi o login'])
  expect(lineSays()).toBe('Half a thought')
})

it('keeps both the spoken text and the draft when saving fails', async () => {
  const save = journal.add
  journal.add = () => Promise.reject(new Error('disk full'))
  const user = await openWithDraft('Half a thought')
  send({ kind: 'speak' })
  await pass(100)
  dictate('Corrigi o login')
  await pass(3200)
  expect(screen.getByText('That did not work: disk full')).toBeTruthy()
  expect(lineSays()).toBe('Corrigi o login')
  expect(screen.getByText(/Your other text is kept/)).toBeTruthy()
  await pass(2500)
  expect(desktop.hideWindow).not.toHaveBeenCalled()

  // Speaking again meanwhile loses neither.
  send({ kind: 'speak' })
  await pass(100)
  await user.keyboard('{Escape}')
  await pass(1000)
  expect(lineSays()).toBe('Corrigi o login')

  journal.add = save
  await user.keyboard('{Enter}')
  await pass(100)
  expect(await logged()).toEqual(['Corrigi o login'])
  expect(lineSays()).toBe('Half a thought')
  expect(screen.queryByText(/Your other text is kept/)).toBeNull()
})

it('leaves alone what is typed while a spoken entry fails to save', async () => {
  let fail: (error: Error) => void
  journal.add = () => new Promise((_, reject) => (fail = reject))
  const user = await openWithDraft('Half a thought')
  send({ kind: 'speak' })
  await pass(100)
  dictate('Corrigi o login')
  await pass(3200)
  await user.keyboard('Newer')
  fail!(new Error('disk full'))
  await pass(100)
  expect(lineSays()).toBe('Newer')
  await user.keyboard('{Escape}')
  expect(lineSays()).toBe('Corrigi o login')
  await user.keyboard('{Escape}')
  expect(lineSays()).toBe('Half a thought')
})

it('keeps a typed line that fails to save out of what is being spoken', async () => {
  let fail: (error: Error) => void
  const save = journal.add
  journal.add = () => new Promise((_, reject) => (fail = reject))
  const user = await openWithDraft('Typed')
  await user.keyboard('{Enter}')
  send({ kind: 'speak' })
  await pass(100)
  fail!(new Error('disk full'))
  await pass(100)
  expect(lineSays()).toBe('')
  journal.add = save
  dictate('Corrigi o login')
  await pass(3200)
  expect(await logged()).toEqual(['Corrigi o login'])
  expect(lineSays()).toBe('Typed')
})

it('adds what a Siri Shortcut heard', async () => {
  open()
  send({ kind: 'add', text: 'Corrigi o erro do login.' })
  expect(await section('Done').findByText('Corrigi o erro do login')).toBeTruthy()
})

it.each([
  ['a task', 'Tarefa enviar fatura amanhã às 15h #acme'],
  ['a task that says when first', 'Lembra-me amanhã às 15h de enviar fatura #acme.'],
])('stores %s spoken in the app as it was meant when saving it again', async (_, said) => {
  const save = journal.add
  journal.add = () => Promise.reject(new Error('disk full'))
  const user = await openWithDraft('Tarefa half typed')
  send({ kind: 'speak' })
  await pass(100)
  dictate(said)
  await pass(3200)
  expect(lineSays()).toBe(said)
  expect(screen.getByText('Tomorrow 15:00')).toBeTruthy()

  // Saving by hand is using the window, which then stays.
  journal.add = save
  await user.keyboard('{Enter}')
  await pass(3000)
  expect(await journal.tasks()).toMatchObject([
    { text: 'Enviar fatura', project: 'acme', schedule: { date: shiftDay(today, 1), time: '15:00' } },
  ])
  expect(await logged()).toEqual([])
  expect(desktop.hideWindow).not.toHaveBeenCalled()

  // The draft was typed, and is still read that way.
  expect(lineSays()).toBe('Tarefa half typed')
  await user.keyboard('{Enter}')
  await pass(100)
  expect(await logged()).toEqual(['Tarefa half typed'])
  expect(await journal.tasks()).toHaveLength(1)
})

it('reads a spoken line that failed to save as spoken until it is emptied', async () => {
  const save = journal.add
  journal.add = () => Promise.reject(new Error('disk full'))
  const user = await openWithDraft('')
  send({ kind: 'add', text: 'Tarefa enviar fatura' })
  await pass(100)
  journal.add = save
  await user.type(entryLine(), 's{Enter}')
  await pass(100)
  expect(await journal.tasks()).toMatchObject([{ text: 'Enviar faturas' }])

  journal.add = () => Promise.reject(new Error('disk full'))
  send({ kind: 'add', text: 'Tarefa outra' })
  await pass(100)
  journal.add = save
  await user.clear(entryLine())
  await user.type(entryLine(), 'Task force meeting{Enter}')
  await pass(100)
  expect(await logged()).toEqual(['Task force meeting'])
  expect(await journal.tasks()).toHaveLength(1)
})

it('saves a spoken line again on the day it was said, whatever day it is or is on screen', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date(2030, 0, 7, 23, 50) })
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  const save = journal.add
  journal.add = () => Promise.reject(new Error('disk full'))
  open()
  send({ kind: 'add', text: 'Corrigi o login.' })
  send({ kind: 'add', text: 'Tarefa enviar fatura amanhã' })
  await pass(100)
  vi.setSystemTime(new Date(2030, 0, 8, 0, 10))
  await comeBack()
  await user.click(screen.getByRole('button', { name: 'Previous day' }))
  await user.click(screen.getByRole('button', { name: 'Previous day' }))

  journal.add = save
  await user.type(entryLine(), '{Enter}')
  await pass(100)
  await user.keyboard('{Enter}')
  await pass(100)
  expect(await journal.tasks()).toMatchObject([
    { text: 'Enviar fatura', schedule: { date: '2030-01-08' } },
  ])
  expect(await journal.log('2030-01-01', '2030-01-31')).toMatchObject([
    { text: 'Corrigi o login', day: '2030-01-07' },
  ])
})

it('shows a spoken task that is saved again after midnight', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date(2030, 0, 7, 23, 50) })
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  const save = journal.add
  journal.add = () => Promise.reject(new Error('disk full'))
  open()
  send({ kind: 'add', text: 'Tarefa enviar fatura amanhã' })
  await pass(100)
  vi.setSystemTime(new Date(2030, 0, 8, 0, 10))
  await comeBack()

  journal.add = save
  await user.type(entryLine(), '{Enter}')
  await pass(100)
  expect(screen.getByRole('heading', { name: /^Today/ })).toBeTruthy()
  expect(section('To do').getByText('Enviar fatura')).toBeTruthy()
})

it('gives back what a Siri Shortcut heard when it fails to save, and saves it once', async () => {
  const save = journal.add
  journal.add = () => Promise.reject(new Error('disk full'))
  const user = await openWithDraft('')
  send({ kind: 'add', text: 'Tarefa enviar fatura\namanhã às 15h.' })
  await pass(3000)
  expect(screen.getByText('That did not work: disk full')).toBeTruthy()
  expect(lineSays()).toBe('Tarefa enviar fatura amanhã às 15h.')
  expect(desktop.hideWindow).not.toHaveBeenCalled()

  journal.add = save
  await user.type(entryLine(), '{Enter}')
  await pass(100)
  expect(await journal.tasks()).toMatchObject([
    { text: 'Enviar fatura', schedule: { date: shiftDay(today, 1), time: '15:00' } },
  ])
  expect(await logged()).toEqual([])
  expect(lineSays()).toBe('')
})

it('keeps what a Siri Shortcut heard behind the line being typed when it fails to save', async () => {
  const save = journal.add
  journal.add = () => Promise.reject(new Error('disk full'))
  const user = await openWithDraft('Half a thought')
  send({ kind: 'add', text: 'Tarefa enviar fatura' })
  await pass(100)
  expect(lineSays()).toBe('Half a thought')
  expect(screen.getByText(/Your other text is kept/)).toBeTruthy()

  journal.add = save
  await user.keyboard('{Enter}')
  await pass(100)
  expect(await logged()).toEqual(['Half a thought'])
  expect(lineSays()).toBe('Tarefa enviar fatura')
  await user.keyboard('{Enter}')
  await pass(100)
  expect(await journal.tasks()).toMatchObject([{ text: 'Enviar fatura' }])
  expect(await logged()).toEqual(['Half a thought'])
})

it('keeps what a Siri Shortcut heard out of what is being spoken when it fails to save', async () => {
  const save = journal.add
  await openWithDraft('Half a thought')
  send({ kind: 'speak' })
  await pass(100)
  journal.add = () => Promise.reject(new Error('disk full'))
  send({ kind: 'add', text: 'Tarefa enviar fatura' })
  await pass(100)
  expect(lineSays()).toBe('')
  journal.add = save
  dictate('Corrigi o login')
  await pass(3200)
  expect(await logged()).toEqual(['Corrigi o login'])
  expect(lineSays()).toBe('Tarefa enviar fatura')
  await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).keyboard('{Enter}')
  await pass(100)
  expect(await journal.tasks()).toMatchObject([{ text: 'Enviar fatura' }])
  expect(lineSays()).toBe('Half a thought')
})

it('asks for a backup when it opens and whenever the window comes back', async () => {
  open()
  expect(desktop.backUp).toHaveBeenCalledTimes(1)
  act(() => void window.dispatchEvent(new Event('focus')))
  expect(desktop.backUp).toHaveBeenCalledTimes(2)
})

it('asks again after a failed backup, and once the Mac has slept past midnight', async () => {
  vi.useFakeTimers({ now: new Date(2026, 6, 6, 9) })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  desktop.backUp.mockRejectedValueOnce(new Error('disk full'))
  open()
  expect(desktop.backUp).toHaveBeenCalledTimes(1)
  await pass(30_000)
  expect(desktop.backUp).toHaveBeenCalledTimes(2)

  // Asleep, no timer runs. The window has focus throughout, so none arrives.
  vi.setSystemTime(new Date(2026, 6, 7, 8))
  desktop.backUp.mockClear()
  await pass(30_000)
  expect(desktop.backUp).toHaveBeenCalled()
})

/** Has every refresh from now on wait for its turn to end, with what it read when it started. */
function holdRefreshes() {
  const read = journal.tasks
  const held: { land: () => Promise<void>; fail: () => Promise<void> }[] = []
  journal.tasks = () => {
    const tasks = read()
    return new Promise((resolve, reject) => {
      held.push({
        land: () => act(async () => resolve(tasks)),
        fail: () => act(async () => reject(new Error('disk busy'))),
      })
    })
  }
  return held
}
const failRefreshes = (read: 'tasks' | 'log' | 'projects' = 'tasks') =>
  vi.spyOn(journal, read).mockRejectedValue(new Error('disk busy'))
const cannotRefresh = () => screen.queryByText('Could not refresh the screen: disk busy')
const refresh = () => userEvent.click(screen.getByRole('button', { name: 'Refresh' }))
const comeBack = () => act(async () => void window.dispatchEvent(new Event('focus')))
const leave = () => act(() => void window.dispatchEvent(new Event('blur')))

it('keeps an entry saved when only the refresh after it fails', async () => {
  open()
  await section('Done').findByText('Nothing logged on this day.')
  const reads = failRefreshes()
  await userEvent.type(entryLine(), 'Fixed login{Enter}')
  await waitFor(() => expect(cannotRefresh()).toBeTruthy())
  expect(screen.queryByText(/That did not work/)).toBeNull()
  expect(lineSays()).toBe('')
  await userEvent.keyboard('{Enter}')

  // Only the read is tried again, as often as it takes.
  await refresh()
  expect(cannotRefresh()).toBeTruthy()
  reads.mockRestore()
  await refresh()
  expect(await section('Done').findByText('Fixed login')).toBeTruthy()
  expect(cannotRefresh()).toBeNull()
  expect(await logged()).toEqual(['Fixed login'])
})

it('adds the same line twice when it is entered twice', async () => {
  open()
  await userEvent.type(entryLine(), 'Coffee with Ana{Enter}Coffee with Ana{Enter}')
  expect(await section('Done').findAllByText('Coffee with Ana')).toHaveLength(2)
  expect(await logged()).toEqual(['Coffee with Ana', 'Coffee with Ana'])
})

it('gives a line that failed to save back behind what is typed since', async () => {
  let fail: (error: Error) => void
  const save = journal.add
  journal.add = () => new Promise((_, reject) => (fail = reject))
  open()
  await userEvent.type(entryLine(), 'First{Enter}Second')
  await act(async () => fail(new Error('disk full')))
  expect(screen.getByText('That did not work: disk full')).toBeTruthy()
  expect(lineSays()).toBe('Second')

  journal.add = save
  await userEvent.keyboard('{Enter}')
  await waitFor(() => expect(lineSays()).toBe('First'))
  await userEvent.keyboard('{Enter}')
  expect(await section('Done').findByText('First')).toBeTruthy()
  expect(await logged()).toEqual(['First', 'Second'])
})

it('stays on today with what Siri added when the read of another day lands late', async () => {
  open()
  await userEvent.click(screen.getByRole('button', { name: 'Previous day' }))
  await section('Done').findByText('Nothing logged on this day.')
  const held = holdRefreshes()
  await comeBack()
  send({ kind: 'add', text: 'Corrigi o erro do login.' })
  await screen.findByRole('heading', { name: /^Today/ })
  await waitFor(() => expect(held.length).toBeGreaterThan(1))
  for (const read of held.reverse()) await read.land()

  expect(screen.getByRole('heading', { name: /^Today/ })).toBeTruthy()
  expect(section('Done').getByText('Corrigi o erro do login')).toBeTruthy()
  expect(await logged()).toEqual(['Corrigi o erro do login'])
})

it('shows the selected day though the read of the one before it lands last', async () => {
  await add('Today only')
  await add('Yesterday only', shiftDay(today, -1))
  const held = holdRefreshes()
  open()
  await userEvent.click(screen.getByRole('button', { name: 'Previous day' }))
  for (const read of held.reverse()) await read.land()
  expect(section('Done').getByText('Yesterday only')).toBeTruthy()
  expect(screen.queryByText('Today only')).toBeNull()
})

it.each(['land', 'fail'] as const)('drops an older read of the same day when it %ss late', async (end) => {
  open()
  await section('To do').findByText('Nothing to do.')
  const held = holdRefreshes()
  await comeBack()
  await add('Fixed login #acme')
  await add('[] Send invoice')
  await comeBack()
  const [older, newer] = held
  await newer.land()
  await older[end]()
  expect(section('Done').getByText('Fixed login')).toBeTruthy()
  expect(section('To do').getByText('Send invoice')).toBeTruthy()
  await userEvent.type(entryLine(), 'Call #ac')
  expect(screen.getByText(/#acme/, { selector: '#entry-hint' })).toBeTruthy()
  expect(screen.queryByText(/disk busy/)).toBeNull()
})

it('still says the latest read failed when an older one lands after it', async () => {
  open()
  await section('To do').findByText('Nothing to do.')
  const held = holdRefreshes()
  await comeBack()
  await comeBack()
  const [older, newer] = held
  await newer.fail()
  await older.land()
  expect(cannotRefresh()).toBeTruthy()
})

it('reads the day on screen after a change that began on another', async () => {
  await add('[] Send invoice')
  await add('Yesterday only', shiftDay(today, -1))
  const complete = journal.complete
  let finish: () => void
  journal.complete = async (...task) => {
    await new Promise<void>((resolve) => (finish = resolve))
    return complete(...task)
  }
  open()
  await userEvent.click(await screen.findByRole('checkbox', { name: 'Complete Send invoice' }))
  await userEvent.click(screen.getByRole('button', { name: 'Previous day' }))
  await section('Done').findByText('Yesterday only')
  const reads = vi.spyOn(journal, 'log')
  await act(async () => finish())
  await waitFor(() => expect(reads).toHaveBeenCalled())
  await act(async () => {})
  expect(section('Done').getByText('Yesterday only')).toBeTruthy()

  // What the change did is not lost to the day it began on.
  await userEvent.click(screen.getByRole('button', { name: 'Go to today' }))
  expect(await section('Done').findByText('Send invoice')).toBeTruthy()
})

it('shows a change that is saved after a newer read began', async () => {
  const save = journal.add
  let finish: () => void
  journal.add = async (...entry) => {
    await new Promise<void>((resolve) => (finish = resolve))
    return save(...entry)
  }
  open()
  await section('Done').findByText('Nothing logged on this day.')
  const held = holdRefreshes()
  await userEvent.type(entryLine(), 'Slow{Enter}')
  await comeBack()
  await act(async () => finish())
  await waitFor(() => expect(held).toHaveLength(2))
  for (const read of held.reverse()) await read.land()
  expect(section('Done').getByText('Slow')).toBeTruthy()
})

it('closes a task that was saved though the refresh fails', async () => {
  await add('[] Send invoice')
  open()
  await userEvent.click(await screen.findByRole('button', { name: 'Send invoice' }))
  await userEvent.type(field('Description'), 'Ask Rui.')
  failRefreshes()
  await save()
  await waitFor(() => expect(cannotRefresh()).toBeTruthy())
  expect(screen.queryByRole('form')).toBeNull()
  expect(screen.queryByText(/That did not work/)).toBeNull()
})

const moveToTomorrow = () =>
  userEvent.click(screen.getByRole('button', { name: 'Move Send invoice to tomorrow' }))

it('moves a task to tomorrow with the description just saved, though the refresh after it failed', async () => {
  await add('[] Send invoice')
  open()
  await userEvent.click(await screen.findByRole('button', { name: 'Send invoice' }))
  await userEvent.type(field('Description'), 'Include reference 313')
  vi.spyOn(journal, 'tasks').mockRejectedValueOnce(new Error('disk busy'))
  await save()
  await waitFor(() => expect(cannotRefresh()).toBeTruthy())
  await moveToTomorrow()
  await waitFor(() => expect(cannotRefresh()).toBeNull())
  expect(await journal.tasks()).toMatchObject([
    { text: 'Send invoice', details: 'Include reference 313', schedule: { date: shiftDay(today, 1) } },
  ])
})

it('moves a task to tomorrow with the line, project and time saved since it was read', async () => {
  await add('[] Send invoice today 09:00')
  open()
  await userEvent.click(await screen.findByRole('button', { name: /^Send invoice/ }))
  await userEvent.clear(field('Task'))
  await userEvent.type(field('Task'), 'Send both invoices #acme')
  set('Time', '15:00')
  const stored = journal.tasks
  const held = holdRefreshes()
  await save()
  await waitFor(() => expect(held).toHaveLength(1))
  await moveToTomorrow()
  await waitFor(() => expect(held).toHaveLength(2))
  expect(await stored()).toMatchObject([
    {
      text: 'Send both invoices',
      project: 'acme',
      schedule: { date: shiftDay(today, 1), time: '15:00', repeat: null },
    },
  ])
})

it.each<[string, (id: string) => Promise<unknown>]>([
  ['deleted', (id) => journal.remove('task', id)],
  ['completed', (id) => journal.complete(id, null, null)],
  ['made repeating', (id) => reschedule(id, 'today every day')],
  ['moved to a later day', (id) => reschedule(id, 'in 3 days')],
])('leaves a task that was %s since it was read as it is when asked to move it', async (_, change) => {
  const id = await add('[] Send invoice')
  open()
  await screen.findByText('Send invoice')
  await change(id)
  const stored = async () => [await journal.tasks(), await journal.log(today, today)]
  const before = await stored()
  await moveToTomorrow()
  // The move is over once the screen shows the task as it is.
  await waitFor(() => expect(screen.queryByRole('button', { name: /to tomorrow$/ })).toBeNull())
  expect(await stored()).toEqual(before)
})
const reschedule = (id: string, when: string) =>
  changeTask(id, { schedule: parseTask(`Send invoice ${when}`, new Date())!.schedule })

it('only reads again on Refresh, after an edit and a move to tomorrow', async () => {
  const id = await add('[] Send invoice')
  open()
  await userEvent.click(await screen.findByRole('button', { name: 'Send invoice' }))
  await userEvent.type(field('Description'), 'Include reference 313')
  const reads = failRefreshes()
  await save()
  await waitFor(() => expect(reads).toHaveBeenCalledTimes(1))
  await moveToTomorrow()
  await waitFor(() => expect(reads).toHaveBeenCalledTimes(2))
  reads.mockRestore()
  expect(await journal.tasks()).toMatchObject([
    { details: 'Include reference 313', schedule: { date: shiftDay(today, 1) } },
  ])

  // Doing either again would show on a task changed since.
  await reschedule(id, 'today')
  const before = await journal.tasks()
  await userEvent.click(screen.getByRole('button', { name: 'Refresh' }))
  await waitFor(() => expect(cannotRefresh()).toBeNull())
  expect(section('To do').getByText('Today')).toBeTruthy()
  expect(await journal.tasks()).toEqual(before)
})

const openTask = async (name: string | RegExp = 'Send invoice') =>
  userEvent.click(await screen.findByRole('button', { name }))
const holds = (name: string) => (field(name) as HTMLInputElement).value
const closed = () => waitFor(() => expect(screen.queryByRole('form')).toBeNull())
const describeTask = async (details: string) => {
  await openTask()
  await userEvent.type(field('Description'), details)
  await save()
}

it('keeps the description just saved when the project is added from a row read before it', async () => {
  await add('[] Send invoice')
  open()
  await screen.findByText('Send invoice')
  const projects = journal.projects
  let land = () => {}
  journal.projects = () => new Promise((resolve) => (land = () => resolve(projects())))
  await describeTask('Include reference 313')
  await closed()

  await openTask()
  expect(holds('Description')).toBe('')
  journal.projects = projects
  await act(async () => land())
  await userEvent.type(field('Task'), ' #acme')
  await save()
  await closed()
  expect(await journal.tasks()).toMatchObject([
    { text: 'Send invoice', project: 'acme', details: 'Include reference 313' },
  ])
  expect(await section('To do').findByText('Include reference 313')).toBeTruthy()
  expect(section('To do').getByText('#acme')).toBeTruthy()
})

it.each([
  ['before', true],
  ['without', false],
])('keeps the description just saved in an edit made %s a Refresh after a failed one', async (_, refreshed) => {
  const database = openTestDatabase()
  journal = createJournal(database)
  await add('[] Send invoice')
  open()
  await screen.findByText('Send invoice')
  const reads = failRefreshes()
  await describeTask('Include reference 313')
  await waitFor(() => expect(cannotRefresh()).toBeTruthy())
  await closed()

  const writes = vi.spyOn(database, 'write')
  await refresh()
  await waitFor(() => expect(reads).toHaveBeenCalledTimes(2))
  reads.mockRestore()
  if (refreshed) {
    await refresh()
    expect(await screen.findByText('Include reference 313')).toBeTruthy()
  }
  expect(writes).not.toHaveBeenCalled()

  await openTask(/^Send invoice/)
  await userEvent.type(field('Task'), ' #acme')
  await save()
  await closed()
  expect(await journal.tasks()).toMatchObject([
    { text: 'Send invoice', project: 'acme', details: 'Include reference 313' },
  ])
})

it('keeps a task on tomorrow when its project is added though the refresh after the move failed', async () => {
  await add('[] Send invoice')
  open()
  await screen.findByText('Send invoice')
  const reads = failRefreshes('projects')
  await moveToTomorrow()
  await waitFor(() => expect(cannotRefresh()).toBeTruthy())
  await openTask()
  await userEvent.type(field('Task'), ' #acme')
  await save()
  await closed()
  const moved = [{ text: 'Send invoice', project: 'acme', schedule: { date: tomorrow, time: null, repeat: null } }]
  expect(await journal.tasks()).toMatchObject(moved)

  reads.mockRestore()
  await refresh()
  await userEvent.click(await screen.findByRole('button', { name: 'Later (1)' }))
  expect(screen.getByText('Tomorrow')).toBeTruthy()
  expect(await journal.tasks()).toMatchObject(moved)
})

const refused = () => screen.findByRole('alert')

it('asks before saving over a newer description, with both in sight', async () => {
  const id = await add('[] Send invoice')
  open()
  await openTask()
  await changeTask(id, { details: 'Include reference 313' })
  await userEvent.type(field('Description'), 'Ask Rui.')
  await save()
  expect((await refused()).textContent).toContain('DescriptionInclude reference 313')
  expect(holds('Description')).toBe('Ask Rui.')

  // Saving again is no answer: a double click would give it unread.
  await save()
  await refused()
  expect(await journal.tasks()).toMatchObject([{ details: 'Include reference 313' }])

  await userEvent.type(field('Description'), ' Include reference 313')
  await userEvent.click(screen.getByRole('button', { name: 'Use mine' }))
  await closed()
  expect(await journal.tasks()).toMatchObject([{ details: 'Ask Rui. Include reference 313' }])
})

it('leaves what is stored when an edit that was refused is cancelled', async () => {
  const id = await add('[] Send invoice')
  open()
  await openTask()
  await changeTask(id, { details: 'Include reference 313' })
  await userEvent.type(field('Description'), 'Ask Rui.')
  await save()
  await refused()
  await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(await screen.findByText('Include reference 313')).toBeTruthy()
  expect(await journal.tasks()).toMatchObject([{ details: 'Include reference 313' }])
})

it('asks again when what is stored changes once more, in another field as well', async () => {
  const id = await add('[] Send invoice')
  open()
  await openTask()
  await changeTask(id, { details: 'Include reference 313' })
  await userEvent.type(field('Task'), ' #acme')
  await userEvent.type(field('Description'), 'Ask Rui.')
  await save()
  expect((await refused()).textContent).not.toContain('Project')
  await changeTask(id, { project: 'globex' })
  await userEvent.click(screen.getByRole('button', { name: 'Use mine' }))
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Project#globex'))
  expect(screen.getByRole('alert').textContent).toContain('DescriptionInclude reference 313')
  expect(await journal.tasks()).toMatchObject([{ project: 'globex', details: 'Include reference 313' }])

  await userEvent.click(screen.getByRole('button', { name: 'Use mine' }))
  await closed()
  expect(await journal.tasks()).toMatchObject([{ project: 'acme', details: 'Ask Rui.' }])
})

it('says what a repeating task done meanwhile comes to before its new time replaces the stored one', async () => {
  const id = await add('[] Review today 23:58 every day')
  open()
  await openTask(/^Review/)
  set('Time', '23:30')
  // It moves on to Later, and what is being typed stays.
  send({ kind: 'complete', id, date: today, time: '23:58' })
  expect(await section('Done').findByText('Review')).toBeTruthy()
  expect(holds('Time')).toBe('23:30')
  await save()
  expect((await refused()).textContent).toContain('DueTomorrow 23:58, every day')
  expect(screen.getByText('Tomorrow 23:30, every day')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Use mine' }))
  await closed()
  expect(await journal.tasks()).toMatchObject([
    { schedule: { date: tomorrow, time: '23:30', repeat: { unit: 'day' } } },
  ])
  expect(await journal.log(today, today)).toMatchObject([{ text: 'Review' }])
})

it('keeps what is typed about a task completed meanwhile, and saves it once that is undone', async () => {
  const id = await add('[] Send invoice today 23:59')
  open()
  await openTask(/^Send invoice/)
  await userEvent.type(field('Description'), 'Ask Rui.')
  send({ kind: 'complete', id, date: today, time: '23:59' })
  expect(await section('Done').findByText('Send invoice')).toBeTruthy()
  expect(document.activeElement).toBe(field('Description'))
  await save()
  expect((await refused()).textContent).toContain('completed in the meantime')
  expect(await journal.tasks()).toEqual([])

  await userEvent.click(screen.getByRole('checkbox', { name: 'Put Send invoice back to do' }))
  await waitFor(async () => expect(await journal.tasks()).toHaveLength(1))
  expect(holds('Description')).toBe('Ask Rui.')
  await save()
  await closed()
  expect(await journal.tasks()).toMatchObject([{ text: 'Send invoice', details: 'Ask Rui.' }])
})

it('keeps what is typed about a task deleted meanwhile until it is cancelled', async () => {
  const id = await add('[] Send invoice')
  open()
  await openTask()
  await journal.remove('task', id)
  await userEvent.type(field('Description'), 'Ask Rui.')
  await save()
  expect((await refused()).textContent).toContain('deleted in the meantime')
  await comeBack()
  expect(holds('Description')).toBe('Ask Rui.')
  await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(await section('To do').findByText('Nothing to do.')).toBeTruthy()
  expect(await journal.tasks()).toEqual([])
})

it('empties the fields that are emptied, and no others, from a row read before the last change', async () => {
  const id = await add('[] Send invoice #acme today every day')
  await changeTask(id, { details: 'Ask Rui.' })
  open()
  await screen.findByText('Send invoice')
  await changeTask(id, { text: 'Send both invoices' })
  await openTask(/^Send invoice/)
  await userEvent.clear(field('Task'))
  await userEvent.type(field('Task'), 'Send invoice')
  await userEvent.clear(field('Description'))
  await userEvent.click(screen.getByRole('button', { name: 'No date' }))
  await save()
  await closed()
  expect(await journal.tasks()).toMatchObject([
    { text: 'Send both invoices', project: null, details: null, schedule: null },
  ])
})

it('does not take a description an earlier version stored untrimmed for one that was changed', async () => {
  const id = await add('[] Send invoice')
  await changeTask(id, { details: 'Ask Rui.\n' })
  open()
  await openTask(/^Send invoice/)
  await changeTask(id, { details: 'Include reference 313' })
  await userEvent.type(field('Task'), ' #acme')
  await save()
  await closed()
  expect(await journal.tasks()).toMatchObject([{ project: 'acme', details: 'Include reference 313' }])
})

/** Has the next answer to saving a task wait for its turn, though the journal is done. */
function holdAnswer(edit = journal.editTask) {
  let answer = () => {}
  vi.spyOn(journal, 'editTask').mockImplementationOnce((...args) => {
    const outcome = edit(...args)
    outcome.catch(() => {})
    return new Promise((resolve) => (answer = () => resolve(outcome)))
  })
  return () => act(async () => answer())
}
const cancel = () => userEvent.click(screen.getByRole('button', { name: 'Cancel' }))

/** Opens a journal with one task, whose next change is written once that is called. */
async function openWithSlowWrite(task = 'Send invoice') {
  const database = openTestDatabase()
  journal = createJournal(database)
  const id = await add(`[] ${task}`)
  open()
  await section('Done').findByText('Nothing logged on this day.')
  let release = () => {}
  const { write } = database
  vi.spyOn(database, 'write').mockImplementationOnce(async (statements) => {
    await new Promise<void>((resolve) => (release = resolve))
    await write(statements)
  })
  return { id, release: () => act(async () => release()) }
}

it('keeps a newer edit open when the save of a cancelled one is done', async () => {
  const { release } = await openWithSlowWrite()
  await describeTask('First')
  await cancel()
  await openTask()
  await userEvent.type(field('Description'), 'Second')
  await release()
  await waitFor(async () => expect(await journal.tasks()).toMatchObject([{ details: 'First' }]))
  await comeBack()
  expect(holds('Description')).toBe('Second')
  expect(document.activeElement).toBe(field('Description'))

  await userEvent.type(field('Description'), ' and third')
  await save()
  expect((await refused()).textContent).toContain('DescriptionFirst')
  expect(await journal.tasks()).toMatchObject([{ details: 'First' }])
  await userEvent.click(screen.getByRole('button', { name: 'Use mine' }))
  await closed()
  expect(await journal.tasks()).toMatchObject([{ details: 'Second and third' }])
})

it('stays open with what is typed after Save, and saves that next', async () => {
  const { release } = await openWithSlowWrite()
  await describeTask('First')
  await userEvent.type(field('Description'), ' and more')
  const typing = field('Description') as HTMLTextAreaElement
  typing.setSelectionRange(5, 5)
  await release()
  await waitFor(async () => expect(await journal.tasks()).toMatchObject([{ details: 'First' }]))
  await comeBack()
  expect(holds('Description')).toBe('First and more')
  expect(document.activeElement).toBe(typing)
  expect(typing.selectionStart).toBe(5)
  expect(screen.queryByRole('alert')).toBeNull()
  expect(await journal.tasks()).toMatchObject([{ details: 'First' }])

  await userEvent.type(field('Task'), ' #acme')
  await save()
  await closed()
  expect(await journal.tasks()).toMatchObject([{ project: 'acme', details: 'First and more' }])
})

it('empties again what was just saved when it is emptied after Save', async () => {
  const { release } = await openWithSlowWrite()
  await describeTask('First')
  await userEvent.clear(field('Description'))
  await release()
  await waitFor(async () => expect(await journal.tasks()).toMatchObject([{ details: 'First' }]))
  await save()
  await closed()
  expect(await journal.tasks()).toMatchObject([{ details: null }])
})

it.each([
  ['more is typed', ' and more', 'First and more'],
  ['it is emptied', null, null],
])('saves again what is saved a second time before the first is done, once %s', async (_, more, stored) => {
  const { release } = await openWithSlowWrite()
  await describeTask('First')
  if (more === null) await userEvent.clear(field('Description'))
  else await userEvent.type(field('Description'), more)
  await save()
  await release()
  await closed()
  expect(await journal.tasks()).toMatchObject([{ details: stored }])
})

it('asks before a second save replaces what something else stored after the first', async () => {
  const { id, release } = await openWithSlowWrite()
  await describeTask('First')
  await userEvent.type(field('Description'), ' and more')
  const [task] = await journal.tasks()
  const change = journal.editTask(id, { details: 'Include reference 313' }, { ...task, details: 'First' })
  await save()
  await release()
  await change
  expect((await refused()).textContent).toContain('DescriptionInclude reference 313')
  expect(holds('Description')).toBe('First and more')
  expect(await journal.tasks()).toMatchObject([{ details: 'Include reference 313' }])
  await userEvent.click(screen.getByRole('button', { name: 'Use mine' }))
  await closed()
  expect(await journal.tasks()).toMatchObject([{ details: 'First and more' }])
})

it('says what came of the second save when the first is refused', async () => {
  const id = await add('[] Send invoice')
  open()
  await openTask()
  await changeTask(id, { details: 'Include reference 313' })
  const answer = holdAnswer()
  await userEvent.type(field('Description'), 'First')
  await save()
  await userEvent.type(field('Description'), ' and more')
  await changeTask(id, { details: 'Include reference 314' })
  await save()
  await answer()
  await waitFor(() =>
    expect(screen.getByRole('alert').textContent).toContain('DescriptionInclude reference 314'),
  )
  expect(holds('Description')).toBe('First and more')
  expect(await journal.tasks()).toMatchObject([{ details: 'Include reference 314' }])
})

it('stays open when what is typed goes back to what was saved before the latest save', async () => {
  const { release } = await openWithSlowWrite()
  await describeTask('Plan')
  await userEvent.type(field('Description'), 's')
  await save()
  await userEvent.type(field('Description'), '{Backspace}')
  await release()
  await waitFor(async () => expect(await journal.tasks()).toMatchObject([{ details: 'Plans' }]))
  await comeBack()
  expect(holds('Description')).toBe('Plan')
  await save()
  await closed()
  expect(await journal.tasks()).toMatchObject([{ details: 'Plan' }])
})

describe('a repeating task given a day that is already done', () => {
  const tomorrow = shiftDay(today, 1)
  const due = (time: string) => ({ date: tomorrow, time, repeat: { unit: 'day' } })

  /** Saves 14:00 on that day, which the journal moves on, and types 16:00 before the answer. */
  async function saveThenType() {
    const id = await add('[] Water plants today every day')
    await journal.complete(id, today, null)
    open()
    await userEvent.click(await screen.findByRole('button', { name: 'Later (1)' }))
    await openTask(/^Water plants/)
    const answer = holdAnswer()
    set('Date', today)
    await userEvent.click(screen.getByRole('button', { name: 'Add time' }))
    set('Time', '14:00')
    await save()
    set('Time', '16:00')
    await answer()
    await waitFor(async () => expect(await journal.tasks()).toMatchObject([{ schedule: due('14:00') }]))
    return id
  }

  it('is saved again without a conflict with its own previous save', async () => {
    await saveThenType()
    await save()
    await closed()
    expect(await journal.tasks()).toMatchObject([{ schedule: due('16:00') }])
  })

  it('still asks before that replaces what something else stored in between', async () => {
    const id = await saveThenType()
    await changeTask(id, { schedule: { date: tomorrow, time: '15:00', repeat: null } })
    await save()
    expect((await refused()).textContent).toContain('DueTomorrow 15:00')
    expect(await journal.tasks()).toMatchObject([{ schedule: { time: '15:00' } }])
    await userEvent.click(screen.getByRole('button', { name: 'Use mine' }))
    await closed()
    expect(await journal.tasks()).toMatchObject([{ schedule: { time: '16:00' } }])
  })
})

describe('a repeating task changed elsewhere while it is being edited', () => {
  const tomorrow = shiftDay(today, 1)
  const says = () => within(screen.getByRole('form')).getByRole('status').textContent

  async function completeOpen(id: string) {
    const { schedule } = (await journal.tasks()).find((task) => task.id === id)!
    expect(await journal.complete(id, schedule!.date, schedule!.time)).toBe(true)
  }

  async function openThenComplete() {
    const id = await add('[] Water plants today 14:00 every day')
    open()
    await openTask(/^Water plants/)
    await completeOpen(id)
    expect(says()).toBe('Today 14:00, every day')
  }

  it('says when it is due while its description is saved', async () => {
    await openThenComplete()
    const answer = holdAnswer()
    await userEvent.type(field('Description'), 'Ferns')
    await save()
    await userEvent.type(field('Description'), ' too')
    await answer()
    await waitFor(() => expect(says()).toBe('Tomorrow 14:00, every day'))
    await save()
    await closed()
    expect(await journal.tasks()).toMatchObject([
      { details: 'Ferns too', schedule: { date: tomorrow, time: '14:00' } },
    ])
  })

  it.each<[string, string, (id: string) => Promise<unknown>, string]>([
    ['completed days late', `${shiftDay(today, -3)} every day`, completeOpen, 'Tomorrow, every day'],
    ['completed in a short month', '2030-01-31 every month', completeOpen, 'Sun 31 Mar 2030, every month'],
    [
      'given another day',
      'today every day',
      (id) => changeTask(id, { schedule: { date: '2030-01-07', time: null, repeat: null } }),
      'Mon 7 Jan 2030',
    ],
  ])('says when it is due while its description is saved, once %s', async (_, due, meanwhile, expected) => {
    const id = await add(`[] Water plants ${due}`)
    const inLater = due.startsWith('2030')
    if (inLater) await completeOpen(id) // Now due on 28 February.
    open()
    if (inLater) await userEvent.click(await screen.findByRole('button', { name: 'Later (1)' }))
    await openTask(/^Water plants/)
    await meanwhile(id)
    const answer = holdAnswer()
    await userEvent.type(field('Description'), 'Ferns')
    await save()
    await userEvent.type(field('Description'), ' too')
    await answer()
    await waitFor(() => expect(says()).toBe(expected))
    expect((await journal.tasks()).map(({ schedule }) => formatSchedule(schedule!, today))).toEqual([expected])
  })

  it('says so as well when saving it is refused for a newer description', async () => {
    await openThenComplete()
    const [{ id }] = await journal.tasks()
    await changeTask(id, { details: 'Not the cactus' })
    await userEvent.type(field('Description'), 'Ferns')
    await save()
    expect((await refused()).textContent).toContain('DescriptionNot the cactus')
    expect(says()).toBe('Tomorrow 14:00, every day')
  })

  it.each<[string, boolean]>([
    ['is saved', false],
    ['fails', true],
  ])('keeps saying when it is due once "Use mine" %s', async (_, fails) => {
    await openThenComplete()
    set('Time', '16:00')
    await save()
    await refused()
    expect(says()).toBe('Tomorrow 16:00, every day')

    const answer = holdAnswer(fails ? () => Promise.reject(new Error('disk full')) : undefined)
    await userEvent.click(screen.getByRole('button', { name: 'Use mine' }))
    await userEvent.type(field('Description'), 'Ferns')
    await answer()
    await waitFor(() => expect(screen.queryByText(/^Not saved/)).toBeNull())
    expect(says()).toBe('Tomorrow 16:00, every day')
  })
})

it('closes on a double click on Save, also when a repeat starts later than asked', async () => {
  const { id, release } = await openWithSlowWrite('Send invoice 2030-01-07 every mon') // a Monday
  await userEvent.click(await screen.findByRole('button', { name: 'Later (1)' }))
  await openTask(/^Send invoice/)
  await userEvent.click(screen.getByRole('button', { name: 'Thursday' }))
  await userEvent.click(screen.getByRole('button', { name: 'Monday' }))
  await save()
  await save()
  await release()
  await closed()
  await waitFor(() => expect(screen.getByText('Thu 10 Jan 2030, every thu')).toBeTruthy())
  expect(screen.queryByRole('alert')).toBeNull()
  expect(await journal.tasks()).toMatchObject([{ id, schedule: { date: '2030-01-10' } }])
})

it.each([
  ['Cancel', () => cancel()],
  ['Escape', () => userEvent.keyboard('{Escape}')],
])('closes on %s while it is being saved', async (_, leaveIt) => {
  const { release } = await openWithSlowWrite()
  await describeTask('First')
  await userEvent.type(field('Description'), ' and more')
  await leaveIt()
  expect(screen.queryByRole('form')).toBeNull()
  await release()
  expect(await screen.findByText('First')).toBeTruthy()
  expect(await journal.tasks()).toMatchObject([{ details: 'First' }])
})

it.each<[string, (id: string) => Promise<unknown>, Journal['editTask']?]>([
  ['saved it', async () => {}],
  ['was refused for a newer line', (id) => changeTask(id, { details: 'Ask Ana.' })],
  ['found it completed', (id) => journal.complete(id, null, null)],
  ['failed', async () => {}, () => Promise.reject(new Error('disk full'))],
])('leaves the choice a newer edit asks for alone when a cancelled one %s', async (_, meanwhile, edit) => {
  const id = await add('[] Send invoice')
  open()
  await openTask()
  await meanwhile(id)
  const answer = holdAnswer(edit)
  await userEvent.type(field('Description'), 'First')
  await save()
  await cancel()

  await openTask()
  await userEvent.type(field('Description'), 'Second')
  const undone = (await journal.log(today, today)).at(0)
  if (undone) await journal.undo(undone)
  await changeTask(id, { details: 'Include reference 313' })
  await save()
  const asks = (await refused()).textContent
  expect(asks).toContain('DescriptionInclude reference 313')
  await answer()
  expect(screen.getByRole('alert').textContent).toBe(asks)
  expect(holds('Description')).toBe('Second')
  expect(await journal.tasks()).toMatchObject([{ details: 'Include reference 313' }])
})

describe('a task being edited when the day turns', () => {
  let user: ReturnType<typeof userEvent.setup>
  let database: ReturnType<typeof openTestDatabase>
  const click = async (name: string | RegExp) => {
    await user.click(screen.getByRole('button', { name }))
    await pass(100)
  }
  const type = (name: string, text: string) => user.type(field(name), text)
  const midnight = () => pass(31_000)
  /** The words of every task on screen, or its editor's name, with Later where it begins. */
  const listed = () =>
    [...screen.getByRole('main').querySelectorAll('[aria-expanded], li')]
      .filter((row) => row.querySelector('[aria-expanded]') === null)
      .map((row) => row.querySelector('form')?.getAttribute('aria-label') ?? row.textContent)

  beforeEach(async () => {
    vi.useFakeTimers({ now: new Date(2030, 0, 7, 23, 59, 45) }) // a Monday
    // Testing Library waits on the clock after every event, and moves only Jest's.
    vi.stubGlobal('jest', { advanceTimersByTime: vi.advanceTimersByTime })
    user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    database = openTestDatabase()
    journal = createJournal(database)
  })
  afterEach(() => void vi.unstubAllGlobals())

  /** Leaves two versions of a description to choose from, across midnight. */
  async function refuse() {
    const id = await add('[] Send invoice tomorrow')
    open()
    await pass(100)
    await click('Later (1)')
    await click(/^Send invoice/)
    await type('Description', 'Stored first')
    vi.spyOn(journal, 'projects').mockRejectedValueOnce(new Error('disk busy'))
    await click('Save')
    expect(cannotRefresh()).toBeTruthy()
    await click(/^Send invoice/)
    await type('Description', 'Second draft')
    await click('Save')
    expect(screen.getByText('Stored first')).toBeTruthy()

    const writes = vi.spyOn(database, 'write')
    await midnight()
    expect(writes).not.toHaveBeenCalled()
    expect(listed()).toEqual(['Edit Send invoice'])
    expect(holds('Description')).toBe('Second draft')
    expect(screen.getByText('Stored first')).toBeTruthy()
    return id
  }

  it('moves to To do with both versions, and saves the one typed once that is chosen', async () => {
    await refuse()
    expect(await journal.tasks()).toMatchObject([{ details: 'Stored first' }])
    await click('Use mine')
    expect(screen.queryByRole('form')).toBeNull()
    expect(await journal.tasks()).toMatchObject([
      { text: 'Send invoice', details: 'Second draft', schedule: { date: '2030-01-08' } },
    ])
  })

  it('leaves the stored version when it is cancelled', async () => {
    await refuse()
    await click('Cancel')
    expect(section('To do').getByText('Stored first')).toBeTruthy()
    expect(await journal.tasks()).toMatchObject([{ details: 'Stored first' }])
  })

  it('asks again when the same field changes once more', async () => {
    const id = await refuse()
    await changeTask(id, { details: 'Stored later' })
    await click('Use mine')
    expect(screen.getByText('Stored later')).toBeTruthy()
    expect(await journal.tasks()).toMatchObject([{ details: 'Stored later' }])
    await click('Use mine')
    expect(await journal.tasks()).toMatchObject([{ details: 'Second draft' }])
  })

  it('keeps what is typed about each task, and the caret where it is', async () => {
    for (const line of ['Call Ana', 'Send invoice tomorrow', 'Book flight tomorrow 09:00', 'Plan 2030 in 3 days']) {
      await add(`[] ${line}`)
    }
    open()
    await pass(100)
    await click('Later (3)')
    for (const [task, text] of [['Plan 2030', 'Ask Rui.'], ['Send invoice', 'Reference 313'], ['Call Ana', 'At noon']]) {
      await user.click(screen.getByRole('button', { name: new RegExp(`^${task}`) }))
      await user.type(within(screen.getByRole('form', { name: `Edit ${task}` })).getByLabelText('Description'), text)
    }
    const typing = document.activeElement as HTMLTextAreaElement
    typing.setSelectionRange(2, 2)
    await midnight()

    expect(listed()).toEqual([
      'Book flightToday 09:00',
      'Edit Send invoice',
      'Edit Call Ana',
      'Later (1)',
      'Edit Plan 2030',
    ])
    expect(document.activeElement).toBe(typing)
    await user.keyboard(' 12')
    expect(screen.getAllByLabelText<HTMLTextAreaElement>('Description').map(({ value }) => value)).toEqual([
      'Reference 313',
      'At 12 noon',
      'Ask Rui.',
    ])
  })

  it('goes on in the field being typed in when that task is the one that moves', async () => {
    await add('[] Call Ana')
    await add('[] Send invoice tomorrow')
    open()
    await pass(100)
    await click('Later (1)')
    await click(/^Send invoice/)
    await type('Description', 'Ask Rui.')
    await midnight()
    expect(listed()).toEqual(['Edit Send invoice', 'Call Ana'])
    await user.keyboard(' Then send.')
    await click('Save')
    expect(await journal.tasks()).toMatchObject([{ details: 'Ask Rui. Then send.' }, { text: 'Call Ana' }])
  })

  it('empties the fields that were emptied, and keeps what a repeat counts from', async () => {
    const id = await add('[] Review #acme today every 2 days')
    await changeTask(id, { details: 'Ask Rui.' })
    await journal.complete(id, '2030-01-07', null)
    const before = (await journal.tasks())[0]
    open()
    await pass(100)
    await click('Later (1)')
    await click(/^Review/)
    await user.clear(field('Description'))
    vi.setSystemTime(new Date(2030, 0, 8, 23, 59, 45))
    await midnight()
    expect(listed()).toEqual(['Edit Review'])
    await click('Save')
    expect(await journal.tasks()).toEqual([{ ...before, details: null }])
    expect(await journal.log('2030-01-07', '2030-01-09')).toMatchObject([{ text: 'Review', day: '2030-01-07' }])
  })

  it.each<[string, (id: string) => Promise<unknown>]>([
    ['completed', (id) => journal.complete(id, '2030-01-08', null)],
    ['deleted', (id) => journal.remove('task', id)],
  ])('keeps what is typed about one that was %s meanwhile until it is cancelled', async (how, change) => {
    const id = await add('[] Send invoice tomorrow')
    open()
    await pass(100)
    await click('Later (1)')
    await click(/^Send invoice/)
    await type('Description', 'Ask Rui.')
    await change(id)
    await comeBack()
    await midnight()
    expect(listed()).toEqual(['Edit Send invoice'])
    await click('Save')
    expect(screen.getByRole('alert').textContent).toContain(`${how} in the meantime`)
    expect(holds('Description')).toBe('Ask Rui.')
    await click('Cancel')
    expect(section('To do').getByText('Nothing to do.')).toBeTruthy()
    expect(await journal.tasks()).toEqual([])
  })

  it.each([
    ['another day is on screen', () => click('Previous day')],
    ['a search hides it', () => user.type(screen.getByRole('searchbox'), 'zzz')],
  ])('keeps what is typed while %s', async (_, leaveIt) => {
    await add('[] Send invoice tomorrow')
    open()
    await pass(100)
    await click('Later (1)')
    await click(/^Send invoice/)
    await type('Description', 'Ask Rui.')
    await leaveIt()
    await midnight()
    expect(screen.queryByRole('form')).toBeNull()
    await click('Show')
    expect(listed()).toEqual(['Edit Send invoice'])
    expect(holds('Description')).toBe('Ask Rui.')
  })

  it('stays in sight when the Mac travels back to the day before, also with Later closed', async () => {
    await add('[] Send invoice today')
    await add('[] Plan 2030 in 3 days')
    open()
    await pass(100)
    await click(/^Send invoice/)
    await type('Description', 'Ask Rui.')
    vi.setSystemTime(new Date(2030, 0, 6, 23))
    await comeBack()
    await pass(100)
    expect(section('To do').getByText('Nothing to do.')).toBeTruthy()
    expect(listed()).toEqual(['Later (2)', 'Edit Send invoice'])
    await click('Later (2)')
    expect(listed()).toEqual(['Later (2)', 'Edit Send invoice', 'Plan 2030Thu 10 Jan'])
    await click('Later (2)')
    expect(listed()).toEqual(['Later (2)', 'Edit Send invoice'])
    expect(holds('Description')).toBe('Ask Rui.')
    await click('Cancel')
    expect(listed()).toEqual(['Later (2)'])
  })
})

const editNote = async (line: string) => {
  await userEvent.click(await screen.findByRole('button', { name: 'Send invoice' }))
  const input = screen.getByRole('textbox', { name: 'Edit Send invoice' })
  await userEvent.clear(input)
  await userEvent.type(input, `${line}{Enter}`)
}
const makeTask = () => userEvent.click(screen.getByRole('button', { name: 'Make Send invoice a task' }))

it('makes a task of the note just saved, though the refresh after it failed', async () => {
  await add('Send invoice')
  open()
  await screen.findByText('Send invoice')
  const reads = failRefreshes()
  await editNote('Send invoice 313 #acme tomorrow')
  await waitFor(() => expect(cannotRefresh()).toBeTruthy())
  await makeTask()
  expect(await screen.findByText('Now a task.')).toBeTruthy()
  reads.mockRestore()
  expect(await journal.tasks()).toMatchObject([
    { text: 'Send invoice 313', project: 'acme', schedule: { date: shiftDay(today, 1) } },
  ])
  expect(await logged()).toEqual([])
})

const noteLine = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'Edit Send invoice' })
const saveNote = async (id: string, line: string) => {
  const item = (await journal.log(today, today)).find((item) => item.id === id)!
  return journal.editNote(id, parseEntry(line, new Date())!, item)
}

it('asks before a note edited from an older row replaces what was just saved', async () => {
  await add('Send invoice')
  open()
  await screen.findByText('Send invoice')
  const reads = failRefreshes()
  await editNote('Send invoice 313')
  await waitFor(() => expect(cannotRefresh()).toBeTruthy())
  reads.mockRestore()
  const edits = vi.spyOn(journal, 'editNote')

  await userEvent.click(screen.getByRole('button', { name: 'Send invoice' }))
  await userEvent.type(noteLine(), ' #acme{Enter}')
  expect(await screen.findByText('Send invoice 313')).toBeTruthy()
  // Neither saving again nor leaving the line is an answer.
  await userEvent.type(noteLine(), '{Enter}')
  await userEvent.click(entryLine())
  expect(edits).toHaveBeenCalledTimes(2)
  expect(noteLine().value).toBe('Send invoice #acme')
  expect(await logged()).toEqual(['Send invoice 313'])

  await userEvent.type(noteLine(), ' 313{Enter}')
  await userEvent.clear(noteLine())
  await userEvent.type(noteLine(), 'Send invoice 313 #acme')
  await userEvent.click(screen.getByRole('button', { name: 'Use mine' }))
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Use mine' })).toBeNull())
  expect(await journal.log(today, today)).toMatchObject([{ text: 'Send invoice 313', project: 'acme' }])
})

it('leaves the newer note when an edit that was refused is cancelled', async () => {
  const id = await add('Send invoice')
  open()
  await screen.findByText('Send invoice')
  await saveNote(id, 'Send invoice 313')
  await editNote('Call Ana')
  await userEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
  expect(await screen.findByRole('button', { name: 'Send invoice 313' })).toBeTruthy()
  expect(await logged()).toEqual(['Send invoice 313'])
})

it('asks before what is typed after [] takes the place of a newer note', async () => {
  const id = await add('Send invoice')
  open()
  await screen.findByText('Send invoice')
  await saveNote(id, 'Send invoice 313')
  await editNote('[[] Call Ana today')
  expect(await screen.findByText('Send invoice 313')).toBeTruthy()
  expect(await journal.tasks()).toEqual([])
  await userEvent.click(screen.getByRole('button', { name: 'Use mine' }))
  expect(await section('To do').findByText('Call Ana')).toBeTruthy()
  expect(screen.getByText('Now a task.')).toBeTruthy()
  expect(await journal.tasks()).toMatchObject([{ text: 'Call Ana', schedule: { date: today } }])
  expect(await logged()).toEqual([])
})

it('keeps what is typed about a note deleted meanwhile until it is cancelled', async () => {
  const id = await add('Send invoice')
  open()
  await userEvent.click(await screen.findByRole('button', { name: 'Send invoice' }))
  await userEvent.type(noteLine(), ' 313')
  await journal.remove('note', id)
  await comeBack()
  await userEvent.type(noteLine(), '{Enter}')
  expect(await screen.findByText(/^Not saved: this note was deleted/)).toBeTruthy()
  expect(noteLine().value).toBe('Send invoice 313')
  await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(await section('Done').findByText('Nothing logged on this day.')).toBeTruthy()
  expect(await logged()).toEqual([])
})

/** Has the next change of a note fail once `fail` is called. */
function failEdit() {
  let fail = () => {}
  vi.spyOn(journal, 'editNote').mockImplementationOnce(
    () => new Promise((_, reject) => (fail = () => reject(new Error('disk full')))),
  )
  return () => act(async () => fail())
}

it('keeps a note open with what was typed when it cannot be saved', async () => {
  await add('Send invoice')
  open()
  await screen.findByText('Send invoice')
  const fail = failEdit()
  await editNote('Send invoice 313')
  // Leaving the line while it is being saved does not save it twice.
  await userEvent.click(entryLine())
  await fail()
  expect(await screen.findByText('That did not work: disk full')).toBeTruthy()
  expect(noteLine().value).toBe('Send invoice 313')
  expect(journal.editNote).toHaveBeenCalledTimes(1)
  await userEvent.type(noteLine(), '{Enter}')
  expect(await screen.findByRole('button', { name: 'Send invoice 313' })).toBeTruthy()
  expect(await logged()).toEqual(['Send invoice 313'])
})

const search = () => screen.getByRole('searchbox', { name: 'Search' })
const previousDay = () => screen.getByRole('button', { name: 'Previous day' })

describe('a note that could not be saved on the way to something else', () => {
  beforeEach(async () => {
    await add('Send invoice')
    open()
    await userEvent.click(await screen.findByRole('button', { name: 'Send invoice' }))
    await userEvent.type(noteLine(), ' 313')
  })

  /** It is out of sight, said to be there, and back with what was typed when asked for. */
  async function isKept() {
    expect(await screen.findByText('A note is not saved.')).toBeTruthy()
    expect(screen.queryByRole('textbox', { name: 'Edit Send invoice' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Show' }))
    await screen.findByRole('textbox', { name: 'Edit Send invoice' })
    expect(noteLine().value).toBe('Send invoice 313')
    expect(screen.queryByText('A note is not saved.')).toBeNull()
    await userEvent.type(noteLine(), '{Enter}')
    expect(await screen.findByRole('button', { name: 'Send invoice 313' })).toBeTruthy()
  }

  it('is kept when that fails after the click', async () => {
    const fail = failEdit()
    await userEvent.click(previousDay())
    expect(screen.queryByText('A note is not saved.')).toBeNull()
    await fail()
    expect(screen.getByText('That did not work: disk full')).toBeTruthy()
    await isKept()
  })

  it('is kept when that fails between the press and the click', async () => {
    const fail = failEdit()
    const user = userEvent.setup()
    await user.pointer({ keys: '[MouseLeft>]', target: previousDay() })
    await fail()
    expect(screen.queryByText('A note is not saved.')).toBeNull()
    await user.pointer({ keys: '[/MouseLeft]', target: previousDay() })
    await isKept()
  })

  it('is kept when a search hides it', async () => {
    const fail = failEdit()
    await userEvent.click(search())
    await fail()
    await userEvent.type(search(), 'x')
    await isKept()
  })

  it('does not take the focus from what is being typed when it is back in sight', async () => {
    const fail = failEdit()
    await userEvent.click(search())
    await fail()
    await userEvent.type(search(), 'x{Backspace}')
    expect(noteLine().value).toBe('Send invoice 313')
    expect(document.activeElement).toBe(search())
  })

  it('leaves the entry line to what is spoken when that brings it back in sight', async () => {
    const fail = failEdit()
    await userEvent.click(previousDay())
    await fail()
    send({ kind: 'speak' })
    await screen.findByRole('textbox', { name: 'Edit Send invoice' })
    expect(document.activeElement).toBe(entryLine())
  })
})

describe('a task being edited while something else is looked at', () => {
  const notice = 'A task is still being edited.'
  const show = () => userEvent.click(screen.getByRole('button', { name: 'Show' }))
  const editor = () => screen.queryByRole('form', { name: 'Edit Send invoice' })

  /** Opens a journal with two tasks, and types about the one to send. */
  async function openAndType() {
    await add('[] Send invoice')
    await add('[] Call Ana')
    open()
    await openTask()
    await userEvent.type(field('Description'), 'Ask Rui.')
  }

  /** It is out of sight, said to be there, and back with what was typed when asked for. */
  async function isKept() {
    expect(screen.getByText(notice)).toBeTruthy()
    expect(editor()).toBeNull()
    await show()
    expect(editor()).toBeTruthy()
    expect(screen.queryByText(notice)).toBeNull()
    expect(holds('Description')).toBe('Ask Rui.')
    expect(await journal.tasks()).toMatchObject([{ details: null }, { details: null }])
    await save()
    await closed()
    expect(await screen.findByText('Ask Rui.')).toBeTruthy()
  }

  it('is kept when a search finds other tasks', async () => {
    await openAndType()
    await userEvent.type(search(), 'ana')
    expect(screen.getByRole('button', { name: 'Call Ana' })).toBeTruthy()
    await isKept()
  })

  it('is kept when a search finds nothing', async () => {
    await openAndType()
    await userEvent.type(search(), 'zzz')
    expect(await screen.findByText('Nothing found.')).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'To do' })).toBeNull()
    await isKept()
  })

  it('is kept on another day, and through a search there', async () => {
    await openAndType()
    await userEvent.click(previousDay())
    expect(screen.queryByRole('heading', { name: 'To do' })).toBeNull()
    await userEvent.type(search(), 'ana')
    await isKept()
  })

  it('stays open when the search finds it, and when that is cleared', async () => {
    await openAndType()
    await userEvent.type(search(), 'invoice')
    expect(editor()).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Send invoice' })).toBeNull()
    expect(screen.queryByText(notice)).toBeNull()
    await userEvent.clear(search())
    expect(screen.getAllByRole('form')).toHaveLength(1)
    expect(holds('Description')).toBe('Ask Rui.')
    expect(document.activeElement).toBe(search())
  })

  it('is kept when it was opened from a search', async () => {
    await add('[] Send invoice in 3 days')
    open()
    await screen.findByRole('button', { name: 'Later (1)' })
    await userEvent.type(search(), 'invoice')
    await openTask(/^Send invoice/)
    await userEvent.type(field('Description'), 'Ask Rui.')
    await userEvent.clear(search())
    expect(editor()).toBeTruthy()
    expect(holds('Description')).toBe('Ask Rui.')
  })

  it('is scrolled to and has the focus when Show brings it back', async () => {
    await openAndType()
    await userEvent.type(search(), 'ana')
    const scrolled = vi.spyOn(Element.prototype, 'scrollIntoView')
    await show()
    expect(document.activeElement).toBe(field('Task'))
    expect(scrolled.mock.contexts).toContain(editor())
  })

  it('is found by what is stored since as well as by what it was', async () => {
    const id = await add('[] Send invoice')
    open()
    await openTask()
    await userEvent.type(field('Description'), 'Ask Rui.')
    await changeTask(id, { text: 'Pay Ana' })
    await comeBack()
    for (const term of ['pay', 'invoice']) {
      await userEvent.clear(search())
      await userEvent.type(search(), term)
      expect(editor()).toBeTruthy()
      expect(holds('Description')).toBe('Ask Rui.')
    }
  })

  it('closes out of sight once its save is done', async () => {
    const { release } = await openWithSlowWrite()
    await describeTask('First')
    await userEvent.type(search(), 'zzz')
    expect(screen.getByText(notice)).toBeTruthy()
    await release()
    await waitFor(() => expect(screen.queryByText(notice)).toBeNull())
    await userEvent.clear(search())
    expect(await screen.findByText('First')).toBeTruthy()
    expect(screen.queryByRole('form')).toBeNull()
  })

  it('has the choice it asks for when it was refused out of sight', async () => {
    const id = await add('[] Send invoice')
    open()
    await openTask()
    await changeTask(id, { details: 'Include reference 313' })
    const answer = holdAnswer()
    await userEvent.type(field('Description'), 'Ask Rui.')
    await save()
    await userEvent.click(previousDay())
    await answer()
    await show()
    expect((await refused()).textContent).toContain('DescriptionInclude reference 313')
    expect(holds('Description')).toBe('Ask Rui.')
  })
})

it.each<[string, (id: string) => Promise<unknown>]>([
  ['deleted', (id) => journal.remove('note', id)],
  [
    'made a task and changed',
    async (id) => {
      await journal.makeTask(id)
      await reschedule(id, 'in 3 days')
    },
  ],
])('leaves a note that was %s since it was read as it is when asked for a task', async (_, change) => {
  const id = await add('Send invoice')
  open()
  await screen.findByText('Send invoice')
  await change(id)
  const stored = async () => [await journal.tasks(), await journal.log(today, today)]
  const before = await stored()
  await makeTask()
  expect(await section('Done').findByText('Nothing logged on this day.')).toBeTruthy()
  expect(screen.queryByText('Now a task.')).toBeNull()
  expect(await stored()).toEqual(before)
})

it('says what an action did beside a refresh that fails, until the window is left', async () => {
  await add('Send invoice')
  open()
  const makeTask = await screen.findByRole('button', { name: 'Make Send invoice a task' })
  const reads = failRefreshes()
  await userEvent.click(makeTask)
  await waitFor(() => expect(cannotRefresh()).toBeTruthy())
  expect(screen.getByText('Now a task.')).toBeTruthy()

  reads.mockRestore()
  await comeBack()
  expect(await section('To do').findByText('Send invoice')).toBeTruthy()
  expect(cannotRefresh()).toBeNull()
  expect(screen.getByText('Now a task.')).toBeTruthy()
  leave()
  expect(screen.queryByText('Now a task.')).toBeNull()
})

it('still says what failed while the window was away when it comes back', async () => {
  journal.complete = () => Promise.reject(new Error('disk full'))
  open()
  await section('To do').findByText('Nothing to do.')
  leave()
  send({ kind: 'complete', id: 'any', date: today, time: '15:00' })
  expect(await screen.findByText('That did not work: disk full')).toBeTruthy()
  await comeBack()
  await act(async () => {})
  expect(screen.getByText('That did not work: disk full')).toBeTruthy()
})

/** Has every request to set the reminders wait for the answer the test gives. */
function holdReminders() {
  const held: { texts: string[]; answer: (allowed: boolean) => Promise<void>; fail: () => Promise<void> }[] = []
  desktop.syncReminders.mockImplementation(
    (reminders) =>
      new Promise((resolve, reject) => {
        held.push({
          texts: reminders.map(({ text, time }) => `${text} ${time}`),
          answer: (allowed) => act(async () => resolve(allowed)),
          // Tauri rejects with the string a command failed with.
          fail: () => act(async () => reject('too many')),
        })
      }),
  )
  return held
}
const remindersOff = () => screen.queryByText('Reminders are off in System Settings › Notifications.')
const remindersFailed = () => screen.queryByText('Could not set every reminder: too many')
const tomorrow = shiftDay(today, 1)

it('says reminders are off only while macOS does not allow them', async () => {
  await add(`[] Call Ana ${tomorrow} 15:00`)
  const held = holdReminders()
  open()
  await waitFor(() => expect(held).toHaveLength(1))
  await held[0].answer(false)
  expect(remindersOff()).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()

  // They may have been allowed while the window was away.
  await comeBack()
  await waitFor(() => expect(held).toHaveLength(2))
  await held[1].answer(true)
  expect(remindersOff()).toBeNull()
  await comeBack()
  expect(held).toHaveLength(2)
})

it('keeps a change whose reminder fails, and tries again with the journal as it is then', async () => {
  const held = holdReminders()
  open()
  await waitFor(() => expect(held).toHaveLength(1))
  await held[0].answer(true)
  await userEvent.type(entryLine(), `[[] Call Ana ${tomorrow} 15:00{Enter}`)
  await waitFor(() => expect(held).toHaveLength(2))
  await held[1].fail()
  expect(remindersFailed()).toBeTruthy()
  expect(remindersOff()).toBeNull()
  expect(screen.queryByText(/That did not work/)).toBeNull()
  expect(lineSays()).toBe('')
  expect(await journal.tasks()).toHaveLength(1)

  // Changed where the window could not see it.
  await add(`[] Pay rent ${tomorrow} 16:00`)
  await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
  await waitFor(() => expect(held).toHaveLength(3))
  expect(held[2].texts).toEqual(['Call Ana 15:00', 'Pay rent 16:00'])
  await held[2].answer(true)
  expect(remindersFailed()).toBeNull()
  expect(await journal.tasks()).toHaveLength(2)
})

it.each<[string, (request: ReturnType<typeof holdReminders>[number]) => Promise<void>]>([
  ['is not allowed', ({ answer }) => answer(false)],
  ['fails', ({ fail }) => fail()],
])('ignores an older request for reminders that %s after a newer one', async (_, end) => {
  await add(`[] Call Ana ${tomorrow} 15:00`)
  const held = holdReminders()
  open()
  await userEvent.click(await screen.findByRole('button', { name: 'Later (1)' }))
  await userEvent.click(screen.getByRole('checkbox', { name: 'Complete Call Ana' }))
  await waitFor(() => expect(held.map(({ texts }) => texts)).toEqual([['Call Ana 15:00'], []]))
  await held[1].answer(true)
  await end(held[0])
  expect(remindersOff()).toBeNull()
  expect(remindersFailed()).toBeNull()
})

it.each(['log', 'projects'] as const)('reminds of what Siri added though the %s cannot be read', async (read) => {
  open()
  await waitFor(() => expect(desktop.syncReminders).toHaveBeenCalledTimes(1))
  const reads = failRefreshes(read)
  send({ kind: 'add', text: 'Task Phone tomorrow 11:00' })
  await waitFor(() => expect(desktop.syncReminders).toHaveBeenCalledTimes(2))
  const saved = await journal.tasks()
  expect(saved).toHaveLength(1)
  expect(desktop.syncReminders).toHaveBeenLastCalledWith([
    { id: saved[0].id, text: 'Phone', date: tomorrow, time: '11:00' },
  ])
  await waitFor(() => expect(cannotRefresh()).toBeTruthy())

  // Only the screen was behind.
  reads.mockRestore()
  await refresh()
  expect(await screen.findByText('Phone')).toBeTruthy()
  expect(cannotRefresh()).toBeNull()
  expect(desktop.syncReminders).toHaveBeenCalledTimes(2)
  expect(await journal.tasks()).toEqual(saved)
})

it.each(['log', 'projects'] as const)('drops the reminder of a completed task though the %s cannot be read', async (read) => {
  await add(`[] Call Ana ${tomorrow} 15:00`)
  const held = holdReminders()
  open()
  await userEvent.click(await screen.findByRole('button', { name: 'Later (1)' }))
  failRefreshes(read)
  await userEvent.click(screen.getByRole('checkbox', { name: 'Complete Call Ana' }))
  await waitFor(() => expect(held.map(({ texts }) => texts)).toEqual([['Call Ana 15:00'], []]))
})

it.each(['log', 'projects'] as const)('moves a reminder with its task though the %s cannot be read', async (read) => {
  await add(`[] Call Ana ${tomorrow} 15:00`)
  const held = holdReminders()
  open()
  await userEvent.click(await screen.findByRole('button', { name: 'Later (1)' }))
  await userEvent.click(screen.getByRole('button', { name: /^Call Ana/ }))
  set('Time', '16:00')
  failRefreshes(read)
  await save()
  await waitFor(() => expect(held.map(({ texts }) => texts)).toEqual([['Call Ana 15:00'], ['Call Ana 16:00']]))
})

it.each(['before', 'after'])('sets no reminders from an older read that lands %s the newest', async (when) => {
  failRefreshes('projects')
  const reminders = holdReminders()
  const reads = holdRefreshes()
  open()
  await add(`[] Call Ana ${tomorrow} 15:00`)
  await comeBack()
  const [older, newest] = reads
  for (const read of when === 'before' ? [older, newest] : [newest, older]) await read.land()
  expect(reminders.map(({ texts }) => texts)).toEqual([['Call Ana 15:00']])
})

it('leaves the reminders as they are while the tasks cannot be read', async () => {
  await add(`[] Call Ana ${tomorrow} 15:00`)
  const held = holdReminders()
  open()
  await waitFor(() => expect(held).toHaveLength(1))
  failRefreshes('projects')
  const reads = failRefreshes()
  await add(`[] Pay rent ${tomorrow} 16:00`)
  await comeBack()
  expect(cannotRefresh()).toBeTruthy()
  expect(held).toHaveLength(1)

  reads.mockRestore()
  await refresh()
  await waitFor(() => expect(held).toHaveLength(2))
  expect(held[1].texts).toEqual(['Call Ana 15:00', 'Pay rent 16:00'])
})

it('keeps trying for reminders macOS did not take though the rest cannot be read', async () => {
  await add(`[] Call Ana ${tomorrow} 15:00`)
  failRefreshes('projects')
  const held = holdReminders()
  open()
  await waitFor(() => expect(held).toHaveLength(1))
  await held[0].answer(false)
  expect(remindersOff()).toBeTruthy()

  await comeBack()
  await waitFor(() => expect(held).toHaveLength(2))
  await held[1].fail()
  expect(remindersFailed()).toBeTruthy()
  expect(cannotRefresh()).toBeTruthy()

  await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
  await waitFor(() => expect(held).toHaveLength(3))
  await held[2].answer(true)
  expect(remindersFailed()).toBeNull()
  expect(remindersOff()).toBeNull()
  await comeBack()
  expect(held.map(({ texts }) => texts)).toEqual(Array(3).fill(['Call Ana 15:00']))
  expect(await journal.tasks()).toHaveLength(1)
})

it('leaves a task alone when the reminder answered is of its former time', async () => {
  const id = await add(`[] Call Ana ${tomorrow} 16:00`)
  open()
  send({ kind: 'complete', id, date: tomorrow, time: '15:00' })
  await act(async () => {})
  expect(await journal.tasks()).toMatchObject([{ text: 'Call Ana', schedule: { time: '16:00' } }])
  expect(await journal.log(today, today)).toEqual([])
})

/** Has every check and update wait for the end the test gives it. */
function holdUpdates() {
  const held: { answer: (version: string | null) => Promise<void>; fail: () => Promise<void> }[] = []
  const hold = () =>
    new Promise<never>((resolve, reject) => {
      held.push({
        answer: (version) => act(async () => resolve(version as never)),
        // Tauri rejects with the string a command failed with.
        fail: () => act(async () => reject('too slow')),
      })
    })
  desktop.checkForUpdate.mockImplementation(hold)
  desktop.installUpdate.mockImplementation(hold)
  return held
}
const updateButton = () => screen.queryByRole('button', { name: 'Update to 0.24.0 and restart' })
const status = () => screen.getByRole('status').textContent!.trim()

it('stops checking for updates when that fails, and can check again', async () => {
  const held = holdUpdates()
  open()
  send({ kind: 'checkForUpdate' })
  expect(status()).toBe('Checking for updates…')
  await held[0].fail()
  expect(status()).toBe('That did not work: too slow')

  send({ kind: 'checkForUpdate' })
  expect(status()).toBe('Checking for updates…')
  await held[1].answer('0.24.0')
  expect(status()).toBe('')
  expect(updateButton()).toBeTruthy()
  expect(desktop.installUpdate).not.toHaveBeenCalled()
})

it('says when this is the latest version', async () => {
  open()
  send({ kind: 'checkForUpdate' })
  await waitFor(() => expect(status()).toBe('This is the latest version.'))
  expect(updateButton()).toBeNull()
})

it('checks once however often it is asked meanwhile', async () => {
  const held = holdUpdates()
  open()
  send({ kind: 'checkForUpdate' })
  leave()
  send({ kind: 'checkForUpdate' })
  expect(held).toHaveLength(1)
  expect(status()).toBe('Checking for updates…')
  await held[0].answer(null)
  expect(status()).toBe('This is the latest version.')
})

it('offers a failed update again, and installs it once however often it is pressed', async () => {
  const held = holdUpdates()
  open()
  send({ kind: 'checkForUpdate' })
  await held[0].answer('0.24.0')

  const button = updateButton()!
  act(() => {
    button.click()
    button.click()
  })
  expect(desktop.installUpdate).toHaveBeenCalledTimes(1)
  expect(updateButton()).toBeNull()
  // Neither leaving nor another check says it is over.
  leave()
  await comeBack()
  send({ kind: 'checkForUpdate' })
  expect(desktop.checkForUpdate).toHaveBeenCalledTimes(1)
  expect(status()).toBe('Updating…')

  await held[1].fail()
  expect(status()).toBe('That did not work: too slow')
  await userEvent.click(updateButton()!)
  expect(status()).toBe('Updating…')
  expect(desktop.installUpdate).toHaveBeenCalledTimes(2)
})

it('says what else failed during an update', async () => {
  const held = holdUpdates()
  journal.complete = () => Promise.reject(new Error('disk full'))
  open()
  send({ kind: 'checkForUpdate' })
  send({ kind: 'complete', id: 'any', date: today, time: '15:00' })
  await waitFor(() => expect(status()).toBe('Checking for updates… That did not work: disk full'))
  await held[0].answer('0.24.0')
  expect(status()).toBe('That did not work: disk full')
})

it('offers no update that turned out to be gone', async () => {
  const held = holdUpdates()
  open()
  send({ kind: 'checkForUpdate' })
  await held[0].answer('0.24.0')
  await userEvent.click(updateButton()!)
  await held[1].answer(null)
  expect(status()).toBe('This is the latest version.')
  expect(updateButton()).toBeNull()
})
