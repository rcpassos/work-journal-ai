//! A copy of the journal for each local day the app is used, the newest thirty
//! kept. To go back to one, quit the app and put it in place of
//! `work-journal.db`.

use chrono::{DateTime, Local, NaiveDate, NaiveDateTime, Utc};
use sqlx::SqlitePool;
use std::path::Path;
use tauri::async_runtime::Mutex;

const KEPT: usize = 30;

/// `work-journal-20260903T084500.db`, in UTC. Earlier versions named them the
/// same way, so theirs count too.
const NAME: &str = "work-journal-%Y%m%dT%H%M%S.db";

/// Held for a whole backup. The window can ask again before the last one is
/// done, and the second has to see what the first made.
static ONE_AT_A_TIME: Mutex<()> = Mutex::const_new(());

/// Makes today's backup, unless there is one.
pub async fn daily(directory: &Path, pool: &SqlitePool) -> Result<(), String> {
    back_up(directory, pool, Utc::now(), local_day).await
}

/// The day it was on this Mac, summer time included.
fn local_day(instant: DateTime<Utc>) -> NaiveDate {
    instant.with_timezone(&Local).date_naive()
}

async fn back_up(
    directory: &Path,
    pool: &SqlitePool,
    now: DateTime<Utc>,
    day_of: fn(DateTime<Utc>) -> NaiveDate,
) -> Result<(), String> {
    let _held = ONE_AT_A_TIME.lock().await;
    let failed = |error: std::io::Error| error.to_string();
    std::fs::create_dir_all(directory).map_err(failed)?;

    let mut backups = std::fs::read_dir(directory)
        .map_err(failed)?
        .filter_map(|entry| {
            let entry = entry.ok()?;
            let taken = taken_at(entry.file_name().to_str()?)?;
            entry.file_type().ok()?.is_file().then_some(taken)
        })
        .collect::<Vec<_>>();
    if backups.iter().any(|taken| day_of(*taken) == day_of(now)) {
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
    std::fs::rename(&partial, directory.join(name(now))).map_err(failed)?;

    // Today is safe by now, so an old one that will not go is no failure.
    backups.push(now);
    backups.sort();
    for old in backups.iter().rev().skip(KEPT) {
        if let Err(error) = std::fs::remove_file(directory.join(name(*old))) {
            log::warn!("could not delete the backup {}: {error}", name(*old));
        }
    }
    Ok(())
}

fn name(taken: DateTime<Utc>) -> String {
    taken.format(NAME).to_string()
}

/// When the backup of this name was made. Nothing else in the folder has an
/// answer, so nothing else is ever counted or deleted.
fn taken_at(file: &str) -> Option<DateTime<Utc>> {
    let taken = NaiveDateTime::parse_from_str(file, NAME).ok()?.and_utc();
    // Parsing also lets through spaces and missing zeros.
    (name(taken) == file).then_some(taken)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use tauri::async_runtime::{block_on, spawn};

    /// A journal in a temporary folder, with no backups yet.
    struct Journal {
        folder: tempfile::TempDir,
        pool: SqlitePool,
    }

    impl Journal {
        async fn new() -> Self {
            let folder = tempfile::tempdir().unwrap();
            let pool = open(&folder.path().join("journal.db")).await;
            sqlx::query("CREATE TABLE notes (text)")
                .execute(&pool)
                .await
                .unwrap();
            Self { folder, pool }
        }

        fn backups(&self) -> PathBuf {
            self.folder.path().join("backups")
        }

        async fn add(&self, note: &str) {
            sqlx::query("INSERT INTO notes VALUES (?)")
                .bind(note)
                .execute(&self.pool)
                .await
                .unwrap();
        }

        /// Backs up at a moment given in UTC, on a Mac in Lisbon.
        async fn back_up(&self, now: &str) -> Result<(), String> {
            back_up(&self.backups(), &self.pool, at(now), lisbon).await
        }

        /// Leaves an empty file among the backups.
        fn put(&self, name: &str) {
            std::fs::create_dir_all(self.backups()).unwrap();
            std::fs::write(self.backups().join(name), "").unwrap();
        }

        fn names(&self) -> Vec<String> {
            let mut names = std::fs::read_dir(self.backups())
                .unwrap()
                .map(|entry| entry.unwrap().file_name().into_string().unwrap())
                .collect::<Vec<_>>();
            names.sort();
            names
        }

        async fn notes_in(&self, backup: &str) -> Vec<String> {
            let pool = open(&self.backups().join(backup)).await;
            sqlx::query_scalar("SELECT text FROM notes")
                .fetch_all(&pool)
                .await
                .unwrap()
        }
    }

    async fn open(path: &Path) -> SqlitePool {
        SqlitePool::connect(&format!("sqlite:{}?mode=rwc", path.display()))
            .await
            .unwrap()
    }

    fn at(utc: &str) -> DateTime<Utc> {
        utc.parse().unwrap()
    }

    /// Lisbon in 2026: an hour ahead of UTC from 29 March to 25 October.
    fn lisbon(instant: DateTime<Utc>) -> NaiveDate {
        let summer = at("2026-03-29T01:00:00Z")..at("2026-10-25T01:00:00Z");
        let ahead = if summer.contains(&instant) { 1 } else { 0 };
        (instant + chrono::TimeDelta::hours(ahead)).date_naive()
    }

    #[test]
    fn backs_up_again_at_local_midnight_though_the_utc_day_is_the_same() {
        block_on(async {
            let journal = Journal::new().await;
            journal.add("Before midnight").await;
            journal.back_up("2026-07-06T08:00:00Z").await.unwrap();
            journal.add("After midnight").await;
            journal.back_up("2026-07-06T23:00:00Z").await.unwrap();

            let [first, second] = &journal.names()[..] else {
                panic!("{:?}", journal.names())
            };
            assert_eq!(first, "work-journal-20260706T080000.db");
            assert_eq!(second, "work-journal-20260706T230000.db");
            assert_eq!(journal.notes_in(first).await, ["Before midnight"]);
            assert_eq!(
                journal.notes_in(second).await,
                ["Before midnight", "After midnight"]
            );
        });
    }

    #[test]
    fn makes_one_a_day_though_the_utc_day_changes() {
        block_on(async {
            let journal = Journal::new().await;
            // 00:30, 01:30 and 23:59 on 7 July.
            for now in [
                "2026-07-06T23:30:00Z",
                "2026-07-07T00:30:00Z",
                "2026-07-07T22:59:59Z",
            ] {
                journal.back_up(now).await.unwrap();
            }
            assert_eq!(journal.names(), ["work-journal-20260706T233000.db"]);
        });
    }

    #[test]
    fn counts_each_backup_by_the_time_the_mac_had_when_it_was_made() {
        block_on(async {
            // 23:30 on 28 March, in winter time. By summer time it is the 29th.
            let journal = Journal::new().await;
            journal.put("work-journal-20260328T233000.db");
            journal.back_up("2026-03-29T12:00:00Z").await.unwrap();
            assert_eq!(journal.names().len(), 2);

            // 00:30 on 25 October, in summer time. By winter time it is the 24th.
            let journal = Journal::new().await;
            journal.put("work-journal-20261024T233000.db");
            journal.back_up("2026-10-25T23:30:00Z").await.unwrap();
            assert_eq!(journal.names().len(), 1);
            journal.back_up("2026-10-26T00:00:00Z").await.unwrap();
            assert_eq!(journal.names().len(), 2);
        });
    }

    /// SQLite asks macOS, so this holds whatever the time zone is.
    #[test]
    fn local_days_are_those_of_the_mac() {
        block_on(async {
            let journal = Journal::new().await;
            let start = at("2026-01-01T00:15:00Z");
            for hours in (0..365 * 24).step_by(7) {
                let instant = start + chrono::TimeDelta::hours(hours);
                let expected: String =
                    sqlx::query_scalar("SELECT date(?, 'unixepoch', 'localtime')")
                        .bind(instant.timestamp())
                        .fetch_one(&journal.pool)
                        .await
                        .unwrap();
                assert_eq!(local_day(instant).to_string(), expected);
            }
        });
    }

    #[test]
    fn a_failed_backup_leaves_nothing_that_counts_and_can_be_retried() {
        block_on(async {
            let journal = Journal::new().await;
            journal.add("Kept").await;
            // Nothing can be written where a folder is.
            let partial = journal.backups().join("partial.tmp");
            std::fs::create_dir_all(&partial).unwrap();
            journal.back_up("2026-07-06T08:00:00Z").await.unwrap_err();
            assert_eq!(journal.names(), ["partial.tmp"]);

            std::fs::remove_dir(&partial).unwrap();
            std::fs::write(&partial, "half a copy").unwrap();
            journal.back_up("2026-07-06T09:00:00Z").await.unwrap();
            assert_eq!(journal.names(), ["work-journal-20260706T090000.db"]);
            assert_eq!(
                journal.notes_in("work-journal-20260706T090000.db").await,
                ["Kept"]
            );
        });
    }

    #[test]
    fn overlapping_requests_make_one_backup() {
        block_on(async {
            let journal = Journal::new().await;
            let requests = (0..8).map(|second| {
                let (directory, pool) = (journal.backups(), journal.pool.clone());
                let now = at(&format!("2026-07-06T08:00:0{second}Z"));
                spawn(async move { back_up(&directory, &pool, now, lisbon).await })
            });
            for request in requests.collect::<Vec<_>>() {
                request.await.unwrap().unwrap();
            }
            assert_eq!(journal.names().len(), 1);
            assert!(taken_at(&journal.names()[0]).is_some());
        });
    }

    #[test]
    fn keeps_the_newest_thirty_and_whatever_is_not_a_backup() {
        block_on(async {
            let journal = Journal::new().await;
            let others = [
                "notes.txt",
                "work-journal-20260700T110000.db",
                "work-journal-2026 7 16T110000.db",
                "work-journal-mine.db",
            ];
            others.iter().for_each(|name| journal.put(name));
            // A folder is no backup, whatever it is called.
            let folder = "work-journal-20260715T110000.db";
            std::fs::create_dir(journal.backups().join(folder)).unwrap();

            // Two of these are on one day in UTC and on two in Lisbon.
            journal.put("work-journal-20260630T080000.db");
            journal.put("work-journal-20260630T233000.db");
            for day in 2..=30 {
                journal
                    .back_up(&format!("2026-07-{day:02}T12:00:00Z"))
                    .await
                    .unwrap();
            }
            let mut names = journal.names();
            names.retain(|name| name != folder && !others.contains(&name.as_str()));
            assert_eq!(names.len(), KEPT);
            assert_eq!(names[0], "work-journal-20260630T233000.db");
            assert_eq!(names[KEPT - 1], "work-journal-20260730T120000.db");
            assert_eq!(journal.names().len(), KEPT + others.len() + 1);
        });
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn an_old_backup_that_cannot_be_deleted_does_not_fail_the_new_one() {
        block_on(async {
            let journal = Journal::new().await;
            for day in 1..=KEPT + 1 {
                journal.put(&format!("work-journal-202605{day:02}T120000.db"));
            }
            let oldest = journal.backups().join("work-journal-20260501T120000.db");
            let flag = |flag: &str| {
                let changed = std::process::Command::new("chflags")
                    .arg(flag)
                    .arg(&oldest)
                    .status();
                assert!(changed.unwrap().success());
            };
            flag("uchg");
            let result = journal.back_up("2026-07-06T08:00:00Z").await;
            flag("nouchg");

            result.unwrap();
            // The locked one is still there, and the next oldest is gone.
            assert_eq!(journal.names().len(), KEPT + 1);
            assert_eq!(journal.names()[1], "work-journal-20260503T120000.db");
        });
    }
}
