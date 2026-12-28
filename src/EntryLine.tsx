import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react'
import { flushSync } from 'react-dom'
import { Mic } from 'lucide-react'
import { dayOf } from './journal/days'
import { parseEntry, type Entry } from './journal/entry'
import { formatSchedule } from './journal/schedule'
import { completeProject, suggestion } from './projects'

/** A pause this long after the last word means the entry is finished. */
const PAUSE_MS = 2500
/** Dictation may still correct its last words after it is told to stop. */
const SETTLE_MS = 400
/** WebKit tells of a key that composes, such as ~ before a, just after the text it wrote. */
const COMPOSING_KEY_MS = 50
/** Stop waiting for someone who never started talking. */
const SILENCE_MS = 20_000

/** What browsers call any key that an input method took. */
const COMPOSING_KEY = 229
/** No more than this can be composed by hand while Dictation settles. */
const COMPOSED_BY_HAND = 3

/** Modifiers, arrows and the like have longer names, and leave the text alone. */
const writes = (key: string) => key.length === 1 || key === 'Backspace' || key === 'Delete'

/**
 * WebKit tells macOS which field has focus only when it next paints. Dictation
 * started before that finds no field and gives up, though macOS says it started.
 */
async function painted() {
  for (let frame = 0; frame < 2; frame++) {
    await new Promise((resolve) => requestAnimationFrame(resolve))
  }
}

interface Draft {
  text: string
  /** When it was said, for a spoken text that could not be saved. */
  spokenAt: Date | null
}

const EMPTY: Draft = { text: '', spokenAt: null }

/** Saving a spoken text again reads it as it was first read: by its own rules, on its own day. */
const read = ({ text, spokenAt }: Draft) =>
  parseEntry(text, spokenAt ?? new Date(), { spoken: spokenAt !== null })

interface Line {
  draft: Draft
  /** Unsaved texts that gave up the line to another, or never had it, the latest last. */
  waiting: Draft[]
  /** A cancelled session is over, but Dictation may still write its last words. */
  speech: 'off' | 'listening' | 'ending' | 'cancelled'
}

const isListening = ({ speech }: Line) => speech === 'listening' || speech === 'ending'

/** Puts the latest waiting text back, unless the line is in use. */
function bringBack(line: Line): Line {
  const draft = line.waiting.at(-1)
  if (draft === undefined || line.draft.text !== '' || isListening(line)) return line
  return { ...line, draft, waiting: line.waiting.slice(0, -1) }
}

export interface EntryLineHandle {
  focus(): void
  listen(): void
  /** Saves what was heard elsewhere, and keeps it here if that fails. */
  add(heard: string): void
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
  onAdd: (entry: Entry, spokenAt: Date | null) => Promise<boolean>
  startDictation: () => Promise<boolean>
  stopDictation: () => Promise<void>
}) {
  const [line, setLine] = useState<Line>({ draft: EMPTY, waiting: [], speech: 'off' })
  const { draft, waiting, speech } = line
  const { text } = draft
  const listening = isListening(line)
  const [hint, setHint] = useState('')
  const input = useRef<HTMLInputElement>(null)
  /** Changes when a session starts or ends, so that a late start can tell it is over. */
  const session = useRef(0)
  /** Whether a key is down that has yet to change the text. Dictation presses none. */
  const typing = useRef(false)
  /** The draft before a composed change, until its key shows that it was typed. */
  const unproven = useRef<{ draft: Draft; timer: number } | null>(null)
  const entry = read(listening ? { text, spokenAt: new Date() } : draft)

  function setText(text: string) {
    setHint('')
    // Emptied, it is no longer what was said.
    setLine((line) => ({ ...line, draft: text === '' ? EMPTY : { ...line.draft, text } }))
  }

  /** Keeps a composed change, or undoes it when no key explains it: Dictation can compose too. */
  function settleComposed(typed: boolean) {
    if (unproven.current === null) return
    const { draft, timer } = unproven.current
    clearTimeout(timer)
    unproven.current = null
    // At once, as the key being pressed acts on what the field says.
    if (!typed) flushSync(() => setLine((line) => bringBack({ ...line, draft })))
  }

  /** Saves a text that is not in the line, which gets it when that fails. */
  async function save(draft: Draft) {
    const entry = read(draft)
    const saved = entry === null || (await onAdd(entry, draft.spokenAt))
    setLine((line) => bringBack(saved ? line : { ...line, waiting: [...line.waiting, draft] }))
  }

  async function finish(spoken: boolean) {
    // Read from the field: Dictation may have changed it since the last render.
    const text = input.current?.value ?? ''
    const said = { text, spokenAt: spoken ? new Date() : draft.spokenAt }
    if (!spoken && read(said) === null) return
    setHint('')
    setLine((line) => ({ ...line, draft: EMPTY, speech: spoken ? 'off' : line.speech }))
    await save(said)
  }

  /** Starts listening, or finishes when it already is. */
  async function listen() {
    if (listening) return stopListening('ending')
    // Its last words would end up in the new session.
    if (speech === 'cancelled' || unproven.current !== null) return
    const started = ++session.current
    setHint('')
    setLine(({ draft, waiting }) => ({
      draft: EMPTY,
      waiting: draft.text === '' ? waiting : [...waiting, draft],
      speech: 'listening',
    }))
    input.current?.focus()
    await painted()
    if (started !== session.current) return
    const starting = startDictation().catch((error: unknown) => {
      console.error('could not start Dictation', error)
      return false
    })
    if ((await starting) || started !== session.current) return
    setHint('Dictation did not start. You can still type.')
    setLine((line) => bringBack({ ...line, speech: 'off' }))
  }

  // What was said is saved and cleared only after Dictation has stopped: until
  // then it holds on to its words, and puts them back.
  function stopListening(speech: 'ending' | 'cancelled') {
    session.current++
    setLine((line) => (speech === 'ending' ? { ...line, speech } : bringBack({ ...line, draft: EMPTY, speech })))
    stopDictation().catch((error: unknown) => console.error('could not stop Dictation', error))
  }
  useImperativeHandle(ref, () => ({
    focus: () => input.current?.focus(),
    listen: () => void listen(),
    // The line cannot hold a line break.
    add: (heard) => void save({ text: heard.replace(/\s+/g, ' ').trim(), spokenAt: new Date() }),
  }))

  // Saves by itself once the talking stops.
  const next = useRef({ finish, stopListening })
  useEffect(() => {
    next.current = { finish, stopListening }
  })
  useEffect(() => {
    if (speech === 'off') return
    const timer =
      speech === 'cancelled'
        ? setTimeout(() => setLine((line) => ({ ...line, speech: 'off' })), SETTLE_MS)
        : speech === 'ending'
          ? setTimeout(() => void next.current.finish(true), SETTLE_MS)
          : setTimeout(
              () => next.current.stopListening('ending'),
              text.trim() === '' ? SILENCE_MS : PAUSE_MS,
            )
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
          onChange={(event) => {
            const { isComposing, data } = event.nativeEvent as InputEvent
            if (speech === 'cancelled' && !typing.current) {
              // The last words of a cancelled session. React puts the text back.
              if (!isComposing || (data ?? '').length > COMPOSED_BY_HAND) return
              // Or an accent, whose key is still to come.
              unproven.current ??= {
                draft,
                timer: window.setTimeout(() => settleComposed(false), COMPOSING_KEY_MS),
              }
            }
            // A key writes once, or again by repeating. Composing can take several changes.
            if (!isComposing) typing.current = false
            setText(event.target.value)
          }}
          onKeyUp={() => (typing.current = false)}
          onKeyDown={(event) => {
            const composing = event.keyCode === COMPOSING_KEY
            const written = composing && unproven.current !== null
            settleComposed(composing)
            typing.current = !written && (composing || writes(event.key))
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              if (listening) stopListening('ending')
              else void finish(false)
            }
            if (event.key === 'Escape' && (text !== '' || speech !== 'off' || waiting.length > 0)) {
              event.preventDefault()
              setHint('')
              if (listening) stopListening('cancelled')
              // A second press in a row is still about what was being said.
              else if (speech === 'off') setLine((line) => bringBack({ ...line, draft: EMPTY }))
            }
            completeProject(event, event.currentTarget.value, projects, setText)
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
        {hint ||
          (suggestion(text, projects) ??
            (entry?.kind === 'task' ? (
              <Understood entry={entry} />
            ) : listening ? (
              'Saves when you stop talking. Esc cancels.'
            ) : waiting.length > 0 ? (
              'Your other text is kept. It comes back when you save this, or press Esc.'
            ) : null))}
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
