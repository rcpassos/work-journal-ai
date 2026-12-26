//! Reminders for tasks due at a time. macOS holds them and shows them on its
//! own clock, so they arrive even when the app is not running. That is why this
//! is not Tauri's notification plugin, which can only show one right now.

use serde::Deserialize;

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

pub use platform::{sync, watch};

#[cfg(not(target_os = "macos"))]
mod platform {
    pub fn sync(_reminders: &[super::Reminder]) -> Result<bool, String> {
        Ok(false)
    }

    pub fn watch(_app: tauri::AppHandle) {}
}

#[cfg(target_os = "macos")]
mod platform {
    use super::Reminder;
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
        UNAuthorizationOptions, UNCalendarNotificationTrigger, UNMutableNotificationContent,
        UNNotification, UNNotificationAction, UNNotificationActionOptionNone,
        UNNotificationCategory, UNNotificationCategoryOptionNone,
        UNNotificationPresentationOptions, UNNotificationRequest, UNNotificationResponse,
        UNNotificationSound, UNUserNotificationCenter, UNUserNotificationCenterDelegate,
    };
    use std::sync::mpsc;
    use std::time::Duration;
    use tauri::AppHandle;

    const COMPLETE: &str = "complete-task";
    const CATEGORY: &str = "task";

    /// Long enough for the user to answer the permission prompt.
    const PATIENCE: Duration = Duration::from_secs(300);

    /// None in `tauri dev`: macOS crashes a program that asks from outside an
    /// app bundle.
    fn center() -> Option<Retained<UNUserNotificationCenter>> {
        NSBundle::mainBundle().bundleIdentifier()?;
        Some(UNUserNotificationCenter::currentNotificationCenter())
    }

    /// Replaces every reminder macOS holds with these. Answers whether they are
    /// allowed; with none to hold there is nothing to ask permission for.
    pub fn sync(reminders: &[Reminder]) -> Result<bool, String> {
        let Some(center) = center() else {
            return Ok(false);
        };
        center.removeAllPendingNotificationRequests();
        if reminders.is_empty() {
            return Ok(true);
        }
        if !allowed(&center) {
            return Ok(false);
        }
        for reminder in reminders {
            let request = request(reminder)?;
            center.addNotificationRequest_withCompletionHandler(&request, None);
        }
        Ok(true)
    }

    /// macOS asks the user the first time and remembers the answer.
    fn allowed(center: &UNUserNotificationCenter) -> bool {
        let (sender, receiver) = mpsc::channel();
        let answered = RcBlock::new(move |granted: Bool, _: *mut NSError| {
            let _ = sender.send(granted.as_bool());
        });
        center.requestAuthorizationWithOptions_completionHandler(
            UNAuthorizationOptions::Alert | UNAuthorizationOptions::Sound,
            &answered,
        );
        receiver.recv_timeout(PATIENCE).unwrap_or(false)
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
        let (Some(center), Some(main_thread)) = (center(), MainThreadMarker::new()) else {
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
