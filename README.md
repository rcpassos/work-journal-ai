# Work Journal

One screen for what you did and what is next. Type a line or say it, in Portuguese or English.

For macOS on Apple Silicon. No account and no server: everything is in one file on your Mac.

## Install

```bash
curl -fsSL https://raw.githubusercontent.com/rcpassos/work-journal-ai/main/install.sh | bash
```

The app is not signed with a paid Apple account, and installed this way it does not need to be. **Check for Updates…** in the menu bar brings later versions.

## Use

The app lives in the menu bar.

| Hotkey | |
| --- | --- |
| `Ctrl+Shift+Cmd+J` | Open the journal, or put it away |
| `Ctrl+Shift+Cmd+K` | Speak an entry |

**A line is a note**, logged under today:

```
Fixed the login redirect #acme
```

**A line starting with `[]` is a task.** End it with when it is due, if it is:

```
[] Enviar fatura amanhã às 15h
[] Standup every weekday 9:30 #acme
[] Pagar renda dia 31 todos os meses
```

- Ticking a task off adds it to the day's log, so nothing is written twice.
- A task with a time gets a macOS reminder, with a **Complete** button.
- `#name` first or last files the line under a project. Tab completes one used before.
- Click a task to add a description or change when it is due and how it repeats. Click a note to change its line.
- The moon moves a task to tomorrow.
- Logged something you still have to do? Point at the note and press the list icon, or put `[]` in front of its line.
- Go back a day to add what you forgot.
- **Copy** puts a standup (your last working day and what is to do), or the day, week or month on screen, on the clipboard as Markdown.

### Speaking

Press the hotkey, speak, and stop. The entry saves itself and the window goes away.

Anything you say is a note, unless it starts with "tarefa", "lembra-me de", "task" or "remind me to":

> Tarefa enviar fatura amanhã às 15 horas

The Mac does the listening. Once, in **System Settings › Keyboard › Dictation**, turn Dictation on and add Portuguese to its languages.

### Siri

To add an entry by voice alone, make a shortcut in the Shortcuts app with these three actions, and name it, for example, "Journal":

1. **Dictate Text**, with Portuguese as its language
2. **URL Encode** the dictated text
3. **Open URLs**: `workjournal://add?text=` followed by the encoded text

Then say "Hey Siri, Journal".

### Changing the hotkeys

Put them in `~/Library/Application Support/com.rafaelpassos.work-journal/settings.json` and start the app again:

```json
{ "hotkey": "Ctrl+Shift+Cmd+J", "speakHotkey": "Ctrl+Shift+Cmd+K" }
```

## Your data

The journal is `work-journal.db`, a SQLite file in that same folder. A copy is made every day in `backups` beside it, and the newest 30 are kept. To go back to one, quit the app and put it in place of `work-journal.db`.

The app uses the network only when you check for updates. A check gives up after 30 seconds, and a download after a minute in which nothing arrives or half an hour in all. You can then try again, and the installed version stays as it was.

## Development

See [CONTRIBUTING.md](CONTRIBUTING.md). MIT licence.
