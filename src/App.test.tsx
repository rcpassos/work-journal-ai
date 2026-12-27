// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import App from './App'
import type { Desktop, Message } from './desktop'
import { dayOf, shiftDay } from './journal/days'
import { parseEntry, parseTask } from './journal/entry'
import { createJournal, type Journal } from './journal/journal'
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

it('says a stopped task starts again after the last day it was done', async () => {
  const id = await add('[] Review every day')
  await journal.complete(id, today, null)
  await journal.editTask(id, { ...parseTask('Review today', new Date())!, details: null })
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
  await journal.editTask(id, { text: 'Send invoice', project: null, details: 'Ask Rui.', schedule: null })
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
  await journal.editTask(untagged, { text: 'Fix null pointer', project: null, details: 'Ask Rui.', schedule: null })
  const tagged = await add('[] Send invoice')
  await journal.editTask(tagged, { text: 'Send invoice', project: 'acme', details: 'Null VAT.', schedule: null })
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

it('adds what a Siri Shortcut heard', async () => {
  open()
  send({ kind: 'add', text: 'Corrigi o erro do login.' })
  expect(await section('Done').findByText('Corrigi o erro do login')).toBeTruthy()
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
