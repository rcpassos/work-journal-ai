//! A copy of the journal a day, the newest thirty kept. To go back to one, quit
//! the app and put it in place of `work-journal.db`.

use sqlx::SqlitePool;
use std::path::Path;

const KEPT: usize = 30;

/// `work-journal-20260903T084500.db`, in UTC. Earlier versions named them the
/// same way, so theirs count too.
const NAME: &str = "work-journal-%Y%m%dT%H%M%S.db";

/// How much of a name says which day it is from.
const DAY: usize = "work-journal-20260903".len();

pub async fn daily(directory: &Path, pool: &SqlitePool) -> Result<(), String> {
    let name: String = sqlx::query_scalar("SELECT strftime(?, 'now')")
        .bind(NAME)
        .fetch_one(pool)
        .await
        .map_err(|error| error.to_string())?;
    back_up_as(&name, directory, pool).await
}

async fn back_up_as(name: &str, directory: &Path, pool: &SqlitePool) -> Result<(), String> {
    let failed = |error: std::io::Error| error.to_string();
    std::fs::create_dir_all(directory).map_err(failed)?;

    let mut backups = std::fs::read_dir(directory)
        .map_err(failed)?
        .filter_map(|entry| entry.ok()?.file_name().into_string().ok())
        .filter(|name| is_backup(name))
        .collect::<Vec<_>>();
    if backups.iter().any(|backup| backup[..DAY] == name[..DAY]) {
        return Ok(());
    }

    // Written under another name first, so half a copy never passes for one.
    let partial = directory.join("partial.tmp");
    let _ = std::fs::remove_file(&partial);
    sqlx::query("VACUUM INTO ?")
        .bind(partial.to_string_lossy())
        .execute(pool)
        .await
        .map_err(|error| error.to_string())?;
    std::fs::rename(&partial, directory.join(name)).map_err(failed)?;

    backups.push(name.to_string());
    backups.sort();
    for old in backups.iter().rev().skip(KEPT) {
        std::fs::remove_file(directory.join(old)).map_err(failed)?;
    }
    Ok(())
}

/// Nothing else in the folder is ever counted or deleted.
fn is_backup(name: &str) -> bool {
    name.strip_prefix("work-journal-")
        .and_then(|name| name.strip_suffix(".db"))
        .is_some_and(|instant| {
            instant.len() == 15
                && instant.char_indices().all(|(at, character)| match at {
                    8 => character == 'T',
                    _ => character.is_ascii_digit(),
                })
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_one_a_day_and_the_newest_thirty() {
        tauri::async_runtime::block_on(async {
            let folder = tempfile::tempdir().unwrap();
            let directory = folder.path().join("backups");
            let journal = folder.path().join("journal.db");
            let pool = SqlitePool::connect(&format!("sqlite:{}?mode=rwc", journal.display()))
                .await
                .unwrap();
            // SQLite writes no file at all for a database with nothing in it.
            sqlx::query("CREATE TABLE notes (id)").execute(&pool).await.unwrap();
            let names = || {
                let mut names = std::fs::read_dir(&directory)
                    .unwrap()
                    .map(|entry| entry.unwrap().file_name().into_string().unwrap())
                    .collect::<Vec<_>>();
                names.sort();
                names
            };

            daily(&directory, &pool).await.unwrap();
            daily(&directory, &pool).await.unwrap();
            assert_eq!(names().len(), 1);
            assert!(is_backup(&names()[0]));
            std::fs::remove_file(directory.join(&names()[0])).unwrap();

            std::fs::write(directory.join("work-journal-mine.db"), "").unwrap();
            for day in 1..=31 {
                let name = format!("work-journal-202501{day:02}T120000.db");
                back_up_as(&name, &directory, &pool).await.unwrap();
            }
            let names = names();
            assert_eq!(names.len(), KEPT + 1);
            assert_eq!(names[0], "work-journal-20250102T120000.db");
            assert_eq!(names[KEPT], "work-journal-mine.db");
        });
    }
}
