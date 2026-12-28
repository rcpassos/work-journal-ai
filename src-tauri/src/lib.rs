//! Everything the window cannot do for itself: the menu bar icon, the two
//! hotkeys, dictation, reminders, the daily backup, and updates. The journal
//! and all of its rules live in `src/journal`.

mod backup;
mod former_home;
mod reminders;
mod updates;

use reminders::{Reminder, Reminders};
use std::sync::Mutex;
use tauri::{
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu},
    tray::TrayIconBuilder,
    AppHandle, Emitter, Manager, RunEvent, State, WindowEvent, Wry,
};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_deep_link::DeepLinkExt;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
use tauri_plugin_sql::{DbInstances, DbPool, Migration, MigrationKind};
use tauri_plugin_updater::UpdaterExt;

const WINDOW: &str = "main";

/// Opened, and so migrated, by `plugins.sql.preload` in `tauri.conf.json`.
const DATABASE: &str = "sqlite:work-journal.db";

const OPEN_HOTKEY: &str = "Ctrl+Shift+Cmd+J";
const SPEAK_HOTKEY: &str = "Ctrl+Shift+Cmd+K";

/// Something for the window to do. It waits in the `Inbox` until the window
/// asks, because a reminder or a link can be what starts the app. Must match
/// `Message` in `src/desktop.ts`.
#[derive(serde::Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Message {
    /// Listen for an entry.
    Speak,
    /// Add an entry that was spoken somewhere else.
    Add { text: String },
    /// "Complete" was chosen on a reminder.
    Complete {
        id: String,
        date: String,
        time: String,
    },
    CheckForUpdate,
}

#[derive(Default)]
struct Inbox(Mutex<Vec<Message>>);

fn send(app: &AppHandle, message: Message) {
    app.state::<Inbox>().0.lock().unwrap().push(message);
    if let Err(error) = app.emit("inbox", ()) {
        log::error!("could not tell the window: {error}");
    }
}

#[tauri::command]
fn take_inbox(inbox: State<Inbox>) -> Vec<Message> {
    std::mem::take(&mut *inbox.0.lock().unwrap())
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_log::Builder::new().level(log::LevelFilter::Info).build())
        .plugin(tauri_plugin_autostart::Builder::new().build())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(former_home::init())
        .plugin(
            tauri_plugin_sql::Builder::new()
                .add_migrations(DATABASE, migrations())
                .build(),
        )
        .manage(Inbox::default())
        .manage(Reminders::default())
        .enable_macos_default_menu(false)
        .invoke_handler(tauri::generate_handler![
            take_inbox,
            hide_window,
            start_dictation,
            stop_dictation,
            write_journal,
            back_up,
            sync_reminders,
            check_for_update,
            install_update,
        ])
        // Closing the window puts it away. Quit is in the menu bar.
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                hide(window.app_handle());
            }
        })
        .setup(|app| {
            let app = app.handle();
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory)?;

            // macOS sends Cmd+C, Cmd+V and Cmd+Z through this menu, and only
            // when there is one.
            app.set_menu(edit_menu(app)?)?;

            let open = register_hotkey(app, "hotkey", OPEN_HOTKEY, toggle);
            let speak = register_hotkey(app, "speakHotkey", SPEAK_HOTKEY, speak);
            build_tray(app, open.as_deref(), speak.as_deref())?;

            let handle = app.clone();
            app.deep_link().on_open_url(move |event| {
                for url in event.urls() {
                    open_link(&handle, &url);
                }
            });

            // Before launching ends, or the reminder that started the app is lost.
            reminders::watch(app.clone());

            show(app);
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("could not start Work Journal")
        .run(|_app, _event| {
            // The app was opened again while it was running.
            #[cfg(target_os = "macos")]
            if let RunEvent::Reopen { .. } = _event {
                show(_app);
            }
            #[cfg(not(target_os = "macos"))]
            let _: RunEvent = _event;
        });
}

pub fn show(app: &AppHandle) {
    let Some(window) = app.get_webview_window(WINDOW) else {
        return;
    };
    #[cfg(target_os = "macos")]
    let _ = app.show();
    if let Err(error) = window.show().and_then(|()| window.set_focus()) {
        log::error!("could not show the window: {error}");
    }
}

/// Hides the whole app rather than its window, so that macOS gives focus back
/// to whatever was in front.
fn hide(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    let hidden = app.hide();
    #[cfg(not(target_os = "macos"))]
    let hidden = app.get_webview_window(WINDOW).map_or(Ok(()), |window| window.hide());
    if let Err(error) = hidden {
        log::error!("could not hide the window: {error}");
    }
}

#[tauri::command]
fn hide_window(app: AppHandle) {
    hide(&app);
}

fn toggle(app: &AppHandle) {
    let in_front = app
        .get_webview_window(WINDOW)
        .is_some_and(|window| window.is_focused().unwrap_or(false));
    if in_front {
        hide(app);
    } else {
        show(app);
    }
}

fn speak(app: &AppHandle) {
    show(app);
    send(app, Message::Speak);
}

/// Starts macOS Dictation in the focused field, exactly as Edit > Start
/// Dictation does in other apps. macOS does the listening, in the languages
/// chosen in System Settings, so the app needs no microphone permission.
#[tauri::command]
fn start_dictation() -> bool {
    #[cfg(target_os = "macos")]
    unsafe {
        use objc2::{class, msg_send, rc::Retained, runtime::AnyObject, sel};
        let app: Retained<AnyObject> = msg_send![class!(NSApplication), sharedApplication];
        let nobody = std::ptr::null::<AnyObject>();
        msg_send![&*app, sendAction: sel!(startDictation:), to: nobody, from: nobody]
    }
    #[cfg(not(target_os = "macos"))]
    false
}

/// Stops Dictation, if it is listening, by taking the field from it and giving it
/// back. `stopDictation:` cannot do this: it is the same switch as
/// `startDictation:`, and AppKit does not notice here that Dictation has started,
/// so it only asks to start again.
#[tauri::command]
fn stop_dictation() {
    #[cfg(target_os = "macos")]
    unsafe {
        use objc2::{class, msg_send, rc::Retained, runtime::AnyObject};
        let field: Option<Retained<AnyObject>> =
            msg_send![class!(NSTextInputContext), currentInputContext];
        if let Some(field) = field {
            let _: () = msg_send![&*field, deactivate];
            let _: () = msg_send![&*field, activate];
        }
    }
}

/// `workjournal://add?text=…` adds an entry and `workjournal://speak` listens
/// for one. This is how a Siri Shortcut reaches the journal.
fn open_link(app: &AppHandle, url: &tauri::Url) {
    match url.host_str() {
        Some("speak") => speak(app),
        Some("add") => {
            let text = url.query_pairs().find(|(name, _)| name == "text");
            if let Some((_, text)) = text {
                show(app);
                send(app, Message::Add { text: text.into_owned() });
            }
        }
        _ => log::warn!("ignored a link that is neither add nor speak"),
    }
}

/// Claims a hotkey: the one `settings.json` names, or the default. Answers with
/// the hotkey, or with nothing when another app already has it.
fn register_hotkey(
    app: &AppHandle,
    setting: &str,
    default: &str,
    action: fn(&AppHandle),
) -> Option<String> {
    let hotkey = app
        .path()
        .app_data_dir()
        .ok()
        .and_then(|directory| std::fs::read(directory.join("settings.json")).ok())
        .and_then(|file| serde_json::from_slice::<serde_json::Value>(&file).ok())
        .and_then(|settings| Some(settings.get(setting)?.as_str()?.to_string()))
        .unwrap_or_else(|| default.to_string());

    let registered = app
        .global_shortcut()
        .on_shortcut(hotkey.as_str(), move |app, _, event| {
            if event.state() == ShortcutState::Pressed {
                action(app);
            }
        });
    match registered {
        Ok(()) => Some(hotkey),
        Err(error) => {
            log::error!("the hotkey {hotkey} is not available: {error}");
            None
        }
    }
}

fn edit_menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let edit = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )?;
    // The first submenu is the application's own, which stays out of sight.
    let app_menu = Submenu::with_items(
        app,
        "Work Journal",
        true,
        &[&PredefinedMenuItem::close_window(app, None)?],
    )?;
    Menu::with_items(app, &[&app_menu, &edit])
}

fn build_tray(app: &AppHandle, open: Option<&str>, speak: Option<&str>) -> tauri::Result<()> {
    let starts_at_login = app.autolaunch().is_enabled().unwrap_or(false);
    let login = CheckMenuItem::with_id(
        app,
        "login",
        "Start at Login",
        true,
        starts_at_login,
        None::<&str>,
    )?;
    let menu = Menu::with_items(
        app,
        &[
            &MenuItem::with_id(app, "open", "Open Work Journal", true, open)?,
            &MenuItem::with_id(app, "speak", "Speak an Entry", true, speak)?,
            &PredefinedMenuItem::separator(app)?,
            &login,
            &MenuItem::with_id(app, "update", "Check for Updates…", true, None::<&str>)?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?,
        ],
    )?;

    TrayIconBuilder::with_id("tray")
        .icon(tauri::include_image!("icons/tray-icon.png"))
        .icon_as_template(true)
        .menu(&menu)
        .on_menu_event(move |app, event| match event.id().as_ref() {
            "open" => show(app),
            "speak" => self::speak(app),
            "login" => {
                let wanted = login.is_checked().unwrap_or(false);
                let changed = if wanted {
                    app.autolaunch().enable()
                } else {
                    app.autolaunch().disable()
                };
                if let Err(error) = changed {
                    log::error!("could not change Start at Login: {error}");
                    let _ = login.set_checked(!wanted);
                }
            }
            "update" => {
                show(app);
                send(app, Message::CheckForUpdate);
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .build(app)?;
    Ok(())
}

/// Must match `Statement` in `src/journal/journal.ts`.
#[derive(serde::Deserialize)]
struct Statement {
    sql: String,
    params: Vec<serde_json::Value>,
}

/// Runs every statement, or none. It is here because the SQL plugin may give
/// each call from the window a different connection, which no transaction
/// survives.
#[tauri::command]
async fn write_journal(
    databases: State<'_, DbInstances>,
    statements: Vec<Statement>,
) -> Result<(), String> {
    write(&pool(&databases).await?, statements).await
}

async fn write(pool: &sqlx::SqlitePool, statements: Vec<Statement>) -> Result<(), String> {
    let mut transaction = pool.begin().await.map_err(|error| error.to_string())?;
    for Statement { sql, params } in statements {
        let mut query = sqlx::query(&sql);
        for param in params {
            query = match param {
                serde_json::Value::Null => query.bind(None::<String>),
                serde_json::Value::String(text) => query.bind(text),
                serde_json::Value::Number(number) => query.bind(number.as_i64()),
                other => return Err(format!("cannot store {other}")),
            };
        }
        query
            .execute(&mut *transaction)
            .await
            .map_err(|error| error.to_string())?;
    }
    transaction.commit().await.map_err(|error| error.to_string())
}

async fn pool(databases: &DbInstances) -> Result<sqlx::SqlitePool, String> {
    match databases.0.read().await.get(DATABASE) {
        Some(DbPool::Sqlite(pool)) => Ok(pool.clone()),
        _ => Err("the journal is not open".to_string()),
    }
}

/// Copies the journal into the `backups` folder beside it, once a day. The
/// window asks often, and is told of a failure so that it can ask again.
#[tauri::command]
async fn back_up(app: AppHandle, databases: State<'_, DbInstances>) -> Result<(), String> {
    let directory = app
        .path()
        .app_config_dir()
        .map_err(|error| error.to_string())?
        .join("backups");
    backup::daily(&directory, &pool(&databases).await?).await
}

/// Makes macOS hold exactly these reminders, asking for permission first if it
/// never has. Answers whether it is allowed to show them, and fails when it did
/// not take them all. Calls can arrive in any order: the highest `order` wins.
#[tauri::command]
async fn sync_reminders(
    app: AppHandle,
    order: u64,
    reminders: Vec<Reminder>,
) -> Result<bool, String> {
    // The permission prompt can stay open for minutes, and other commands need
    // the threads this one would hold.
    let sync = move || app.state::<Reminders>().sync(order, &reminders);
    let result = tauri::async_runtime::spawn_blocking(sync)
        .await
        .unwrap_or_else(|error| Err(error.to_string()));
    if let Err(error) = &result {
        log::warn!("could not set every reminder: {error}");
    }
    result
}

/// The version there is to update to, if any.
#[tauri::command]
async fn check_for_update(app: AppHandle) -> Result<Option<String>, String> {
    let update = updates::find(app.updater_builder(), updates::LIMITS).await?;
    Ok(update.map(|update| update.version))
}

/// Held until the app restarts. The window starts one at a time, but forgets
/// about it when it reloads, and a second must not replace the app meanwhile.
static INSTALLING: tauri::async_runtime::Mutex<()> = tauri::async_runtime::Mutex::const_new(());

/// Restarts the app when it is done, unless this is already the latest version.
#[tauri::command]
async fn install_update(app: AppHandle) -> Result<(), String> {
    let Ok(_installing) = INSTALLING.try_lock() else {
        return Err("an update is already being installed.".into());
    };
    updates::install(app.updater_builder(), updates::LIMITS, || app.restart()).await
}

/// Never edit one of these files once it has shipped: SQLx refuses to open a
/// journal whose migrations no longer match. Add a new one instead.
fn migrations() -> Vec<Migration> {
    let migration = |version, description, sql| Migration {
        version,
        description,
        sql,
        kind: MigrationKind::Up,
    };
    vec![
        migration(1, "create notes", include_str!("../migrations/0001_create_notes.sql")),
        migration(2, "notes project", include_str!("../migrations/0002_notes_project.sql")),
        migration(
            3,
            "note origin and imported meetings",
            include_str!("../migrations/0003_note_origin_and_imported_meetings.sql"),
        ),
        migration(4, "create tasks", include_str!("../migrations/0004_create_tasks.sql")),
        migration(5, "task schedule", include_str!("../migrations/0005_task_schedule.sql")),
        migration(6, "task recurrence", include_str!("../migrations/0006_task_recurrence.sql")),
        migration(
            7,
            "task occurrences one kept per slot",
            include_str!("../migrations/0007_task_occurrences_one_kept_per_slot.sql"),
        ),
        migration(
            8,
            "observe origin and handled events",
            include_str!("../migrations/0008_note_origin_observe_and_handled_events.sql"),
        ),
        migration(9, "project mappings", include_str!("../migrations/0009_project_mappings.sql")),
        migration(10, "task details", include_str!("../migrations/0010_task_details.sql")),
        migration(11, "daily tasks selection", include_str!("../migrations/0011_daily_tasks.sql")),
        migration(
            12,
            "task previous daily position",
            include_str!("../migrations/0012_task_previous_daily_position.sql"),
        ),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_write_lands_whole_or_not_at_all() {
        tauri::async_runtime::block_on(async {
            // One connection, because each one to `:memory:` is its own database.
            let pool = sqlx::sqlite::SqlitePoolOptions::new()
                .max_connections(1)
                .connect("sqlite::memory:")
                .await
                .unwrap();
            let statements = |value| serde_json::from_value::<Vec<Statement>>(value).unwrap();

            write(
                &pool,
                statements(json!([
                    { "sql": "CREATE TABLE cell (text TEXT, number INTEGER)", "params": [] },
                    { "sql": "INSERT INTO cell VALUES (?, ?)", "params": ["kept", 1] },
                    { "sql": "INSERT INTO cell VALUES (?, ?)", "params": [null, 2] },
                ])),
            )
            .await
            .unwrap();
            write(
                &pool,
                statements(json!([
                    { "sql": "INSERT INTO cell VALUES (?, ?)", "params": ["lost", 3] },
                    { "sql": "INSERT INTO nowhere VALUES (1)", "params": [] },
                ])),
            )
            .await
            .unwrap_err();

            let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM cell")
                .fetch_one(&pool)
                .await
                .unwrap();
            assert_eq!(count, 2);
        });
    }
}
