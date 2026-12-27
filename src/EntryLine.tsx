import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react'
import { Mic } from 'lucide-react'
import { dayOf } from './journal/days'
import { parseEntry, type Entry } from './journal/entry'
import { formatSchedule } from './journal/schedule'
import { completeProject, suggestion } from './projects'

/** A pause this long after the last word means the entry is finished. */
const PAUSE_MS = 2500
/** Dictation may still correct its last words after it is told to stop. */
const SETTLE_MS = 400
/** Stop waiting for someone who never started talking. */
const SILENCE_MS = 20_000

/**
 * WebKit tells macOS which field has focus only when it next paints. Dictation
 * started before that finds no field and gives up, though macOS says it started.
 */
async function painted() {
  for (let frame = 0; frame < 2; frame++) {
    await new Promise((resolve) => requestAnimationFrame(resolve))
  }
}

export interface EntryLineHandle {
  focus(): void
  listen(): void
}

/** The one place anything is added: typed, or spoken. */
export function EntryLine({
  ref,
  projects,
  onAdd,
  startDictation,
  stopDictation,
}: {
  ref: Ref<EntryLineHandle>
  projects: string[]
  /** Answers whether it was saved. */
  onAdd: (entry: Entry, spoken: boolean) => Promise<boolean>
  startDictation: () => Promise<boolean>
  stopDictation: () => Promise<void>
}) {
  const [text, setText] = useState('')
  const [speech, setSpeech] = useState<'off' | 'listening' | 'ending'>('off')
  const cancelled = useRef(false)
  const listening = speech !== 'off'
  const [hint, setHint] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const entry = parseEntry(text, new Date(), { spoken: listening })

  async function finish(spoken: boolean) {
    // Read from the field: Dictation may have changed it since the last render.
    const said = cancelled.current ? '' : (input.current?.value ?? '')
    const entry = parseEntry(said, new Date(), { spoken })
    setSpeech('off')
    if (entry === null && !spoken) return
    setText('')
    if (entry !== null && !(await onAdd(entry, spoken))) setText((typed) => typed || said)
  }

  /** Starts listening, or finishes when it already is. */
  async function listen() {
    if (listening) return stopListening()
    cancelled.current = false
    setText('')
    setHint('')
    setSpeech('listening')
    input.current?.focus()
    await painted()
    if (!(await startDictation())) setHint('Dictation did not start. Press the microphone key to speak.')
  }

  // The field is saved and cleared only after Dictation has stopped: until then
  // it holds on to its words, and puts them back.
  function stopListening() {
    setSpeech('ending')
    stopDictation().catch((error: unknown) => console.error('could not stop Dictation', error))
  }
  useImperativeHandle(ref, () => ({
    focus: () => input.current?.focus(),
    listen: () => void listen(),
  }))

  // Saves by itself once the talking stops.
  const next = useRef({ finish, stopListening })
  useEffect(() => {
    next.current = { finish, stopListening }
  })
  useEffect(() => {
    if (speech === 'off') return
    const timer =
      speech === 'ending'
        ? setTimeout(() => void next.current.finish(true), SETTLE_MS)
        : setTimeout(() => next.current.stopListening(), text.trim() === '' ? SILENCE_MS : PAUSE_MS)
    return () => clearTimeout(timer)
  }, [speech, text])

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
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              if (listening) stopListening()
              else void finish(false)
            }
            if (event.key === 'Escape' && (text !== '' || listening)) {
              event.preventDefault()
              setText('')
              if (listening) {
                cancelled.current = true
                stopListening()
              }
            }
            completeProject(event, text, projects, setText)
          }}
        />
        <button
          aria-label="Speak an entry"
          title={listening ? 'Stop and save' : 'Speak an entry'}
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

/** A line in place of a note, starting from what the note says. */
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
