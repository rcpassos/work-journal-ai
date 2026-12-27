//! Reminders for tasks due at a time. macOS holds them and shows them on its
//! own clock, so they arrive even when the app is not running. That is why this
//! is not Tauri's notification plugin, which can only show one right now.

use serde::Deserialize;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::Mutex;
use std::thread::sleep;
use std::time::{Duration, Instant};

/// Must match `Reminder` in `src/journal/journal.ts`.
#[derive(Deserialize)]
pub struct Reminder {
    /// The task's id. Another reminder with the same one replaces this one.
    pub id: String,
    pub text: String,
    /// `YYYY-MM-DD` and `HH:mm`, in whatever time zone the Mac is in by then.
    pub date: String,
    pub time: String,
}

pub use platform::watch;

/// What is asked of the notification center. It answers on a thread of its own,
/// and might never do so.
trait Center {
    /// macOS asks the user the first time and remembers the answer.
    fn authorize(&self, answer: Sender<Result<bool, String>>);
    /// Removes every pending reminder, some time after this returns.
    fn clear(&self);
    /// Counts the pending reminders.
    fn pending(&self, answer: Sender<Result<usize, String>>);
    fn add(&self, reminder: &Reminder, answer: Sender<Result<(), String>>);
}

/// Makes macOS hold the reminders last asked for, however requests overlap.
pub struct Reminders {
    /// The highest order asked for so far.
    latest: AtomicU64,
    /// Held while changing what is pending, never while the user is asked.
    turn: Mutex<()>,
    /// Long enough for the user to answer the permission prompt.
    patience: Duration,
    /// Long enough for macOS to do anything else.
    wait: Duration,
}

impl Default for Reminders {
    fn default() -> Self {
        Self {
            latest: AtomicU64::new(0),
            turn: Mutex::new(()),
            patience: Duration::from_secs(300),
            wait: Duration::from_secs(10),
        }
    }
}

impl Reminders {
    /// Replaces every reminder macOS holds with these, unless a higher `order`
    /// was asked for. Answers whether they are allowed; with none to hold there
    /// is nothing to ask permission for.
    pub fn sync(&self, order: u64, reminders: &[Reminder]) -> Result<bool, String> {
        match platform::center() {
            Some(center) => self.replace(&*center, order, reminders),
            None => Ok(false),
        }
    }

    fn replace(
        &self,
        center: &dyn Center,
        order: u64,
        reminders: &[Reminder],
    ) -> Result<bool, String> {
        self.latest.fetch_max(order, Ordering::SeqCst);
        let allowed = if reminders.is_empty() {
            Ok(true)
        } else {
            let (answer, answers) = channel();
            center.authorize(answer);
            hear(&answers, Instant::now() + self.patience)
        };
        let _turn = self.turn.lock().unwrap();
        // One that takes over from here on waits, and then clears all of this.
        if self.latest.load(Ordering::SeqCst) > order {
            return Err("newer reminders took over".to_string());
        }
        self.clear(center)?;
        if !allowed? {
            return Ok(false);
        }
        self.add(center, reminders)?;
        Ok(true)
    }

    /// Returns once nothing is pending. A removal still under way could take
    /// what is added next with it.
    fn clear(&self, center: &dyn Center) -> Result<(), String> {
        let deadline = Instant::now() + self.wait;
        let mut asked = false;
        loop {
            let (answer, answers) = channel();
            center.pending(answer);
            if hear(&answers, deadline)? == 0 {
                return Ok(());
            }
            if !asked {
                center.clear();
                asked = true;
            } else if Instant::now() > deadline {
                return Err("macOS did not remove the old ones".to_string());
            }
            sleep(Duration::from_millis(10));
        }
    }

    /// Adds as many as macOS takes, and fails when that is not all of them.
    fn add(&self, center: &dyn Center, reminders: &[Reminder]) -> Result<(), String> {
        let deadline = Instant::now() + self.wait;
        let (answer, answers) = channel();
        for reminder in reminders {
            center.add(reminder, answer.clone());
        }
        // Without this one, answers end when macOS drops the last of the others.
        drop(answer);
        let mut all = Ok(());
        // Every one is waited for, so that nothing lands after a newer request
        // has cleared what is pending.
        for _ in reminders {
            all = all.and(hear(&answers, deadline));
        }
        all
    }
}

/// Waits for one answer. None by the deadline is a failure.
fn hear<T>(answers: &Receiver<Result<T, String>>, deadline: Instant) -> Result<T, String> {
    answers
        .recv_timeout(deadline.saturating_duration_since(Instant::now()))
        .unwrap_or_else(|_| Err("macOS did not answer".to_string()))
}

#[cfg(not(target_os = "macos"))]
mod platform {
    pub fn center() -> Option<Box<dyn super::Center>> {
        None
    }

    pub fn watch(_app: tauri::AppHandle) {}
}

#[cfg(target_os = "macos")]
mod platform {
    use super::{Center, Reminder};
    use crate::{send, show, Message};
    use block2::RcBlock;
    use objc2::rc::Retained;
    use objc2::runtime::{Bool, ProtocolObject};
    use objc2::{define_class, msg_send, DefinedClass, MainThreadMarker, MainThreadOnly};
    use objc2_foundation::{
        NSArray, NSBundle, NSDateComponents, NSDictionary, NSError, NSObject, NSObjectProtocol,
        NSSet, NSString,
    };
    use objc2_user_notifications::{
        UNAuthorizationOptions, UNCalendarNotificationTrigger, UNErrorCode, UNErrorDomain,
        UNMutableNotificationContent, UNNotification, UNNotificationAction,
        UNNotificationActionOptionNone, UNNotificationCategory, UNNotificationCategoryOptionNone,
        UNNotificationPresentationOptions, UNNotificationRequest, UNNotificationResponse,
        UNNotificationSound, UNUserNotificationCenter, UNUserNotificationCenterDelegate,
    };
    use std::ptr::NonNull;
    use std::sync::mpsc::Sender;
    use tauri::AppHandle;

    const COMPLETE: &str = "complete-task";
    const CATEGORY: &str = "task";

    /// None in `tauri dev`: macOS crashes a program that asks from outside an
    /// app bundle.
    fn current() -> Option<Retained<UNUserNotificationCenter>> {
        NSBundle::mainBundle().bundleIdentifier()?;
        Some(UNUserNotificationCenter::currentNotificationCenter())
    }

    pub fn center() -> Option<Box<dyn Center>> {
        Some(Box::new(current()?))
    }

    impl Center for Retained<UNUserNotificationCenter> {
        fn authorize(&self, answer: Sender<Result<bool, String>>) {
            let answered = RcBlock::new(move |granted: Bool, error: *mut NSError| {
                let _ = answer.send(match unsafe { error.as_ref() } {
                    // "Off in System Settings" comes as an error too.
                    Some(error) if !granted.as_bool() && !is_off(error) => Err(said(error)),
                    _ => Ok(granted.as_bool()),
                });
            });
            self.requestAuthorizationWithOptions_completionHandler(
                UNAuthorizationOptions::Alert | UNAuthorizationOptions::Sound,
                &answered,
            );
        }

        fn clear(&self) {
            self.removeAllPendingNotificationRequests();
        }

        fn pending(&self, answer: Sender<Result<usize, String>>) {
            let counted = RcBlock::new(move |requests: NonNull<NSArray<UNNotificationRequest>>| {
                let _ = answer.send(Ok(unsafe { requests.as_ref() }.count()));
            });
            self.getPendingNotificationRequestsWithCompletionHandler(&counted);
        }

        fn add(&self, reminder: &Reminder, answer: Sender<Result<(), String>>) {
            let request = match request(reminder) {
                Ok(request) => request,
                Err(error) => {
                    let _ = answer.send(Err(error));
                    return;
                }
            };
            let added = RcBlock::new(move |error: *mut NSError| {
                let _ = answer.send(match unsafe { error.as_ref() } {
                    Some(error) => Err(said(error)),
                    None => Ok(()),
                });
            });
            self.addNotificationRequest_withCompletionHandler(&request, Some(&added));
        }
    }

    fn is_off(error: &NSError) -> bool {
        error.code() == UNErrorCode::NotificationsNotAllowed.0
            && unsafe { UNErrorDomain }.is_some_and(|domain| *error.domain() == *domain)
    }

    fn said(error: &NSError) -> String {
        error.localizedDescription().to_string()
    }

    fn request(reminder: &Reminder) -> Result<Retained<UNNotificationRequest>, String> {
        let content = UNMutableNotificationContent::new();
        content.setBody(&NSString::from_str(&reminder.text));
        content.setSound(Some(&UNNotificationSound::defaultSound()));
        content.setCategoryIdentifier(&NSString::from_str(CATEGORY));
        // Which moment this is about, for when "Complete" is chosen.
        let info = NSDictionary::from_retained_objects(
            &[&*NSString::from_str("date"), &*NSString::from_str("time")],
            &[
                NSString::from_str(&reminder.date),
                NSString::from_str(&reminder.time),
            ],
        );
        unsafe { content.setUserInfo(info.cast_unchecked()) };

        let numbers = reminder
            .date
            .split('-')
            .chain(reminder.time.split(':'))
            .map(str::parse)
            .collect::<Result<Vec<isize>, _>>()
            .map_err(|error| error.to_string())?;
        let [year, month, day, hour, minute] = numbers[..] else {
            return Err(format!("not a moment: {} {}", reminder.date, reminder.time));
        };
        let when = NSDateComponents::new();
        when.setYear(year);
        when.setMonth(month);
        when.setDay(day);
        when.setHour(hour);
        when.setMinute(minute);

        Ok(UNNotificationRequest::requestWithIdentifier_content_trigger(
            &NSString::from_str(&reminder.id),
            &content,
            Some(&UNCalendarNotificationTrigger::triggerWithDateMatchingComponents_repeats(
                &when, false,
            )),
        ))
    }

    define_class!(
        #[unsafe(super(NSObject))]
        #[thread_kind = MainThreadOnly]
        #[name = "WorkJournalReminderDelegate"]
        #[ivars = AppHandle]
        struct Delegate;

        unsafe impl NSObjectProtocol for Delegate {}

        unsafe impl UNUserNotificationCenterDelegate for Delegate {
            /// Shown even while the app is in front, where macOS would not.
            #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
            fn will_present(
                &self,
                _center: &UNUserNotificationCenter,
                _notification: &UNNotification,
                completion: &block2::DynBlock<dyn Fn(UNNotificationPresentationOptions)>,
            ) {
                completion.call((UNNotificationPresentationOptions::Banner
                    | UNNotificationPresentationOptions::List
                    | UNNotificationPresentationOptions::Sound,));
            }

            /// "Complete" ticks the task off in the background. A click opens
            /// the app.
            #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
            fn did_receive(
                &self,
                _center: &UNUserNotificationCenter,
                response: &UNNotificationResponse,
                completion: &block2::DynBlock<dyn Fn()>,
            ) {
                let request = response.notification().request();
                let info = request.content().userInfo();
                let said = |key: &str| {
                    let value = info.objectForKey(&NSString::from_str(key))?;
                    Some(value.downcast::<NSString>().ok()?.to_string())
                };
                let complete = response.actionIdentifier().to_string() == COMPLETE;
                match (complete, said("date"), said("time")) {
                    (true, Some(date), Some(time)) => send(
                        self.ivars(),
                        Message::Complete { id: request.identifier().to_string(), date, time },
                    ),
                    _ => show(self.ivars()),
                }
                completion.call(());
            }
        }
    );

    /// Adds the "Complete" button and listens for answers to reminders.
    pub fn watch(app: AppHandle) {
        let (Some(center), Some(main_thread)) = (current(), MainThreadMarker::new()) else {
            log::warn!("no reminders: not running as a bundled app");
            return;
        };

        let complete = UNNotificationAction::actionWithIdentifier_title_options(
            &NSString::from_str(COMPLETE),
            &NSString::from_str("Complete"),
            UNNotificationActionOptionNone,
        );
        let category =
            UNNotificationCategory::categoryWithIdentifier_actions_intentIdentifiers_options(
                &NSString::from_str(CATEGORY),
                &NSArray::from_retained_slice(&[complete]),
                &NSArray::new(),
                UNNotificationCategoryOptionNone,
            );
        center.setNotificationCategories(&NSSet::setWithObject(&*category));

        let delegate = Delegate::alloc(main_thread).set_ivars(app);
        let delegate: Retained<Delegate> = unsafe { msg_send![super(delegate), init] };
        center.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
        // The center does not keep its delegate alive, and it is needed for as
        // long as the app runs.
        std::mem::forget(delegate);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;
    use std::thread::scope;

    type Answers<T> = Mutex<Vec<Sender<Result<T, String>>>>;

    /// A notification center that does as it is told, and can hold its answers
    /// back until the test gives them.
    struct Simulated {
        /// None leaves the prompt open.
        permission: Mutex<Option<Result<bool, String>>>,
        prompts: Answers<bool>,
        /// The time of each reminder it holds, by its id.
        pending: Mutex<BTreeMap<String, String>>,
        /// The time it refuses.
        refused: Mutex<&'static str>,
        /// The time it takes without saying so.
        silent: Mutex<&'static str>,
        unsaid: Answers<()>,
        /// How often it is asked what is pending before a removal happens.
        slowness: usize,
        removing: Mutex<Option<usize>>,
    }

    fn center() -> Simulated {
        Simulated {
            permission: Mutex::new(Some(Ok(true))),
            prompts: Mutex::default(),
            pending: Mutex::default(),
            refused: Mutex::default(),
            silent: Mutex::default(),
            unsaid: Mutex::default(),
            slowness: 0,
            removing: Mutex::default(),
        }
    }

    impl Center for Simulated {
        fn authorize(&self, answer: Sender<Result<bool, String>>) {
            match &*self.permission.lock().unwrap() {
                Some(permission) => answer.send(permission.clone()).unwrap(),
                None => self.prompts.lock().unwrap().push(answer),
            }
        }

        fn clear(&self) {
            if self.slowness == 0 {
                self.pending.lock().unwrap().clear();
            } else {
                *self.removing.lock().unwrap() = Some(self.slowness);
            }
        }

        fn pending(&self, answer: Sender<Result<usize, String>>) {
            let left = self.removing.lock().unwrap().map(|left| left - 1);
            *self.removing.lock().unwrap() = left;
            if left == Some(0) {
                self.finish_removing();
            }
            answer.send(Ok(self.pending.lock().unwrap().len())).unwrap();
        }

        fn add(&self, reminder: &Reminder, answer: Sender<Result<(), String>>) {
            if reminder.time == *self.refused.lock().unwrap() {
                let _ = answer.send(Err("too many".to_string()));
                return;
            }
            let (id, time) = (reminder.id.clone(), reminder.time.clone());
            self.pending.lock().unwrap().insert(id, time);
            if reminder.time == *self.silent.lock().unwrap() {
                self.unsaid.lock().unwrap().push(answer);
            } else {
                let _ = answer.send(Ok(()));
            }
        }
    }

    impl Simulated {
        fn finish_removing(&self) {
            if self.removing.lock().unwrap().take().is_some() {
                self.pending.lock().unwrap().clear();
            }
        }

        /// What it holds once everything asked of it is done.
        fn holds(&self) -> Vec<(String, String)> {
            self.finish_removing();
            self.pending.lock().unwrap().clone().into_iter().collect()
        }

        fn wait_for_prompts(&self, count: usize) {
            wait_for(|| self.prompts.lock().unwrap().len() == count);
        }

        fn allow(&self, prompt: usize) {
            self.prompts.lock().unwrap()[prompt].send(Ok(true)).unwrap();
        }
    }

    fn wait_for(happened: impl Fn() -> bool) {
        let deadline = Instant::now() + Duration::from_secs(5);
        while !happened() {
            assert!(Instant::now() < deadline, "it never happened");
            sleep(Duration::from_millis(1));
        }
    }

    fn at(id: &str, time: &str) -> Reminder {
        Reminder {
            id: id.to_string(),
            text: "Call Ana".to_string(),
            date: "2027-01-04".to_string(),
            time: time.to_string(),
        }
    }

    fn held(id: &str, time: &str) -> (String, String) {
        (id.to_string(), time.to_string())
    }

    fn impatient() -> Reminders {
        let moment = Duration::from_millis(50);
        Reminders { patience: moment, wait: moment, ..Reminders::default() }
    }

    #[test]
    fn a_task_completed_while_permission_is_awaited_leaves_no_reminder() {
        let (reminders, center) = (Reminders::default(), center());
        *center.permission.lock().unwrap() = None;
        scope(|threads| {
            let older = threads.spawn(|| reminders.replace(&center, 1, &[at("a", "15:00")]));
            center.wait_for_prompts(1);
            assert_eq!(reminders.replace(&center, 2, &[]), Ok(true));
            center.allow(0);
            let _ = older.join().unwrap();
        });
        assert_eq!(center.holds(), []);
    }

    #[test]
    fn only_the_latest_time_remains_whichever_request_resumes_last() {
        for older_first in [true, false] {
            let (reminders, center) = (Reminders::default(), center());
            *center.permission.lock().unwrap() = None;
            scope(|threads| {
                let older = [at("a", "15:00"), at("b", "15:00")];
                let older = threads.spawn(|| reminders.replace(&center, 1, &{ older }));
                center.wait_for_prompts(1);
                let newer = threads.spawn(|| reminders.replace(&center, 2, &[at("a", "16:00")]));
                center.wait_for_prompts(2);
                if older_first {
                    center.allow(0);
                    let _ = older.join().unwrap();
                    center.allow(1);
                    assert_eq!(newer.join().unwrap(), Ok(true));
                } else {
                    center.allow(1);
                    assert_eq!(newer.join().unwrap(), Ok(true));
                    center.allow(0);
                    let _ = older.join().unwrap();
                }
            });
            assert_eq!(center.holds(), [held("a", "16:00")]);
        }
    }

    #[test]
    fn a_request_that_arrives_after_a_newer_one_changes_nothing() {
        let (reminders, center) = (Reminders::default(), center());
        assert_eq!(reminders.replace(&center, 2, &[at("a", "16:00")]), Ok(true));
        let _ = reminders.replace(&center, 1, &[at("a", "15:00")]);
        let _ = reminders.replace(&center, 1, &[]);
        assert_eq!(center.holds(), [held("a", "16:00")]);
    }

    #[test]
    fn a_newer_request_takes_over_from_one_being_added() {
        let (reminders, center) = (Reminders::default(), center());
        *center.silent.lock().unwrap() = "15:00";
        scope(|threads| {
            threads.spawn(|| reminders.replace(&center, 1, &[at("a", "15:00"), at("b", "17:00")]));
            wait_for(|| center.unsaid.lock().unwrap().len() == 1);
            let newer = threads.spawn(|| reminders.replace(&center, 2, &[at("a", "16:00")]));
            wait_for(|| reminders.latest.load(Ordering::SeqCst) == 2);
            center.unsaid.lock().unwrap().remove(0).send(Ok(())).unwrap();
            assert_eq!(newer.join().unwrap(), Ok(true));
        });
        assert_eq!(center.holds(), [held("a", "16:00")]);
    }

    #[test]
    fn nothing_to_remind_about_clears_what_was_there_without_asking() {
        let (reminders, center) = (Reminders::default(), center());
        reminders.replace(&center, 1, &[at("a", "15:00")]).unwrap();
        *center.permission.lock().unwrap() = None;
        assert_eq!(reminders.replace(&center, 2, &[]), Ok(true));
        assert_eq!(center.holds(), []);
        assert!(center.prompts.lock().unwrap().is_empty());
    }

    #[test]
    fn being_turned_off_is_an_answer_and_not_a_failure() {
        let (reminders, center) = (Reminders::default(), center());
        reminders.replace(&center, 1, &[at("a", "15:00")]).unwrap();
        *center.permission.lock().unwrap() = Some(Ok(false));
        assert_eq!(reminders.replace(&center, 2, &[at("a", "16:00")]), Ok(false));
        assert_eq!(center.holds(), []);
    }

    #[test]
    fn a_refused_reminder_is_a_failure_that_keeps_the_others() {
        let (reminders, center) = (Reminders::default(), center());
        *center.refused.lock().unwrap() = "15:00";
        let wanted = [at("a", "15:00"), at("b", "16:00")];
        assert_eq!(reminders.replace(&center, 1, &wanted), Err("too many".to_string()));
        assert_eq!(center.holds(), [held("b", "16:00")]);

        *center.refused.lock().unwrap() = "";
        assert_eq!(reminders.replace(&center, 2, &wanted), Ok(true));
        assert_eq!(center.holds(), [held("a", "15:00"), held("b", "16:00")]);
    }

    #[test]
    fn a_reminder_macos_never_answers_for_is_a_failure() {
        let (reminders, center) = (impatient(), center());
        *center.silent.lock().unwrap() = "15:00";
        reminders.replace(&center, 1, &[at("a", "15:00")]).unwrap_err();
    }

    #[test]
    fn permission_that_fails_or_never_comes_is_a_failure() {
        for permission in [None, Some(Err("no answer".to_string()))] {
            let (reminders, center) = (impatient(), center());
            reminders.replace(&center, 1, &[at("a", "15:00")]).unwrap();
            *center.permission.lock().unwrap() = permission;
            reminders.replace(&center, 2, &[at("a", "16:00")]).unwrap_err();
            assert_eq!(center.holds(), []);
        }
    }

    #[test]
    fn a_slow_removal_does_not_take_the_new_reminders_with_it() {
        let (reminders, center) = (Reminders::default(), Simulated { slowness: 2, ..center() });
        for (order, time) in [(1, "15:00"), (2, "16:00")] {
            assert_eq!(reminders.replace(&center, order, &[at("a", time)]), Ok(true));
            assert_eq!(center.holds(), [held("a", time)]);
        }
    }

    #[test]
    fn a_removal_that_never_happens_is_a_failure() {
        let (reminders, center) = (impatient(), Simulated { slowness: usize::MAX, ..center() });
        reminders.replace(&center, 1, &[at("a", "15:00")]).unwrap();
        reminders.replace(&center, 2, &[]).unwrap_err();
    }
}
