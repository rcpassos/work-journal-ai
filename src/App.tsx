import { useCallback, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { ChevronLeft, ChevronRight, Search } from 'lucide-react'
import type { Desktop, Message } from './desktop'
import { EntryLine, type EntryLineHandle } from './EntryLine'
import { dayOf, formatDay, monthOf, nameDay, shiftDay, weekOf } from './journal/days'
import type { Entry } from './journal/entry'
import { remindersFor, type Journal, type LogItem, type Task, type Words } from './journal/journal'
import { logAsMarkdown, standupAsMarkdown } from './journal/markdown'
import { LogRow, TaskRow, type NoteEdit } from './rows'

/** How long a spoken entry stays on screen before the window goes away. */
const SPOKEN_STAYS_MS = 2000

const LATEST = 'This is the latest version.'

interface Loaded {
  day: string
  tasks: Task[]
  log: LogItem[]
  projects: string[]
}

export default function App({ journal, desktop }: { journal: Journal; desktop: Desktop }) {
  const [today, setToday] = useState(() => dayOf(new Date()))
  const [day, setDay] = useState(today)
  const [term, setTerm] = useState('')
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  /** The tasks to remind of, which are current even when the rest cannot be read. */
  const [toRemind, setToRemind] = useState<Task[] | null>(null)
  /** How many reads were asked for. Each new one takes over from the last. */
  const [asked, setAsked] = useState(0)
  /** Why the screen does not show the latest, when it does not. */
  const [notRead, setNotRead] = useState<string | null>(null)
  /** The tasks being edited, as they were when their editors opened. */
  const [held, setHeld] = useState<Task[]>([])
  /** The notes being changed, on whatever day they are. */
  const [edits, setEdits] = useState<NoteEdit[]>([])
  const [found, setFound] = useState<LogItem[]>([])
  const [showLater, setShowLater] = useState(false)
  const [added, setAdded] = useState<string | null>(null)
  const [message, setMessage] = useState('')
  const [remindersOff, setRemindersOff] = useState(false)
  /** Why macOS does not hold every reminder, when it does not. */
  const [notReminded, setNotReminded] = useState<string | null>(null)
  const [update, setUpdate] = useState<string | null>(null)
  /** What is being done about updates, for as long as it takes. */
  const [updating, setUpdating] = useState<string | null>(null)
  const line = useRef<EntryLineHandle>(null)
  const search = useRef<HTMLInputElement>(null)

  // Whatever asks for a read, only the last to start may show its result, and
  // that one is always of the day on screen.
  useEffect(() => {
    let stale = false
    const readTasks = async () => {
      const tasks = await journal.tasks()
      if (!stale) setToRemind(tasks)
      return tasks
    }
    Promise.all([readTasks(), journal.log(day, day), journal.projects()]).then(
      ([tasks, log, projects]) => {
        if (stale) return
        setLoaded({ day, tasks, log, projects })
        setNotRead(null)
      },
      (error: unknown) => {
        if (!stale) setNotRead(reason(error))
      },
    )
    return () => {
      stale = true
    }
  }, [journal, day, asked])
  const reload = useCallback(() => setAsked((asked) => asked + 1), [])

  const hold = useCallback((task: Task) => {
    setHeld((held) => [...held, task])
    return () => setHeld((held) => held.filter((one) => one !== task))
  }, [])

  /** Does something, says so when it fails, and answers whether it was done. */
  async function run(action: () => Promise<unknown>): Promise<boolean> {
    setMessage('')
    try {
      await action()
    } catch (error) {
      setMessage(`That did not work: ${reason(error)}`)
      return false
    }
    // Apart from the action: one that is done stays done when this fails.
    reload()
    return true
  }

  /** Does something, and answers what came of it, or null when it failed. */
  async function attempt<Result>(action: () => Promise<Result>): Promise<Result | null> {
    let result: Result | null = null
    await run(async () => {
      result = await action()
    })
    return result
  }

  // One at a time: asking again while one is under way changes nothing, so no
  // answer comes after a newer one and no update is installed twice.
  const updateBusy = useRef(false)
  async function runUpdate(doing: string, action: () => Promise<void>) {
    if (updateBusy.current) return
    updateBusy.current = true
    setUpdating(doing)
    await run(action)
    updateBusy.current = false
    setUpdating(null)
  }

  const checkForUpdate = () =>
    runUpdate('Checking for updates…', async () => {
      const version = await desktop.checkForUpdate()
      setUpdate(version)
      if (version === null) setMessage(LATEST)
    })

  const installUpdate = () =>
    runUpdate('Updating…', async () => {
      await desktop.installUpdate()
      // Still running, so the version that was found is no longer offered.
      setUpdate(null)
      setMessage(LATEST)
    })

  useEffect(() => {
    let stale = false
    void (async () => {
      const items = term.trim() === '' ? [] : await journal.search(term)
      if (!stale) setFound(items)
    })()
    return () => {
      stale = true
    }
  }, [journal, term, loaded])

  // Read again whenever the window comes forward or the day turns, and follow
  // today to its next day when that is the one on screen.
  useEffect(() => {
    const refresh = () => {
      const current = dayOf(new Date())
      setToday(current)
      if (current !== today && day === today) setDay(current)
      else reload()
    }
    // What an action had to say stays until the window has been in front.
    const leave = () => setMessage('')
    const timer = setInterval(() => {
      if (dayOf(new Date()) !== today) refresh()
    }, 30_000)
    window.addEventListener('focus', refresh)
    window.addEventListener('blur', leave)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', refresh)
      window.removeEventListener('blur', leave)
    }
  }, [reload, day, today])

  // Opening the window is enough to start typing.
  useEffect(() => {
    const focus = () => {
      if (!document.activeElement?.closest('input, form')) line.current?.focus()
    }
    window.addEventListener('focus', focus)
    return () => window.removeEventListener('focus', focus)
  }, [])

  // Asked again and again, which covers a new day, a Mac that was asleep, and an
  // attempt that failed. Nothing happens once the day has its backup.
  useEffect(() => {
    const backUp = () => {
      desktop.backUp().catch((error: unknown) => console.error('no backup today', error))
    }
    backUp()
    const timer = setInterval(backUp, 30_000)
    window.addEventListener('focus', backUp)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', backUp)
    }
  }, [desktop])

  // Only the last request says how it went. The same reminders are not asked for
  // twice, unless macOS did not take them: then every read of the tasks is
  // another try.
  const asking = useRef<{ reminders: string } | null>(null)
  useEffect(() => {
    if (toRemind === null) return
    const reminders = remindersFor(toRemind, new Date())
    const request = { reminders: JSON.stringify(reminders) }
    if (asking.current?.reminders === request.reminders) return
    asking.current = request
    const answer = (allowed: boolean, problem: string | null) => {
      if (asking.current !== request) return
      if (!allowed || problem !== null) asking.current = null
      setRemindersOff(!allowed)
      setNotReminded(problem)
    }
    desktop.syncReminders(reminders).then(
      (allowed) => answer(allowed, null),
      (error: unknown) => answer(true, reason(error)),
    )
  }, [desktop, toRemind])

  // Speaking from another app shows the entry for a moment and goes back there,
  // unless the window is being used by then.
  const goBack = useRef(false)
  const goingBack = useRef<ReturnType<typeof setTimeout>>(undefined)
  const stay = () => {
    goBack.current = false
    clearTimeout(goingBack.current)
  }

  async function add(entry: Entry, spokenAt: Date | null): Promise<boolean> {
    const saved = await run(async () => {
      // What was said belongs to the day it was said on, whichever is on screen.
      const on = spokenAt === null ? day : dayOf(spokenAt)
      setAdded(await journal.add(entry, on))
      // A task is to do today, though it was said yesterday.
      if (spokenAt !== null) setDay(entry.kind === 'task' ? today : on)
    })
    // The window is needed to try again.
    if (!saved) stay()
    else if (spokenAt !== null && goBack.current) {
      goingBack.current = setTimeout(() => void desktop.hideWindow(), SPOKEN_STAYS_MS)
    }
    return saved
  }

  const receive = (received: Message) => {
    switch (received.kind) {
      case 'speak':
        stay()
        goBack.current = true
        setTerm('')
        setDay(today)
        line.current?.listen()
        break
      case 'add':
        goBack.current = true
        setTerm('')
        line.current?.add(received.text)
        break
      case 'complete':
        void run(() => journal.complete(received.id, received.date, received.time))
        break
      case 'checkForUpdate':
        void checkForUpdate()
    }
  }
  const receiver = useRef(receive)
  useEffect(() => {
    receiver.current = receive
  })
  useEffect(() => desktop.onMessage((received) => receiver.current(received)), [desktop])

  function copy(what: string, text: () => Promise<string>) {
    void run(async () => {
      const copied = await text()
      if (copied !== '') await desktop.copy(copied)
      setMessage(copied === '' ? 'There is nothing to copy.' : `Copied ${what}.`)
    })
  }

  const range = ({ from, to }: { from: string; to: string }) => async () =>
    logAsMarkdown(await journal.log(from, to), today)

  async function standup() {
    const last = await journal.dayBefore(today)
    const done = last === null ? [] : await journal.log(last, last)
    return standupAsMarkdown(done, (await journal.tasks()).filter(isDue), today)
  }

  const isDue = ({ schedule }: Task) => schedule === null || schedule.date <= today

  function onKeyDown(event: React.KeyboardEvent) {
    clearTimeout(goingBack.current)
    if (event.key === 'f' && event.metaKey) {
      event.preventDefault()
      search.current?.focus()
    }
    // Whatever had something to cancel has already done so.
    if (event.key === 'Escape' && !event.defaultPrevented) void desktop.hideWindow()
  }

  const read = loaded?.tasks ?? []
  // Those no longer to do come first: React moves the others around them, and a
  // field that is moved loses focus.
  const tasks = [
    ...held.filter(({ id }) => !read.some((task) => task.id === id)),
    ...read.map((task) => held.find(({ id }) => id === task.id) ?? task),
  ]
  const due = tasks.filter(isDue)
  const later = tasks.filter((task) => !isDue(task))
  // Whatever was just added is never out of sight.
  const laterOpen = showLater || later.some((task) => task.id === added)
  // Nor is a task being edited, which would lose what is typed.
  const isHeld = (task: Task) => held.some(({ id }) => id === task.id)
  const laterShown = later.filter((task) => laterOpen || isHeld(task))
  const searching = term.trim() !== ''
  const onToday = !searching && day === today
  const matches = (task: Task) => searchable(task).includes(term.trim().toLowerCase())
  // One being edited is found by what is stored since, as well as by what it was.
  const matching = tasks.filter((task) => [task, ...read.filter(({ id }) => id === task.id)].some(matches))
  const listed = searching ? matching : onToday ? due : []
  // What is typed about a task stays in its row, which is hidden, not removed,
  // while a search or another day is on screen.
  const editedAway = onToday ? [] : tasks.filter((task) => isHeld(task) && !listed.includes(task))
  const projects = loaded?.projects ?? []
  // Leaving a note's line saves it, and what it was left for may hide it.
  const unsaved = edits.find(({ item, saving }) => !saving && (searching || item.day !== day))

  /** Goes back to a task being edited, wherever it is in the list. */
  function showEdited({ id }: Task) {
    // Its editor has to be in sight before it can take the focus.
    flushSync(() => {
      setTerm('')
      setDay(today)
    })
    const form = document.getElementById(id)?.querySelector('form')
    form?.querySelector('input')?.focus()
    form?.scrollIntoView({ block: 'nearest' })
  }

  const taskRow = (task: Task) => (
    <TaskRow
      key={task.id}
      task={task}
      hidden={editedAway.includes(task)}
      today={today}
      projects={projects}
      added={task.id === added}
      onHold={hold}
      onComplete={() =>
        run(() => journal.complete(task.id, task.schedule?.date ?? null, task.schedule?.time ?? null))
      }
      onPostpone={() => run(() => journal.postpone(task.id))}
      onEdit={(change, from) => attempt(() => journal.editTask(task.id, change, from))}
      onRemove={() => run(() => journal.remove('task', task.id))}
    />
  )
  const nowTask = (id: string) => {
    setAdded(id)
    setMessage('Now a task.')
  }

  const changeEdit = (id: string, edit: NoteEdit | null) =>
    setEdits((edits) => {
      if (edit === null) return edits.filter(({ item }) => item.id !== id)
      const open = edits.some(({ item }) => item.id === id)
      return open ? edits.map((one) => (one.item.id === id ? edit : one)) : [...edits, edit]
    })

  async function saveNote(edit: NoteEdit, entry: Entry, from: Words) {
    const { id } = edit.item
    changeEdit(id, { ...edit, saving: true })
    const outcome = await attempt(async () => {
      const outcome = await journal.editNote(id, entry, from)
      if (outcome === 'saved' && entry.kind === 'task') nowTask(id)
      return outcome
    })
    changeEdit(id, outcome === 'saved' ? null : { ...edit, saving: false, refused: outcome })
  }

  // As with tasks, a note keeps its place while it is being changed.
  const log = loaded?.day === day && [
    ...edits.map(({ item }) => item).filter((item) => item.day === day && !loaded.log.some(({ id }) => id === item.id)),
    ...loaded.log,
  ]
  const logRow = (item: LogItem) => (
    <LogRow
      key={item.occurrence ?? item.id}
      item={item}
      projects={projects}
      added={item.id === added}
      onUndo={() => run(() => journal.undo(item))}
      onMakeTask={() =>
        run(async () => {
          if (await journal.makeTask(item.id)) nowTask(item.id)
        })
      }
      edit={edits.find((edit) => edit.item.id === item.id)}
      onEdit={(edit) => changeEdit(item.id, edit)}
      onSave={saveNote}
      onRemove={() => run(() => journal.remove(item.kind, item.id))}
    />
  )

  return (
    <div className="flex h-screen flex-col" onKeyDown={onKeyDown} onPointerDown={stay}>
      <header className="space-y-3 px-5 pt-4 pb-2">
        <div className="flex items-center gap-1">
          <IconButton label="Previous day" onClick={() => setDay(shiftDay(day, -1))}>
            <ChevronLeft size={16} />
          </IconButton>
          <h1 className="text-lg font-semibold">
            {nameDay(day, today)}
            {day >= shiftDay(today, -1) && (
              <span className="ml-2 font-normal text-soft">{formatDay(day, today)}</span>
            )}
          </h1>
          <IconButton label="Next day" disabled={day >= today} onClick={() => setDay(shiftDay(day, 1))}>
            <ChevronRight size={16} />
          </IconButton>
          {day !== today && (
            <button className="rounded px-2 py-0.5 text-amber-ink hover:bg-raised" onClick={() => setDay(today)}>
              Go to today
            </button>
          )}
          <label className="ml-auto flex items-center gap-2 rounded-md bg-raised px-2 py-1 text-soft focus-within:outline-2 focus-within:outline-amber">
            <Search size={14} />
            <input
              ref={search}
              type="search"
              aria-label="Search"
              placeholder="Search"
              className="w-28 bg-transparent text-ink outline-none placeholder:text-soft"
              value={term}
              onChange={(event) => setTerm(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== 'Escape' || term === '') return
                event.preventDefault()
                setTerm('')
              }}
            />
          </label>
        </div>
        <EntryLine
          ref={line}
          projects={projects}
          onAdd={add}
          startDictation={desktop.startDictation}
          stopDictation={desktop.stopDictation}
        />
      </header>

      <main className="flex-1 space-y-5 overflow-y-auto px-5 py-2">
        {(onToday || listed.length + editedAway.length > 0) && (
          <Section
            title="To do"
            hidden={!onToday && listed.length === 0}
            empty={loaded && 'Nothing to do.'}
            more={[
              ...(onToday && later.length > 0
                ? [
                    <li key="later" className="mt-5 mb-1">
                      <button
                        className="flex items-center gap-1 rounded text-xs font-semibold text-soft hover:text-ink"
                        aria-expanded={laterOpen}
                        onClick={() => {
                          setAdded(null)
                          setShowLater(!laterOpen)
                        }}
                      >
                        <ChevronRight size={12} className={laterOpen ? 'rotate-90' : ''} />
                        Later ({later.length})
                      </button>
                    </li>,
                    ...laterShown.map(taskRow),
                  ]
                : []),
              ...editedAway.map(taskRow),
            ]}
          >
            {listed.map(taskRow)}
          </Section>
        )}
        {searching ? (
          <Found
            items={found}
            today={today}
            onOpen={(opened) => {
              setTerm('')
              setDay(opened)
            }}
          />
        ) : (
          <Section title="Done" empty={loaded?.day === day && 'Nothing logged on this day.'}>
            {log && log.map(logRow)}
          </Section>
        )}
        {searching && listed.length + found.length === 0 && <p className="text-soft">Nothing found.</p>}
      </main>

      <footer className="flex flex-wrap items-center gap-x-1 gap-y-1 border-t border-line px-5 py-2 text-xs text-soft">
        Copy
        <CopyButton onClick={() => copy('your standup', standup)}>Standup</CopyButton>
        <CopyButton onClick={() => copy('the day', range({ from: day, to: day }))}>Day</CopyButton>
        <CopyButton onClick={() => copy('the week', range(weekOf(day)))}>Week</CopyButton>
        <CopyButton onClick={() => copy('the month', range(monthOf(day)))}>Month</CopyButton>
        <span role="status" className="ml-auto">
          {updating} {message || (remindersOff && 'Reminders are off in System Settings › Notifications.')}
        </span>
        {editedAway.length > 0 && (
          <span role="alert">
            A task is still being edited.
            <CopyButton onClick={() => showEdited(editedAway[0])}>Show</CopyButton>
          </span>
        )}
        {unsaved && (
          <span role="alert" className="text-danger">
            A note is not saved.
            <CopyButton
              onClick={() => {
                setTerm('')
                setDay(unsaved.item.day)
              }}
            >
              Show
            </CopyButton>
          </span>
        )}
        {notRead !== null && (
          <span role="alert" className="text-danger">
            Could not refresh the screen: {notRead}
            <CopyButton onClick={reload}>Refresh</CopyButton>
          </span>
        )}
        {notReminded !== null && (
          <span role="alert" className="text-danger">
            Could not set every reminder: {notReminded}
            <CopyButton onClick={reload}>Try again</CopyButton>
          </span>
        )}
        {update !== null && updating === null && (
          <button className="rounded bg-amber px-2 py-0.5 font-medium text-black" onClick={installUpdate}>
            Update to {update} and restart
          </button>
        )}
      </footer>
    </div>
  )
}

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error))

/**
 * What an open task is searched by. With no project, a line break keeps a search,
 * which is one line, from running from the task's line into its description.
 */
function searchable({ text, project, details }: Task): string {
  return `${text}${project === null ? '\n' : ` #${project} `}${details ?? ''}`.toLowerCase()
}

function Section({
  title,
  hidden,
  empty,
  more,
  children,
}: {
  title: string
  hidden?: boolean
  empty: React.ReactNode
  /** Rows under a heading of their own. */
  more?: React.ReactNode[]
  children: React.ReactNode[] | false
}) {
  // One list: a row that moves between the two, as when the day turns, is still
  // the same row to React, and keeps what is being typed in it.
  const rows = [...(children || []), ...(more || [])]
  return (
    <section hidden={hidden}>
      <h2 className="text-xs font-semibold text-soft">{title}</h2>
      {(!children || children.length === 0) && <p className="py-1.5 text-soft">{empty}</p>}
      {rows.length > 0 && <ul className="mt-1">{rows}</ul>}
    </section>
  )
}

/** What a search finds in the log, on every day. */
function Found({
  items,
  today,
  onOpen,
}: {
  items: LogItem[]
  today: string
  onOpen: (day: string) => void
}) {
  if (items.length === 0) return null
  return (
    <Section title="Done" empty={null}>
      {items.map((item) => (
        <li key={item.occurrence ?? item.id}>
          <button
            className="flex w-full gap-3 rounded-md px-2 py-1.5 text-left hover:bg-raised"
            onClick={() => onOpen(item.day)}
          >
            <span className="w-24 shrink-0 text-soft">{nameDay(item.day, today)}</span>
            <span className="min-w-0 break-words">
              {item.text}
              {item.project && <span className="text-amber-ink"> #{item.project}</span>}
            </span>
          </button>
        </li>
      ))}
    </Section>
  )
}

function IconButton({ label, ...props }: { label: string } & React.ComponentProps<'button'>) {
  return (
    <button
      aria-label={label}
      title={label}
      className="rounded p-1 text-soft hover:bg-raised hover:text-ink disabled:opacity-30"
      {...props}
    />
  )
}

function CopyButton(props: React.ComponentProps<'button'>) {
  return <button className="rounded px-1.5 py-0.5 font-medium text-ink hover:bg-raised" {...props} />
}
