import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import Sql from '@tauri-apps/plugin-sql'
import type { Database, Reminder } from './journal/journal'

/** Must match `Message` in `src-tauri/src/lib.rs`. */
export type Message =
  | { kind: 'speak' }
  | { kind: 'add'; text: string }
  | { kind: 'complete'; id: string; date: string; time: string }
  | { kind: 'checkForUpdate' }

/** What the app asks of the Mac it runs on. */
export interface Desktop {
  /** Hands over every message, including any from before the window was ready. */
  onMessage(handle: (message: Message) => void): () => void
  hideWindow(): Promise<void>
  /** Answers whether macOS has Dictation to start. */
  startDictation(): Promise<boolean>
  /** Does nothing when Dictation is not listening. */
  stopDictation(): Promise<void>
  copy(text: string): Promise<void>
  /**
   * Makes macOS hold these and no others. Answers whether it may show them, and
   * fails when it did not take them all, or when newer ones took over.
   */
  syncReminders(reminders: Reminder[]): Promise<boolean>
  backUp(): Promise<void>
  /** Answers the version there is to update to. Fails when the server stalls. */
  checkForUpdate(): Promise<string | null>
  /**
   * Restarts the app when it is done, so it only answers when there is nothing
   * newer any more. Fails, with nothing installed, when the server stalls.
   */
  installUpdate(): Promise<void>
}

/**
 * Rises with every request for reminders, because they can reach the Mac side in
 * another order. It starts from the clock to keep rising after a reload, which
 * the Mac side does not notice.
 */
let order = 0

export const desktop: Desktop = {
  onMessage(handle) {
    let stopped = false
    async function takeInbox() {
      if (stopped) return
      for (const message of await invoke<Message[]>('take_inbox')) handle(message)
    }
    const listening = listen('inbox', takeInbox)
    void listening.then(takeInbox)
    return () => {
      stopped = true
      void listening.then((stop) => stop())
    }
  },
  hideWindow: () => invoke('hide_window'),
  startDictation: () => invoke('start_dictation'),
  stopDictation: () => invoke('stop_dictation'),
  copy: (text) => writeText(text),
  syncReminders(reminders) {
    order = Math.max(order + 1, Date.now())
    return invoke('sync_reminders', { order, reminders })
  },
  backUp: () => invoke('back_up'),
  checkForUpdate: () => invoke('check_for_update'),
  installUpdate: () => invoke('install_update'),
}

/** Opened and migrated on the Rust side before the window exists. */
export async function openDatabase(): Promise<Database> {
  const sql = await Sql.load('sqlite:work-journal.db')
  return {
    select: (query, params) => sql.select(query, params),
    write: (statements) => invoke('write_journal', { statements }),
  }
}
