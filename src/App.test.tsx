// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import App from './App'
import type { Desktop, Message } from './desktop'
import { dayOf, shiftDay } from './journal/days'
import { parseEntry } from './journal/entry'
import { createJournal, type Journal } from './journal/journal'
import { openTestDatabase } from './journal/testing/database'

const today = dayOf(new Date())
let journal: Journal
let desktop: { [Name in keyof Desktop]: ReturnType<typeof vi.fn<Desktop[Name]>> }
let send: (message: Message) => void

beforeEach(() => {
  journal = createJournal(openTestDatabase())
  desktop = {
    onMessage: vi.fn((handle) => {
      send = (message) => act(() => handle(message))
      return () => {}
    }),
    hideWindow: vi.fn(async () => {}),
    startDictation: vi.fn(async () => true),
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
})

const open = () => render(<App journal={journal} desktop={desktop} />)
const entryLine = () => screen.getByRole('textbox', { name: 'New entry' })
const section = (title: string) => within(screen.getByRole('heading', { name: title }).parentElement!)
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

it('edits a task as the line it was typed as', async () => {
  await add('[] Send invoice')
  open()
  await userEvent.click(await screen.findByRole('button', { name: 'Send invoice' }))
  const line = screen.getByRole('textbox', { name: 'Edit Send invoice' })
  await userEvent.type(line, ' tomorrow 9:00{Enter}')
  expect(await screen.findByRole('button', { name: 'Later (1)' })).toBeTruthy()
})

it('asks before deleting', async () => {
  await add('Mistake')
  open()
  await userEvent.click(await screen.findByRole('button', { name: 'Delete Mistake' }))
  expect(await journal.log(today, today)).toHaveLength(1)
  await userEvent.click(screen.getByRole('button', { name: 'Delete?' }))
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
  expect(desktop.startDictation).toHaveBeenCalled()
  expect(document.activeElement).toBe(entryLine())

  await user.keyboard('Tarefa enviar fatura')
  await act(() => vi.advanceTimersByTimeAsync(1500))
  await user.keyboard(' hoje às 23h59.')
  expect(await journal.tasks()).toEqual([])

  await act(() => vi.advanceTimersByTimeAsync(3000))
  expect(await journal.tasks()).toMatchObject([
    { text: 'Enviar fatura', schedule: { date: today, time: '23:59' } },
  ])
  await act(() => vi.advanceTimersByTimeAsync(2500))
  expect(desktop.hideWindow).toHaveBeenCalled()
})

it('stays when it is spoken to from its own window', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  open()
  await user.click(screen.getByRole('button', { name: 'Speak an entry' }))
  await user.keyboard('Tarefa rever o contrato amanhã')
  await act(() => vi.advanceTimersByTimeAsync(8000))
  // In sight, though it is for later.
  expect(screen.getByText('Rever o contrato')).toBeTruthy()
  expect(desktop.hideWindow).not.toHaveBeenCalled()
})

it('forgets a spoken entry on Escape', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  open()
  send({ kind: 'speak' })
  await user.keyboard('Não era isto{Escape}')
  await act(() => vi.advanceTimersByTimeAsync(10_000))
  expect(await journal.log(today, today)).toEqual([])
})

it('adds what a Siri Shortcut heard', async () => {
  open()
  send({ kind: 'add', text: 'Corrigi o erro do login.' })
  expect(await section('Done').findByText('Corrigi o erro do login')).toBeTruthy()
})
