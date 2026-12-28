import { useEffect, useState } from 'react'
import { Check, ListTodo, Moon, Trash2 } from 'lucide-react'
import { EditLine } from './EntryLine'
import { joinProject, parseEntry, type Entry } from './journal/entry'
import type { EditOutcome, LogItem, NoteOutcome, Task, TaskChange, Words } from './journal/journal'
import { canWait, formatSchedule } from './journal/schedule'
import { TaskEditor } from './TaskEditor'

export function TaskRow({
  task,
  today,
  projects,
  added,
  onHold,
  onComplete,
  onPostpone,
  onEdit,
  onRemove,
}: {
  task: Task
  today: string
  projects: string[]
  added: boolean
  /** Keeps this row in its place, whatever is read, until what it answers with is called. */
  onHold: (task: Task) => () => void
  onComplete: () => void
  onPostpone: () => void
  /** Answers what came of it, or null when it failed. */
  onEdit: (change: Partial<TaskChange>, from: Task) => Promise<EditOutcome | null>
  onRemove: () => void
}) {
  /** The task as it was when its editor opened, for as long as that is open. A copy each time. */
  const [opened, setOpened] = useState<Task | null>(null)
  const { schedule } = task
  const overdue = schedule !== null && schedule.date < today

  // A task completed or moved meanwhile would take what is being typed with it.
  useEffect(() => (opened === null ? undefined : onHold(opened)), [opened, onHold])

  if (opened !== null) {
    return (
      <li className="-mx-2 my-1 rounded-md bg-raised p-3">
        <TaskEditor
          task={opened}
          projects={projects}
          onSave={async (change, from) => {
            const outcome = await onEdit(change, from)
            // Stays open when it could not be saved, with everything typed. So does
            // one opened since, after this one was cancelled.
            if (outcome === 'saved') setOpened((current) => (current === opened ? null : current))
            return outcome
          }}
          onCancel={() => setOpened(null)}
        />
      </li>
    )
  }

  return (
    <Row
      item={task}
      added={added}
      lead={<Checkbox label={`Complete ${task.text}`} checked={false} onClick={onComplete} />}
      note={
        schedule && (
          <span className={overdue ? 'text-danger' : ''}>{formatSchedule(schedule, today)}</span>
        )
      }
      onEdit={() => setOpened({ ...task })}
      onRemove={onRemove}
      actions={
        canWait(schedule, today) && (
          <RowButton label={`Move ${task.text} to tomorrow`} title="Tomorrow" onClick={onPostpone}>
            <Moon size={14} />
          </RowButton>
        )
      }
    />
  )
}

/** A note being changed. */
export interface NoteEdit {
  /** The note as it was when its line opened. */
  item: LogItem
  text: string
  saving: boolean
  /** Why it was not saved, when something else happened to the note. */
  refused: Exclude<NoteOutcome, 'saved'> | null
}

export function LogRow({
  item,
  edit,
  projects,
  added,
  onUndo,
  onMakeTask,
  onEdit,
  onSave,
  onRemove,
}: {
  item: LogItem
  edit: NoteEdit | undefined
  projects: string[]
  added: boolean
  onUndo: () => void
  onMakeTask: () => void
  /** With null when nothing is to be changed after all. */
  onEdit: (edit: NoteEdit | null) => void
  /** Takes what was typed, a task when the note turns out to be one, and what it may replace. */
  onSave: (edit: NoteEdit, entry: Entry, from: Words) => void
  onRemove: () => void
}) {
  const isNote = item.kind === 'note'
  return (
    <Row
      item={item}
      added={added}
      lead={
        <span className="flex w-16 shrink-0 items-center justify-between text-soft">
          {item.time ?? '–'}
          {!isNote && (
            <Checkbox
              label={`Put ${item.text} back to do`}
              checked
              disabled={!item.undoable}
              onClick={onUndo}
            />
          )}
        </span>
      }
      editor={
        edit && <NoteEditor edit={edit} projects={projects} onEdit={onEdit} onSave={onSave} />
      }
      onEdit={
        isNote
          ? () => onEdit({ item, text: joinProject(item), saving: false, refused: null })
          : undefined
      }
      onRemove={item.occurrence === null ? onRemove : undefined}
      actions={
        isNote && (
          <RowButton label={`Make ${item.text} a task`} title="Make it a task" onClick={onMakeTask}>
            <ListTodo size={14} />
          </RowButton>
        )
      }
    />
  )
}

function NoteEditor({
  edit,
  projects,
  onEdit,
  onSave,
}: { edit: NoteEdit } & Pick<React.ComponentProps<typeof LogRow>, 'projects' | 'onEdit' | 'onSave'>) {
  const { item, text, saving, refused } = edit
  const entry = parseEntry(text, new Date())
  const cancel = () => onEdit(null)

  function save() {
    if (saving) return
    if (entry === null || text === joinProject(item)) cancel()
    else onSave(edit, entry, item)
  }

  return (
    <div className="min-w-0 flex-1">
      <EditLine
        label={`Edit ${item.text}`}
        text={text}
        entry={entry}
        // Not when it is back in sight with something typed: the focus may be in use.
        autoFocus={text === joinProject(item)}
        saving={saving}
        projects={projects}
        onType={(text) => onEdit({ ...edit, text })}
        onSave={save}
        // Leaving the line does not answer what it was refused for.
        onBlur={() => refused === null && save()}
        onCancel={cancel}
      />
      {refused !== null && (
        <div role="alert" className="space-y-1 px-2 text-xs">
          {refused === 'gone' ? (
            <p>
              Not saved: this note was deleted or made a task in the meantime. Copy what you want to
              keep into a new entry, then cancel.
            </p>
          ) : (
            <>
              <p>Not saved: this note was changed in the meantime. It now says:</p>
              <p className="break-words select-text">{joinProject(refused)}</p>
              <button
                type="button"
                disabled={entry === null || saving}
                className="mr-1 rounded border border-line px-2 py-0.5 font-medium hover:border-amber disabled:opacity-50"
                onClick={() => entry && onSave(edit, entry, refused)}
              >
                Use mine
              </button>
            </>
          )}
          <button type="button" className="rounded px-2 py-0.5 text-soft hover:text-ink" onClick={cancel}>
            Cancel
          </button>
        </div>
      )}
    </div>
  )
}

function Row({
  item,
  lead,
  note,
  added,
  editor,
  actions,
  onEdit,
  onRemove,
}: {
  item: { text: string; project: string | null; details: string | null }
  lead: React.ReactNode
  note?: React.ReactNode
  added: boolean
  /** Takes the place of the words while they are being changed. */
  editor?: React.ReactNode
  actions?: React.ReactNode
  onEdit?: () => void
  onRemove?: () => void
}) {
  const [removing, setRemoving] = useState(false)

  const words = (
    <>
      <span className="min-w-0 flex-1 break-words">
        {item.text}
        {item.project && <span className="text-amber-ink"> #{item.project}</span>}
        {item.details && (
          <span className="block text-xs whitespace-pre-wrap text-soft">{item.details}</span>
        )}
      </span>
      {note && <span className="shrink-0 text-xs leading-5 text-soft">{note}</span>}
    </>
  )

  return (
    <li
      className={`group -mx-2 flex items-start gap-3 rounded-md px-2 py-1.5 hover:bg-raised ${added ? 'bg-raised' : ''}`}
      onMouseLeave={() => setRemoving(false)}
    >
      {lead}
      {editor || (
        <>
          {onEdit ? (
            <button
              className="flex min-w-0 flex-1 items-start gap-3 rounded text-left select-text"
              title="Edit"
              onClick={onEdit}
            >
              {words}
            </button>
          ) : (
            <div className="flex min-w-0 flex-1 items-start gap-3">{words}</div>
          )}
          <span className="flex min-w-11 shrink-0 justify-end gap-1 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100">
            {actions}
            {onRemove &&
              (removing ? (
                <button
                  autoFocus
                  className="rounded px-1 text-xs leading-5 font-medium text-danger"
                  // WebKit takes focus from a pressed button, and the blur would
                  // remove this one before its click.
                  onMouseDown={(event) => event.preventDefault()}
                  onBlur={() => setRemoving(false)}
                  onClick={onRemove}
                >
                  Delete?
                </button>
              ) : (
                <RowButton label={`Delete ${item.text}`} title="Delete" onClick={() => setRemoving(true)}>
                  <Trash2 size={14} />
                </RowButton>
              ))}
          </span>
        </>
      )}
    </li>
  )
}

function Checkbox({
  label,
  checked,
  disabled,
  onClick,
}: {
  label: string
  checked: boolean
  disabled?: boolean
  onClick: () => void
}) {
  return (
    <button
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      className={`mt-0.5 flex size-4 shrink-0 items-center justify-center rounded border ${checked ? 'border-transparent bg-amber text-black disabled:opacity-50' : 'border-soft hover:border-amber'}`}
      onClick={onClick}
    >
      {checked && <Check size={12} strokeWidth={3} />}
    </button>
  )
}

function RowButton({ label, ...props }: { label: string } & React.ComponentProps<'button'>) {
  return <button aria-label={label} className="rounded p-0.5 text-soft hover:text-ink" {...props} />
}
