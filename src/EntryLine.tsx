import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react'
import { Mic } from 'lucide-react'
import { dayOf } from './journal/days'
import { parseEntry, type Entry } from './journal/entry'
import { formatSchedule } from './journal/schedule'

/** A pause this long after the last word means the entry is finished. */
const PAUSE_MS = 2500
/** Dictation settles its last words once the field loses focus. */
const SETTLE_MS = 400
/** Stop waiting for someone who never started talking. */
const SILENCE_MS = 20_000

export interface EntryLineHandle {
  focus(): void
  listen(): void
}

/** The one place anything is added: typed, or spoken. */
export function EntryLine({
  ref,
  projects,
  onAdd,
  onDictate,
}: {
  ref: Ref<EntryLineHandle>
  projects: string[]
  /** Answers whether it was saved. */
  onAdd: (entry: Entry, spoken: boolean) => Promise<boolean>
  onDictate: () => Promise<boolean>
}) {
  const [text, setText] = useState('')
  const [listening, setListening] = useState(false)
  const [hint, setHint] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const entry = parseEntry(text, new Date(), { spoken: listening })

  async function finish(spoken: boolean) {
    // Read from the field: Dictation may have changed it since the last render.
    const said = input.current?.value ?? ''
    const entry = parseEntry(said, new Date(), { spoken })
    setListening(false)
    if (entry === null) return
    setText('')
    if (!(await onAdd(entry, spoken))) setText((typed) => typed || said)
  }

  async function listen() {
    setText('')
    setHint('')
    setListening(true)
    input.current?.focus()
    if (!(await onDictate())) setHint('Dictation did not start. Press the microphone key to speak.')
  }
  useImperativeHandle(ref, () => ({
    focus: () => input.current?.focus(),
    listen: () => void listen(),
  }))

  // Saves by itself once the talking stops. Leaving the field is what ends
  // Dictation, so that comes first.
  const finisher = useRef(finish)
  useEffect(() => {
    finisher.current = finish
  })
  useEffect(() => {
    if (!listening) return
    if (text.trim() === '') {
      const timer = setTimeout(() => setListening(false), SILENCE_MS)
      return () => clearTimeout(timer)
    }
    let settle: ReturnType<typeof setTimeout> | undefined
    const pause = setTimeout(() => {
      input.current?.blur()
      settle = setTimeout(() => {
        void finisher.current(true)
        input.current?.focus()
      }, SETTLE_MS)
    }, PAUSE_MS)
    return () => {
      clearTimeout(pause)
      clearTimeout(settle)
    }
  }, [listening, text])

  return (
    <div>
      <div
        className={`flex items-center gap-2 rounded-lg border bg-raised px-3 py-2 focus-within:border-amber ${listening ? 'border-amber' : 'border-line'}`}
      >
        <input
          ref={input}
          autoFocus
          aria-label="New entry"
          aria-describedby="entry-hint"
          placeholder={listening ? 'Listening…' : 'What did you do?  Start with [] for a task'}
          className="min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-soft"
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) void finish(listening)
            if (event.key === 'Escape' && (text !== '' || listening)) {
              event.preventDefault()
              setText('')
              setListening(false)
            }
            completeProject(event, text, projects, setText)
          }}
        />
        <button
          aria-label="Speak an entry"
          title="Speak an entry"
          aria-pressed={listening}
          className={`rounded-full p-1.5 ${listening ? 'animate-pulse bg-amber text-black' : 'text-soft hover:text-ink'}`}
          onClick={() => void listen()}
        >
          <Mic size={16} />
        </button>
      </div>
      <p id="entry-hint" className="min-h-5 px-3 pt-1 text-xs text-soft">
        {suggestion(text, projects) ??
          (entry?.kind === 'task' ? (
            <Understood entry={entry} />
          ) : listening ? (
            hint || 'Saves when you stop talking. Esc cancels.'
          ) : null)}
      </p>
    </div>
  )
}

/** The same line in place of a row, starting from what the row says. */
export function EditLine({
  label,
  value,
  parse,
  projects,
  onSave,
  onCancel,
}: {
  label: string
  value: string
  parse: (text: string) => Entry | null
  projects: string[]
  onSave: (entry: Entry) => void
  onCancel: () => void
}) {
  const [text, setText] = useState(value)
  const entry = parse(text)

  function save() {
    if (entry === null || text === value) onCancel()
    else onSave(entry)
  }

  return (
    <div className="flex-1">
      <input
        autoFocus
        aria-label={label}
        className="w-full rounded border border-amber bg-page px-2 py-1 outline-none"
        value={text}
        onChange={(event) => setText(event.target.value)}
        onBlur={save}
        onKeyDown={(event) => {
          if (event.key === 'Enter') save()
          if (event.key === 'Escape') {
            event.preventDefault()
            onCancel()
          }
          completeProject(event, text, projects, setText)
        }}
      />
      <p className="px-2 pt-1 text-xs text-soft">
        {suggestion(text, projects) ?? (entry?.kind === 'task' && <Understood entry={entry} />)}
      </p>
    </div>
  )
}

/** What a task line was taken to mean, before it is saved. */
function Understood({ entry }: { entry: Entry }) {
  return (
    <>
      Task
      {entry.schedule && (
        <>
          {' · '}
          <span className="font-medium text-amber-ink">
            {formatSchedule(entry.schedule, dayOf(new Date()))}
          </span>
        </>
      )}
    </>
  )
}

function matching(text: string, projects: string[]): string[] {
  const typed = /(?:^| )#([\w-]*)$/.exec(text)?.[1].toLowerCase()
  if (typed === undefined) return []
  return projects.filter((project) => project.startsWith(typed) && project !== typed).slice(0, 5)
}

function suggestion(text: string, projects: string[]): string | null {
  const matches = matching(text, projects)
  return matches.length === 0 ? null : `Tab for ${matches.map((project) => `#${project}`).join('  ')}`
}

/** Tab finishes a project that has been used before. */
function completeProject(
  event: React.KeyboardEvent,
  text: string,
  projects: string[],
  setText: (text: string) => void,
) {
  const [first] = matching(text, projects)
  if (event.key !== 'Tab' || event.shiftKey || first === undefined) return
  event.preventDefault()
  setText(`${text.replace(/#[\w-]*$/, '')}#${first} `)
}
