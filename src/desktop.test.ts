// @vitest-environment jsdom
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks'
import { afterEach, expect, it, vi } from 'vitest'
import { desktop } from './desktop'

afterEach(() => {
  clearMocks()
  vi.useRealTimers()
})

it('orders requests for reminders, though the clock stands still or goes back', async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 28, 10) })
  const orders: number[] = []
  mockIPC((_, payload) => void orders.push((payload as { order: number }).order))
  await desktop.syncReminders([])
  await desktop.syncReminders([])
  vi.setSystemTime(new Date(2026, 11, 28, 9))
  await desktop.syncReminders([])
  expect(orders).toEqual([...new Set(orders)].sort((a, b) => a - b))
  expect(orders).toHaveLength(3)
  expect(orders.every(Number.isInteger)).toBe(true)
})
