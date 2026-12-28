//! Finding and installing a newer version. The updater plugin sets no limits of
//! its own, so a server that stops answering would be waited for without end.

use std::time::Duration;
use tauri_plugin_updater::{Error, Update, UpdaterBuilder};

/// They are for the network only. Once an update is downloaded nothing cuts its
/// installation short, because half of one could leave no app at all.
#[derive(Clone, Copy)]
pub struct Limits {
    /// In total, for asking which version is the latest.
    manifest: Duration,
    /// Without receiving anything, at any point of a request.
    idle: Duration,
    /// In total, for downloading a version.
    download: Duration,
}

/// The manifest is about a kilobyte and the app about 7 MB, which half an hour
/// is enough for at 4 kB a second.
pub const LIMITS: Limits = Limits {
    manifest: Duration::from_secs(30),
    idle: Duration::from_secs(60),
    download: Duration::from_secs(30 * 60),
};

/// The version there is to update to, if any.
pub async fn find(updater: UpdaterBuilder, limits: Limits) -> Result<Option<Update>, String> {
    let found = updater
        .timeout(limits.manifest)
        // Reaches the download as well, which `timeout` does not.
        .configure_client(move |client| client.read_timeout(limits.idle))
        .build()
        .map_err(|error| error.to_string())?
        .check()
        .await
        .map_err(|error| explain(error, "the update server did not answer in time"))?;
    Ok(found.map(|mut update| {
        update.timeout = Some(limits.download);
        update
    }))
}

/// Installs the latest version and restarts, unless this is the latest. Any
/// failure before the whole update is here and its signature is right leaves the
/// installed app untouched.
pub async fn install(
    updater: UpdaterBuilder,
    limits: Limits,
    restart: impl FnOnce(),
) -> Result<(), String> {
    let Some(update) = find(updater, limits).await? else {
        return Ok(());
    };
    let bytes = update.download(|_, _| {}, || {}).await.map_err(|error| {
        explain(
            error,
            "the update took too long to download, so nothing was installed",
        )
    })?;
    update.install(bytes).map_err(|error| error.to_string())?;
    restart();
    Ok(())
}

fn explain(error: Error, too_late: &str) -> String {
    match error {
        Error::Reqwest(error) if error.is_timeout() => {
            format!("{too_late}. Check the connection and try again.")
        }
        error => error.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};
    use std::io::{BufRead, BufReader, Write};
    use std::net::TcpListener;
    use std::path::PathBuf;
    use std::thread::{sleep, spawn};
    use tauri::async_runtime::block_on;
    use tauri::test::{mock_builder, mock_context, noop_assets, MockRuntime};
    use tauri_plugin_updater::UpdaterExt;

    const SHORT: Limits = Limits {
        manifest: Duration::from_secs(1),
        idle: Duration::from_secs(1),
        // Long, so that only the one before it can end a stalled download.
        download: Duration::from_secs(60 * 60),
    };
    const PAUSE: Duration = Duration::from_millis(200);

    const NO_ANSWER: &str =
        "the update server did not answer in time. Check the connection and try again.";
    const NO_DOWNLOAD: &str = "the update took too long to download, so nothing was installed. \
        Check the connection and try again.";
    /// What the plugin says of bytes that are not the ones that were signed.
    const NOT_SIGNED: &str = "The signature verification failed";

    /// The signature of 0.23.1, so of none of the bytes sent here.
    const SIGNATURE: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVRMjF3ZXVKUng1MjJTVnBEVWNEMWpqWWZjMkFJOTllRkt1bzZMdWtudWd2cWhSVW5kUGhsSU9nL3JXZlVSaEdyUkVVNFFUY3JITkNqZEIvRFlBMnpuUDZHNHovbDJaVHdzPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk4Mzk0MTM0CWZpbGU6V29yayBKb3VybmFsLmFwcC50YXIuZ3oKeXpoejVPc3FDOXpObjhLOG56TjFHMTdJUFdXYkpjSGFlQmJ1VWJoR01oVkYwVS9zQlVPWWVqS0l3ZzluSUZFWGVMVlhaOEw0cDY2QlRxNzF5WGhNQ0E9PQo=";

    /// Version 0.1.0, installed in a temporary folder, and a server for it.
    struct Installed {
        app: tauri::App<MockRuntime>,
        folder: tempfile::TempDir,
        server: String,
    }

    impl Installed {
        /// The server gives each connection the next answer: its pieces, with a
        /// pause after each, and then silence for far longer than the limits.
        fn with(answers: impl FnOnce(&str) -> Vec<Vec<String>>) -> Self {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let server = format!("http://{}/", listener.local_addr().unwrap());
            let answers = answers(&server);
            spawn(move || {
                for pieces in answers {
                    let (mut connection, _) = listener.accept().unwrap();
                    spawn(move || {
                        let request = BufReader::new(connection.try_clone().unwrap());
                        request
                            .lines()
                            .find(|line| line.as_ref().unwrap().is_empty());
                        for piece in pieces {
                            // Fails once the app has given up.
                            if connection.write_all(piece.as_bytes()).is_err() {
                                return;
                            }
                            sleep(PAUSE);
                        }
                        sleep(Duration::from_secs(10));
                    });
                }
            });

            let config: Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
            let mut context = mock_context(noop_assets());
            let plugins = &mut context.config_mut().plugins.0;
            plugins.insert("updater".into(), config["plugins"]["updater"].clone());
            let app = mock_builder()
                .plugin(tauri_plugin_updater::Builder::new().build())
                .build(context)
                .unwrap();

            let folder = tempfile::tempdir().unwrap();
            let installed = Self {
                app,
                folder,
                server,
            };
            std::fs::create_dir_all(installed.executable().parent().unwrap()).unwrap();
            std::fs::write(installed.executable(), "0.1.0").unwrap();
            installed
        }

        fn executable(&self) -> PathBuf {
            self.folder.path().join("Test.app/Contents/MacOS/test")
        }

        fn updater(&self) -> UpdaterBuilder {
            self.app
                .updater_builder()
                .endpoints(vec![self.server.parse().unwrap()])
                .unwrap()
                .no_proxy()
                .executable_path(self.executable())
        }

        fn check(&self) -> Result<Option<String>, String> {
            let found = block_on(find(self.updater(), SHORT))?;
            Ok(found.map(|update| update.version))
        }

        /// What stopped an update, which must have left the app as it was.
        fn failed_update(&self, limits: Limits) -> String {
            let restart = || panic!("restarted");
            let error = block_on(install(self.updater(), limits, restart)).unwrap_err();
            assert_eq!(std::fs::read(self.executable()).unwrap(), b"0.1.0");
            error
        }
    }

    fn head(length: usize) -> String {
        format!("HTTP/1.1 200 OK\r\nContent-Length: {length}\r\n\r\n")
    }

    fn manifest(server: &str, version: &str) -> Vec<String> {
        let platform = json!({ "url": server, "signature": SIGNATURE });
        let platforms = json!({ "darwin-aarch64": platform, "darwin-x86_64": platform });
        let body = json!({ "version": version, "platforms": platforms }).to_string();
        vec![head(body.len()) + &body]
    }

    /// The ways to leave a request hanging: no answer, only its head, a part of
    /// it, and the rest of it once it is too late.
    fn stalls() -> [Vec<String>; 4] {
        let late = [vec![head(1)], vec![String::new(); 8], vec!["0".into()]].concat();
        [vec![], vec![head(100)], vec![head(100), "{".into()], late]
    }

    /// An answer that never pauses for long, and is complete after four seconds.
    fn trickle() -> Vec<String> {
        [vec![head(20)], vec!["0".into(); 20]].concat()
    }

    #[test]
    fn a_check_that_stalls_ends_and_the_next_one_works() {
        for stall in stalls() {
            let installed = Installed::with(|server| vec![stall, manifest(server, "0.2.0")]);
            assert_eq!(installed.check(), Err(NO_ANSWER.into()));
            assert_eq!(installed.check(), Ok(Some("0.2.0".into())));
        }
    }

    #[test]
    fn a_check_that_trickles_in_ends_too() {
        let installed = Installed::with(|_| vec![trickle()]);
        assert_eq!(installed.check(), Err(NO_ANSWER.into()));
    }

    #[test]
    fn the_latest_version_has_nothing_to_update_to() {
        let installed = Installed::with(|server| vec![manifest(server, "0.1.0"); 2]);
        assert_eq!(installed.check(), Ok(None));
        let restart = || panic!("restarted");
        block_on(install(installed.updater(), SHORT, restart)).unwrap();
    }

    #[test]
    fn an_update_whose_check_stalls_installs_nothing() {
        for stall in stalls() {
            let installed = Installed::with(|_| vec![stall]);
            assert_eq!(installed.failed_update(SHORT), NO_ANSWER);
        }
    }

    #[test]
    fn a_download_that_stalls_installs_nothing_and_the_next_one_is_whole() {
        for stall in stalls() {
            let installed = Installed::with(|server| {
                let manifest = manifest(server, "0.2.0");
                let whole = vec![head(5) + "0.2.0"];
                vec![manifest.clone(), stall, manifest, whole]
            });
            assert_eq!(installed.failed_update(SHORT), NO_DOWNLOAD);
            // As far as an update can get here: it is whole, but not signed.
            assert_eq!(installed.failed_update(SHORT), NOT_SIGNED);
        }
    }

    #[test]
    fn a_slow_download_goes_on_for_as_long_as_it_moves() {
        let installed = Installed::with(|server| vec![manifest(server, "0.2.0"), trickle()]);
        assert_eq!(installed.failed_update(SHORT), NOT_SIGNED);
    }

    #[test]
    fn a_download_that_trickles_in_ends_too() {
        let installed = Installed::with(|server| vec![manifest(server, "0.2.0"), trickle()]);
        let limits = Limits {
            download: Duration::from_secs(2),
            ..SHORT
        };
        assert_eq!(installed.failed_update(limits), NO_DOWNLOAD);
    }
}
