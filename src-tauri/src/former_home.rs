//! The app was `com.pipecodes.work-journal` up to 0.21.0. macOS names an app's
//! folder after its identifier, so the journal, its backups and `settings.json`
//! have to follow it to the new one.

use std::{io, path::Path};
use tauri::{
    plugin::{self, TauriPlugin},
    Manager, Wry,
};

const FORMER: &str = "com.pipecodes.";
const CURRENT: &str = "com.rafaelpassos.";

/// Must be added before the SQL plugin, which creates an empty journal where it
/// finds none. A failed move stops the app, so that never happens.
pub fn init() -> TauriPlugin<Wry> {
    plugin::Builder::new("former-home")
        .setup(|app, _| {
            let current = app.path().app_config_dir()?;
            let identifier = app.config().identifier.replacen(CURRENT, FORMER, 1);
            move_in(&current.with_file_name(identifier), &current)?;
            Ok(())
        })
        .build()
}

fn move_in(former: &Path, current: &Path) -> io::Result<()> {
    let has_journal = |folder: &Path| folder.join("work-journal.db").try_exists();
    if has_journal(current)? || !has_journal(former)? {
        return Ok(());
    }
    std::fs::rename(former, current)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn moves_the_journal_once_and_never_over_another() {
        let library = tempfile::tempdir().unwrap();
        let former = library.path().join("former");
        let current = library.path().join("current");
        let journal = |folder: &Path| fs::read_to_string(folder.join("work-journal.db")).unwrap();

        // A new install has nothing to move.
        move_in(&former, &current).unwrap();
        assert!(!current.exists());

        fs::create_dir_all(former.join("backups")).unwrap();
        fs::write(former.join("work-journal.db"), "mine").unwrap();
        fs::write(former.join("settings.json"), "{}").unwrap();
        move_in(&former, &current).unwrap();
        assert_eq!(journal(&current), "mine");
        assert!(current.join("backups").exists() && current.join("settings.json").exists());
        assert!(!former.exists());

        fs::create_dir(&former).unwrap();
        fs::write(former.join("work-journal.db"), "older").unwrap();
        move_in(&former, &current).unwrap();
        assert_eq!(journal(&current), "mine");

        // Something in the way is an error, not an empty journal.
        fs::remove_file(current.join("work-journal.db")).unwrap();
        move_in(&former, &current).unwrap_err();
        assert_eq!(journal(&former), "older");
    }
}
