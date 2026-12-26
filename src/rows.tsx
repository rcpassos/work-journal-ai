import { useState } from 'react'
import { Check, Moon, Trash2 } from 'lucide-react'
import { EditLine } from './EntryLine'
import { shiftDay } from './journal/days'
import { formatEntry, parseTask, splitProject, type Entry } from './journal/entry'
import type { LogItem, Task } from './journal/journal'
import { formatSchedule } from './journal/schedule'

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
  onEdit: (entry: Entry) => void
  onRemove: () => void
}) {
  const { schedule } = task
  const overdue = schedule !== null && schedule.date < today
  const canWait = schedule === null || (schedule.date <= today && schedule.repeat === null)

  return (
    <Row
      item={task}
      added={added}
      projects={projects}
      lead={<Checkbox label={`Complete ${task.text}`} checked={false} onClick={onComplete} />}
      note={
        schedule && (
          <span className={overdue ? 'text-danger' : ''}>{formatSchedule(schedule, today)}</span>
        )
      }
      value={formatEntry(task)}
      parse={(text) => parseTask(text, new Date())}
      onEdit={onEdit}
      onRemove={onRemove}
      actions={
        canWait && (
          <RowButton
            label={`Move ${task.text} to tomorrow`}
            title="Tomorrow"
            onClick={() =>
              onEdit({
                kind: 'task',
                text: task.text,
                project: task.project,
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
  onEdit: (entry: Entry) => void
  onRemove: () => void
}) {
  const isNote = item.kind === 'note'
  return (
    <Row
      item={item}
      added={added}
      projects={projects}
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
      value={formatEntry({ ...item, schedule: null })}
      parse={(text) => {
        const said = splitProject(text.trim())
        return said.text === '' ? null : { kind: 'note', ...said, schedule: null }
      }}
      onEdit={isNote ? onEdit : undefined}
      onRemove={item.occurrence === null ? onRemove : undefined}
    />
  )
}

function Row({
  item,
  lead,
  note,
  added,
  projects,
  value,
  parse,
  actions,
  onEdit,
  onRemove,
}: {
  item: { text: string; project: string | null; details: string | null }
  lead: React.ReactNode
  note?: React.ReactNode
  added: boolean
  projects: string[]
  value: string
  parse: (text: string) => Entry | null
  actions?: React.ReactNode
  onEdit?: (entry: Entry) => void
  onRemove?: () => void
}) {
  const [editing, setEditing] = useState(false)
  const [removing, setRemoving] = useState(false)

  const words = (
    <>
      {item.text}
      {item.project && <span className="text-amber-ink"> #{item.project}</span>}
    </>
  )

  return (
    <li
      className={`group -mx-2 flex items-start gap-3 rounded-md px-2 py-1.5 hover:bg-raised ${added ? 'bg-raised' : ''}`}
      onMouseLeave={() => setRemoving(false)}
    >
      {lead}
      {editing && onEdit ? (
        <EditLine
          label={`Edit ${item.text}`}
          value={value}
          parse={parse}
          projects={projects}
          onSave={(entry) => {
            setEditing(false)
            onEdit(entry)
          }}
          onCancel={() => setEditing(false)}
        />
      ) : (
        <>
          <div className="min-w-0 flex-1 break-words">
            {onEdit ? (
              <button className="rounded text-left select-text" title="Edit" onClick={() => setEditing(true)}>
                {words}
              </button>
            ) : (
              words
            )}
            {item.details && <p className="text-xs whitespace-pre-wrap text-soft">{item.details}</p>}
          </div>
          <span className="shrink-0 text-xs leading-5 text-soft">{note}</span>
          <span className="flex min-w-11 shrink-0 justify-end gap-1 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100">
            {actions}
            {onRemove &&
              (removing ? (
                <button
                  autoFocus
                  className="rounded px-1 text-xs leading-5 font-medium text-danger"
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
