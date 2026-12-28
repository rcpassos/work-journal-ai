# Changelog

What changed in each released version, newest first. Every `vX.Y.Z` section here is published verbatim as that release's notes, so each bullet is a plain sentence, with no Markdown emphasis. See [CONTRIBUTING.md](CONTRIBUTING.md#releasing).

## 0.23.6 — 2026-12-28

- What you change in a task while two saves of it are still running is no longer lost when it goes back to what the first one saved: the editor stays open with it, and the next Save stores it.
- Saving a repeating task twice no longer says that it was changed in the meantime when the only change was your own first save, moved to the next day because that day was already done.
- When a repeating task is completed or changed elsewhere while you edit it, the editor shows the day it is really due once you save. It could show an earlier day, though the right one was stored.

## 0.23.5 — 2026-12-28

- Cancelling an edit of a task while it is still being saved, and opening the task again, no longer closes the second edit and loses what was typed in it.
- What you type about a task after pressing Save, while it is still being saved, is no longer lost: the editor stays open with it, and the next Save stores it.
- A task being edited when the day turns moves to To do with what you typed, and with the choice between that and what is stored when there is one. It used to close.
- A task being edited under Later stays on screen when Later is closed.
- What you type about a task is kept while you search or look at another day. The footer says that the task is still being edited, with a button that brings it back.
- When installing fails, the install command only puts back a copy of Work Journal that can run. It passes over a damaged one, and neither deletes it nor calls it the version you had.
- Running the install command still repairs a damaged Work Journal. What was there is kept beside it, and the installer says where.
- A file, folder or link of yours named .work-journal.unopened, the name of a hidden mark the installer keeps, is no longer replaced or deleted. When it is in the way, the installer says so and leaves the installed app alone.

## 0.23.4 — 2026-12-28

- The libraries the app is built with are updated to versions that fix known security problems, including the one that secures its connection when it checks for and downloads updates.

## 0.23.3 — 2026-12-28

- The install command only moves, puts back or deletes copies of Work Journal it kept itself. A file or folder of yours with a similar name stays where it is, and when one is in the way the installer says so and leaves the installed app alone.
- Editing a task saves only the fields you change. It could bring back an older line, description, date or repeat when the screen had not refreshed since they were saved.
- If a field you changed was also changed in the meantime, nothing is saved until you choose: the editor shows what is stored, and keeps what you typed.
- A task that is completed, deleted or moved to another day while you edit it no longer takes what you typed with it. The editor stays open and says what happened when you save.
- Editing a note no longer replaces a newer version of it that the screen had not caught up with. The editor shows what is stored, keeps what you typed, and lets you choose.
- A note that cannot be saved stays open with what you typed. If you have moved on to another day or a search, the window says so and shows it again when you ask.

## 0.23.2 — 2026-12-28

- If installing or updating with the install command fails, the version you already had stays, or is put back, and the installer says what went wrong.
- What you were typing is no longer lost when you start speaking: it comes back once the spoken entry is saved or cancelled.
- Typed entries save again after a spoken one is cancelled with Escape.
- When a spoken entry cannot be saved, its text returns to the line and what you were typing is kept behind it.
- Saving that text again stores what you said: Tarefa enviar fatura becomes a task, as when it is spoken, and it goes to the day you said it.
- An entry from a Siri Shortcut that cannot be saved is no longer thrown away: its text goes to the line, or waits behind what you are typing there.
- When Dictation does not start, the line goes straight back to typing and says so.
- An entry that was saved no longer comes back to the line when only showing it fails, which invited saving it twice. The window says it could not refresh, and Refresh tries again.
- Changing days quickly, or adding through Siri while another day is open, always ends with the right day and its latest entries on screen.
- What went wrong or was done while the window was away, such as completing a task from its reminder, is still said when the window comes back.
- Changing a repeating task to a day it was already done now says, before it is saved, which day it will be due instead.
- Undoing a repeating task no longer erases that it was done when the task was changed in the meantime.
- Searching for # or null no longer finds tasks that have no project or description.
- The journal is backed up on each day the app is used, by the Mac's own calendar. A day could be missed when the app stayed open past midnight.
- A backup that fails, or is missed while the Mac sleeps, is made the next time the app can.
- A line that starts with an issue number and a colon, such as #42: fixed login #acme, can be saved, and is filed under acme.
- A task such as #acme #42 Fix login stays under acme. It used to move to a project called 42.
- Completing a task, or moving it to another time, while macOS is still asking to allow notifications no longer leaves its old reminder behind.
- When macOS does not take a reminder, the window says so and offers to try again. The task itself is saved either way.
- Reminders are set as soon as you come back to the window after allowing them in System Settings.
- Checking for updates and downloading one no longer wait for ever when the connection stalls. The window says so, and the installed version stays as it was.
- The button to update stays after a failed update, to try again. "Updating…" stays on screen until it is over, though the window is left meanwhile.
- Moving a task to tomorrow changes only its date. It could bring back an older line, description or time when the screen had not refreshed since they were saved.
- Editing a task always shows the day it will be due, also while Tab can finish its project.
- Reminders follow your tasks even when the log or the list of projects cannot be read.
- After you cancel a spoken entry with Escape, late words from Dictation no longer replace what you were typing while a key such as Shift is held, and an accent typed right away, such as ã, is kept.
- When the install command fails twice in a row, the version put back is the last one that worked, not an older one.
- Making a note a task uses the note as it was last saved, even when the screen still shows an older line.

## 0.23.1 — 2026-12-27

- The second click of deleting a note or a task works again.
- A spoken entry no longer stays in the line after it is saved: Dictation is stopped first.
- Press the microphone or the speaking hotkey again to stop and save right away.

## 0.23.0 — 2026-12-27

- Click a task to add a description and to change its date, time and repeat with pickers.
- A note can become a task: press the list icon beside it, or put [] in front of its line. A date at its end, such as tomorrow 15:00, becomes when it is due.
- A repeating task with a date its repeat does not fall on now says, before it is saved, which day it will start.
- Speaking an entry now works: the microphone button said it was listening, but macOS had not started.

## 0.22.0 — 2026-12-26

- Work Journal is now one screen with one line for everything: type what you did, or start with [] for something to do.
- Entries can be spoken, in Portuguese or English: press Ctrl+Shift+Cmd+K, speak, and stop.
- Say or type when a task is due, such as amanhã às 15h or every weekday 9:30, instead of filling in a form.
- A Siri Shortcut can add entries through workjournal:// links.
- Ticking off a task adds it to the day's log.
- One click copies a standup, or a day, week or month.
- Your notes and tasks carry over, and nothing is changed about how they are stored.
- Gone are commits and calendar meetings as notes, AI summaries, Markdown export, onboarding, and the settings window. The task and View Tasks hotkeys are gone too.
- The app has a new identifier, com.rafaelpassos.work-journal. Your journal, backups and hotkeys move to its folder the first time it opens, and macOS may ask again to allow notifications.

## 0.21.0 — 2026-10-31

- View Tasks now has a global Hotkey, initially Ctrl+Shift+Cmd+L, which you can remap independently in Settings and see in the Tray Menu.

## 0.20.0 — 2026-10-30

- Daily Tasks now keeps Add Task above the rows and automatically shows tasks due today or overdue after your saved priorities.
- Removing a saved priority leaves a still-due task visible; use Add existing to give automatic work a persistent priority.

## 0.19.0 — 2026-10-26

- Searching for a Task or opening its Task Alert now takes you to Daily Tasks when the Task is selected there, and otherwise to the appropriate broader list, without changing what is in Daily Tasks.

- Daily Tasks can now be prioritized with drag handles, keyboard controls, and Move to top or Move to bottom actions, with the saved order retained across restarts.

- The Task Creation window now offers Add to Daily Tasks, initially unchecked, so you can capture work directly into the bottom of your working list.

- Tasks View now opens on a persistent Daily Tasks list, where you can select existing Open Tasks, keep them in your chosen append order across days and restarts, and remove or complete work without losing the broader task lists.
- Completing work in Daily Tasks now offers an immediate Undo that puts it back at its previous position, for ordinary and recurring work alike; reopening later still leaves it outside the list.

## 0.18.1 — 2026-10-15

- Undo Completion now preserves completion history when another window stops recurrence while the undo is being processed.

## 0.18.0 — 2026-10-13

- Each repository can observe several selected branches, or all branches when the selection is empty, so development work can arrive before it reaches the default branch.
- Existing repositories keep observing their default branch until you change the selection; missing selected branches are explained and shared commits are added only once.
- Author address suggestions follow the observed branches and refresh when their selection changes, so an address used only on develop can be chosen.
- Repositories with non-UTF-8 branch names continue to be observed, including when all branches are selected.

## 0.17.1 — 2026-10-13

- A Pause or Resume now survives concurrent Observing changes made in another window.
- Restoring a backup with altered table or index definitions is now refused before it can break journal writes or remove data constraints.
- Pausing Observing during a commit sweep now keeps work authored during the Pause out of the journal, and disabling Observing or removing a repository takes effect during that sweep.
- An interrupted restore now keeps the previous journal’s committed Notes recoverable in its rollback.
- Repeated submissions while a Note or Task is saving now create one record, and a pending save no longer discards a newer draft.
- A failed backup no longer appears as a successful snapshot or delays the next automatic attempt, and existing backups are preserved.
- Restoring a rollback or journal with recent committed Notes still in its SQLite WAL now preserves those Notes.
- Completing an old Task Alert no longer completes a commitment that another window rescheduled while the action was being processed.
- Editing a Task's wording preserves concurrent completions, and conflicting schedule edits keep your draft for another save.

## 0.17.0 — 2026-10-04

- Settings is split into five tabs along the top, General, Sources, Intelligence, Data and About, and Check for Updates… in the menu bar opens the About tab.
- Every Settings row shows its one-line description, rows are labelled by what they hold, and the fine print is shorter.
- Each repository in Settings is a compact card with its details folded away, and Pause sits in the Commits row.

## 0.16.1 — 2026-10-04

- Typing in Search stays responsive when a short term matches a large part of the journal.
- Amending, rebasing or squash-merging a branch other than the default one no longer adds its commits to the journal twice: commits are read from the default branch only, even in a repository that was not cloned.
- Restoring a backup whose migration records were altered is now refused up front, instead of restoring it and then failing to open the app on every launch.
- Export names the year on every day heading and every completion time, so a journal that spans years no longer repeats the same date.
- Copying a Digest, Review Material or Work Summary Material across a year boundary names the year on its day headings too.

## 0.16.0 — 2026-09-30

- Settings can add your commits to the journal: choose repositories and the addresses that are you, and each commit you make becomes a Note on the day you authored it.
- Commits from before you turn it on, or from while it or a repository was off, are never added.
- Each repository can skip commits whose subject begins with a prefix you write, such as release commits.
- Hovering a commit's Note in History names the commit and its repository.
- Each repository in Settings now carries the Project its commits are filed under: its own name is offered first, and nothing is filed under anything unless you pick or type it.
- Renaming a Project renames what the repositories mapped to it are filed under too, and a Project one of them holds stays around — discoverable and renameable — until nothing names it.
- Observing can be paused from the Tray Menu or Settings, for an hour, until tomorrow, or until resumed: work done during a pause never enters the journal, however late a sweep meets it.
- While a pause is in force the Tray Menu and Settings both say so and say until when, and a pause with an end runs out on its own.
- Each repository in Settings shows the last Note it produced and when it arrived, or that nothing has arrived since you turned this on.
- A repository that cannot be read says why beside it, such as a folder that is gone or a default branch that cannot be resolved, and the other repositories keep producing Notes.
- Hovering a meeting in History says it came from your calendar, for meetings imported from now on.
- Tasks can hold optional multiline details, editable before or after completion and included in search, journal exports, and Work Summary and Review Material.

## 0.15.1 — 2026-09-21

- Settings scrolls in one place again, instead of showing a second scrollbar inside the page.

## 0.15.0 — 2026-09-20

- The tray menu has a Check for Updates item, so an update can be looked for without opening Settings.
- The app is coloured after its own logo: a warm neutral palette with the logo's amber as the accent, in both light and dark.
- Settings is grouped into named sections, each a card with its rows divided by hairlines.
- Each settings row explains itself through an info icon beside its name instead of carrying a paragraph of text at all times.

## 0.14.1 — 2026-09-16

- The project now lives at github.com/rcpassos/work-journal-ai, and the app's repository links and update feed point there.

## 0.14.0 — 2026-09-14

- Standup Post is now Work Summary: Notes and completed work for a selected period with all current commitments, generated by a model on request.
- Work Summary Material copies the selected period's records without a model configured, separately from the generated prose.
- Settings holds a Work Summary Prompt with a new default; old Standup Prompt values are not carried over.
- Work Summary has its own date-range calendar and presets, independent of History, opening on This week.
- Each Work Summary shows the range it was written from and when it was written, and is marked outdated when it no longer matches the current selection.
- Regeneration is explicit, and a failed one keeps the previous result.
- The Work Summary copy button reads Copy Work Summary Material, naming what it copies apart from the generated summary.

## 0.13.0 — 2026-09-08

- Settings has a What's new group: what the running version changed, from the changelog the app shipped with, and every earlier version a press away. No check for updates, and no network.

## 0.12.0 — 2026-09-08

- Settings shows what a release changed before you install it: the version's changelog, from the release itself, under the Updates control and up until the app restarts into it.
- The README is now the page a user reads, and the contributor instructions moved to CONTRIBUTING.md.

## 0.11.1 — 2026-09-07

- Copies are named by what they contain — Digest, Standup Material, Review Material — and each surface offers exactly one copy control instead of two that looked alike.

## 0.11.0 — 2026-09-07

- First launch walks through Onboarding: what the app is, the Hotkey, Start at Login, and a replay from Settings if you want it again.
- Onboarding has you capture a practice Note and then find it in History.
- Meeting Import and Model Access are offered as Onboarding steps, so the two settings that need your input are asked for once rather than discovered later.

## 0.10.1 — 2026-09-06

- Backup retention now prunes the oldest snapshots instead of the newest, and a restore is staged atomically so a failed one leaves the journal untouched.
- Restore candidates are validated by their columns, not only their table names, and impossible dates are refused in snapshot names and in refiling.
- The Model Base URL must be https before the API Key is attached to it, and a URL's own query or fragment survives the chat path being joined onto it.
- Every pending Task Alert keeps its Complete action, not just the last one, and a completed slot can never be reopened by editing the series.

## 0.10.0 — 2026-09-04

- The journal backs itself up automatically and on demand, and can be restored from any snapshot.
- History offers Review Material, a lossless rendering of the selected range for a model to read.
- Tasks can be searched by what they say.
- A Task can only be completed at the slot it still holds.
- The download page was rebuilt around what the app has become.

## 0.9.1 — 2026-09-03

- Standup Material can be copied without a model configured.
- Completed Task Occurrences are included in the Standup Post.
- A Project can be renamed or merged across every Note filed under it.
- macOS notifications arrive under the app's own identity again.

## 0.9.0 — 2026-09-02

- The app updates itself: Settings › Updates › Check for updates downloads the next version and restarts into it, with no DMG and no terminal.

## 0.8.2 — 2026-09-02

- Every settings save is confirmed with a toast.
- Settings sits at the end of the Main Window sidebar.

## 0.8.1 — 2026-09-01

- Settings text inputs sit below their labels.

## 0.8.0 — 2026-09-01

- Standup Post: the day's Notes and Tasks written up as a post, generated by a model.
- Model Access lives in Settings, with the API Key in the macOS Keychain.
- Settings seed only the values you have not already changed.

## 0.7.2 — 2026-08-31

- Task rows lay out better, and scheduled rows show the year.

## 0.7.1 — 2026-08-31

- Internal only: the names shared between Rust and TypeScript are checked by a test.

## 0.7.0 — 2026-08-27

- One Main Window holds History, Tasks and Settings as sections, with a menu bar of its own and a Dock icon while it is open.
- A Capture or a Task you were typing survives the Main Window opening.
- Dismissing a Capture hands focus back without hiding the app.

## 0.6.1 — 2026-08-27

- An empty date field no longer claims today's date.

## 0.6.0 — 2026-08-26

- Tasks: create, manage, complete and export them.
- Tasks can recur, and each Task Occurrence keeps its own history.
- Scheduled Tasks deliver local macOS Task Alerts.

## 0.5.1 — 2026-08-25

- Patched eight dependency advisories in the lockfile.

## 0.5.0 — 2026-08-25

- A designed interface throughout: palette, type scale and icons, applied to the Capture, History and Settings windows and to the window chrome.
- Today's meetings can be imported as Notes, skipping all-day events.
- The tray shows today's Captured Note count, the Hotkey it answers to, and offers yesterday's Digest.
- The Capture window grows to fit its Project Predictions.

## 0.4.1 — 2026-08-11

- Settings shows the app version.

## 0.4.0 — 2026-08-05

- Projects are first-class filing: a Capture assigns one with a leading `#name`, offers Predictions as you type it, and History narrows by Project and can refile a Note.
- Filter Presets: one-shot named ranges on History.
- Day Start is gone — a Journal Day is the local calendar day the Note was captured in.

## 0.3.4 — 2026-08-02

- The Tray Menu no longer closes immediately on the first click.
- A window opens in the palette it is going to keep.

## 0.3.3 — 2026-08-02

- The Capture window's corners are rounded.

## 0.3.2 — 2026-08-02

- Dates and times are written the way your own machine writes them.
- A Note takes the width of the window it is in, and the Digest button is named after the Digest.
- A refused Capture says so instead of leaving a window open.

## 0.3.1 — 2026-08-01

- The Search field gives way so Copy All stays on screen.

## 0.3.0 — 2026-08-01

- Search finds a Note by what it says and goes to its day.
- History reads one day as the Filter it is.
- A correction that fails is reported rather than silenced, and a Journal Day the journal cannot have been written in is refused.

## 0.2.0 — 2026-07-29

- Dark mode, accessible names, and a failed render that says so instead of showing nothing.

## 0.1.2 — 2026-07-27

- The app's mark appears where each surface expects it.

## 0.1.1 — 2026-07-27

- An icon of its own, a page to be downloaded from, and a separate journal for dev builds.

## 0.1.0 — 2026-07-27

- First release: a menu-bar app that captures a Note from the Tray Menu or a global Hotkey, keeps it in a local journal, and shows it in History — where a range can be selected, a Note edited, refiled or deleted, and the Filter copied out as a Digest. Settings holds the Hotkey and Start at Login. Pushing a version tag publishes a DMG.
