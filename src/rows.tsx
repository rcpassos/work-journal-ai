import { useState } from 'react'
import { Check, ListTodo, Moon, Trash2 } from 'lucide-react'
import { EditLine } from './EntryLine'
import { shiftDay } from './journal/days'
import { joinProject, parseEntry, parseTask, type Entry } from './journal/entry'
import type { LogItem, Task, TaskChange } from './journal/journal'
import { formatSchedule } from './journal/schedule'
import { TaskEditor } from './TaskEditor'

export function TaskRow({
  task,
  today,
  projects,
  added,
  onComplete,
  onEdit,
  onRemove,
}: {
  task: Task
  today: string
  projects: string[]
  added: boolean
  onComplete: () => void
  /** Answers whether it was saved. */
  onEdit: (change: TaskChange) => Promise<boolean>
  onRemove: () => void
}) {
  const [editing, setEditing] = useState(false)
  const { schedule } = task
  const overdue = schedule !== null && schedule.date < today
  const canWait = schedule === null || (schedule.date <= today && schedule.repeat === null)

  if (editing) {
    return (
      <li className="-mx-2 my-1 rounded-md bg-raised p-3">
        <TaskEditor
          task={task}
          projects={projects}
          onSave={async (change) => {
            // Stays open when it could not be saved, with everything typed.
            if (await onEdit(change)) setEditing(false)
          }}
          onCancel={() => setEditing(false)}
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
      onEdit={() => setEditing(true)}
      onRemove={onRemove}
      actions={
        canWait && (
          <RowButton
            label={`Move ${task.text} to tomorrow`}
            title="Tomorrow"
            onClick={() =>
              void onEdit({
                text: task.text,
                project: task.project,
                details: task.details,
                schedule: { date: shiftDay(today, 1), time: schedule?.time ?? null, repeat: null },
              })
            }
          >
            <Moon size={14} />
          </RowButton>
        )
      }
    />
  )
}

export function LogRow({
  item,
  projects,
  added,
  onUndo,
  onEdit,
  onRemove,
}: {
  item: LogItem
  projects: string[]
  added: boolean
  onUndo: () => void
  /** With a task when the note turns out to be one. */
  onEdit: (entry: Entry) => void
  onRemove: () => void
}) {
  const [editing, setEditing] = useState(false)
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
        editing && (
          <EditLine
            label={`Edit ${item.text}`}
            value={joinProject(item)}
            parse={(text) => parseEntry(text, new Date())}
            projects={projects}
            onSave={(entry) => {
              setEditing(false)
              onEdit(entry)
            }}
            onCancel={() => setEditing(false)}
          />
        )
      }
      onEdit={isNote ? () => setEditing(true) : undefined}
      onRemove={item.occurrence === null ? onRemove : undefined}
      actions={
        isNote && (
          <RowButton
            label={`Make ${item.text} a task`}
            title="Make it a task"
            onClick={() => {
              // "Tomorrow" is counted from when it was written.
              const task = parseTask(joinProject(item), new Date(item.at))
              if (task !== null) onEdit(task)
            }}
          >
            <ListTodo size={14} />
          </RowButton>
        )
      }
    />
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
