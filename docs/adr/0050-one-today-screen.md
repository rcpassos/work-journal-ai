# One Today screen

Work Journal had grown to about 36,000 lines: four windows, git and calendar import, AI summaries, onboarding, five tabs of settings, and separate places for notes and tasks. It is used by one person, for whom logging, managing tasks and getting a summary out had each become work. So it was rebuilt around one screen and one line.

Decisions 0001 to 0049 were removed with the code they were about. They are in the repository at tag `v0.21.0`. What still holds is here.

## What was decided

- **One line adds everything.** What it says decides whether it is a note or a task, and when it is due. There is no form for adding.
- **A task is edited in a form.** It opens in place of the task's row, with its line, a description, and pickers for when it is due and how it repeats. At first a task was edited as the line that would create it: nothing on screen said the date could be changed, a mistyped one became part of the text, and a description had nowhere to go. A note is still only a line.
- **Ticking off a task is logging it.** The log is read from notes and completed tasks together. Nothing is copied between them.
- **macOS does the listening.** The app starts system Dictation in its own field. It is free, works offline, knows Portuguese, and needs no microphone permission, which macOS would ask for again after every update of an app without a paid signature. The cost is that its languages are chosen in System Settings.
- **No paid Apple account.** Only quarantined apps need notarizing. `curl` does not quarantine, so `install.sh` avoids it, and updates install themselves.
- **No settings screen.** The two hotkeys can be changed in a file.
- **The date parser is our own.** chrono-node was tried, and misses everyday Portuguese such as "às 15h", "3 da tarde" and "daqui a 3 dias", and every repeat.

## What still holds

- **The database schema is unchanged**, so an existing journal opens as it is, and 0.21.0 can still open it afterwards. Columns and tables the app no longer uses stay.
- **A migration that has shipped is never edited**, not even its comments. SQLx refuses to open a journal whose migrations do not match what was applied.
- **A repeating task has one open occurrence**, and moving to the next is one transaction, run in Rust because the SQL plugin may use a different connection for every call.
- **macOS holds the reminders**, not the app, so they arrive when it is closed. The journal is what counts: reminders are replaced from it whenever it changes.
