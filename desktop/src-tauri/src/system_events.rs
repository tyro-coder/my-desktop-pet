//! Platform system events:
//! - wake trigger: macOS screen unlock (`com.apple.screenIsUnlocked`) /
//!   Windows session unlock (`WM_WTSSESSION_CHANGE` -> `WTS_SESSION_UNLOCK`);
//! - shutdown interception: block OS shutdown/restart/logout, ask the front-end
//!   to show the confirmation dialog, and auto-allow after 10 seconds.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Mutex, OnceLock};
use std::time::Duration;

use serde_json::json;
use tauri::{AppHandle, Emitter};

static APP: OnceLock<AppHandle> = OnceLock::new();
static PENDING: OnceLock<Mutex<Option<mpsc::SyncSender<bool>>>> = OnceLock::new();
static SHUTDOWN_PENDING: AtomicBool = AtomicBool::new(false);
static ALLOW_NEXT_TERMINATE: AtomicBool = AtomicBool::new(false);

fn pending() -> &'static Mutex<Option<mpsc::SyncSender<bool>>> {
    PENDING.get_or_init(|| Mutex::new(None))
}

fn emit_trigger(kind: &str) {
    if let Some(app) = APP.get() {
        let _ = app.emit(
            "animapet://command",
            json!({ "type": "trigger", "value": kind }),
        );
    }
}

/// Bypass the shutdown confirmation once (used by the tray "退出" item).
pub fn allow_next_terminate() {
    ALLOW_NEXT_TERMINATE.store(true, Ordering::SeqCst);
}

/// Ask the front-end to confirm shutting down. Returns true when the request
/// was accepted and termination/login-out must be blocked meanwhile.
fn request_shutdown(app: &AppHandle) -> bool {
    if SHUTDOWN_PENDING.swap(true, Ordering::SeqCst) {
        return true;
    }
    let (tx, rx) = mpsc::sync_channel::<bool>(1);
    *pending().lock().unwrap() = Some(tx);
    let _ = app.emit("animapet://command", json!({ "type": "shutdown" }));
    let handle = app.clone();
    std::thread::spawn(move || {
        let allow = rx.recv_timeout(Duration::from_secs(10)).unwrap_or(true);
        *pending().lock().unwrap() = None;
        SHUTDOWN_PENDING.store(false, Ordering::SeqCst);
        let h = handle.clone();
        let _ = handle.run_on_main_thread(move || {
            resolve_shutdown(&h, allow);
        });
    });
    true
}

/// Called from the front-end confirm dialog (or its 10s timeout).
#[tauri::command]
pub fn respond_shutdown(allow: bool) {
    if let Some(tx) = pending().lock().unwrap().as_ref() {
        let _ = tx.try_send(allow);
    }
}

pub fn install(app: &AppHandle) {
    let _ = APP.set(app.clone());
    platform_install(app);
}

#[cfg(target_os = "macos")]
mod platform {
    use super::*;
    use std::ffi::{c_char, c_void};
    use std::ptr;

    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        fn CFNotificationCenterGetDistributedCenter() -> *const c_void;
        fn CFNotificationCenterAddObserver(
            center: *const c_void,
            observer: *const c_void,
            callback: extern "C" fn(*const c_void, *const c_void, *const c_void, *const c_void, *const c_void),
            name: *const c_void,
            object: *const c_void,
            suspension_behavior: u32,
        );
        fn CFStringCreateWithCString(
            alloc: *const c_void,
            c_str: *const c_char,
            encoding: u32,
        ) -> *const c_void;
        fn CFRelease(cf: *const c_void);
    }

    #[link(name = "objc")]
    unsafe extern "C" {
        fn object_getClass(obj: *const c_void) -> *mut c_void;
        fn class_replaceMethod(
            cls: *mut c_void,
            name: *const c_void,
            imp: *const c_void,
            types: *const c_char,
        ) -> *const c_void;
        fn sel_registerName(name: *const c_char) -> *const c_void;
    }

    extern "C" fn on_unlocked(
        _center: *const c_void,
        _observer: *const c_void,
        _name: *const c_void,
        _object: *const c_void,
        _user_info: *const c_void,
    ) {
        emit_trigger("wake");
    }

    extern "C" fn should_terminate(
        _this: *const c_void,
        _cmd: *const c_void,
        _sender: *const c_void,
    ) -> usize {
        if ALLOW_NEXT_TERMINATE.swap(false, Ordering::SeqCst) {
            return 1; // NSTerminateNow
        }
        if let Some(app) = APP.get() {
            if request_shutdown(app) {
                return 2; // NSTerminateLater
            }
        }
        1
    }

    fn install_unlock_observer() {
        unsafe {
            let cf = CFStringCreateWithCString(ptr::null(), c"com.apple.screenIsUnlocked".as_ptr(), 0x0800_0100);
            if cf.is_null() {
                return;
            }
            let center = CFNotificationCenterGetDistributedCenter();
            CFNotificationCenterAddObserver(
                center,
                ptr::null(),
                on_unlocked,
                cf,
                ptr::null(),
                4, // DeliverImmediately
            );
            CFRelease(cf);
        }
    }

    fn install_terminate_hook() {
        use objc2::MainThreadMarker;
        use objc2_app_kit::NSApplication;
        let Some(_mtm) = MainThreadMarker::new() else {
            return;
        };
        let ns_app = NSApplication::sharedApplication(_mtm);
        let Some(delegate) = ns_app.delegate() else {
            return;
        };
        let obj = objc2::rc::Retained::as_ptr(&delegate) as *const c_void;
        unsafe {
            let cls = object_getClass(obj);
            let sel = sel_registerName(c"applicationShouldTerminate:".as_ptr());
            let types = c"Q@:@".as_ptr();
            class_replaceMethod(
                cls,
                sel,
                should_terminate as *const c_void,
                types as *const c_char,
            );
        }
    }

    pub fn install(_app: &AppHandle) {
        install_unlock_observer();
        install_terminate_hook();
    }

    pub fn resolve(_app: &AppHandle, allow: bool) {
        use objc2::MainThreadMarker;
        use objc2_app_kit::NSApplication;
        if let Some(mtm) = MainThreadMarker::new() {
            let ns_app = NSApplication::sharedApplication(mtm);
            ns_app.replyToApplicationShouldTerminate(allow);
        }
    }
}

#[cfg(target_os = "windows")]
mod platform {
    use super::*;
    use std::ffi::c_void;
    use std::sync::atomic::AtomicIsize;

    type Hwnd = *mut c_void;
    const GWLP_WNDPROC: i32 = -4;
    const WM_QUERYENDSESSION: u32 = 0x0011;
    const WM_WTSSESSION_CHANGE: u32 = 0x02B1;
    const WTS_SESSION_UNLOCK: usize = 0x8;
    const NOTIFY_FOR_THIS_SESSION: u32 = 0;
    const EWX_SHUTDOWN: u32 = 0x0000_0001;
    const EWX_POWEROFF: u32 = 0x0000_0008;
    const EWX_FORCEIFHUNG: u32 = 0x0000_0010;

    static PREV_WNDPROC: AtomicIsize = AtomicIsize::new(0);
    static MAIN_HWND: AtomicIsize = AtomicIsize::new(0);
    static ALLOW_SHUTDOWN: AtomicBool = AtomicBool::new(false);
    static LAST_FLAGS: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);

    #[link(name = "user32")]
    unsafe extern "system" {
        fn SetWindowLongPtrW(hwnd: Hwnd, index: i32, new_value: isize) -> isize;
        fn CallWindowProcW(
            prev: isize,
            hwnd: Hwnd,
            msg: u32,
            wparam: usize,
            lparam: isize,
        ) -> isize;
        fn DefWindowProcW(hwnd: Hwnd, msg: u32, wparam: usize, lparam: isize) -> isize;
        fn ShutdownBlockReasonCreate(hwnd: Hwnd, reason: *const u16) -> i32;
        fn ShutdownBlockReasonDestroy(hwnd: Hwnd) -> i32;
        fn ExitWindowsEx(flags: u32, reason: u32) -> i32;
    }

    #[link(name = "wtsapi32")]
    unsafe extern "system" {
        fn WTSRegisterSessionNotification(hwnd: Hwnd, flags: u32) -> i32;
    }

    unsafe extern "system" fn wnd_proc(
        hwnd: Hwnd,
        msg: u32,
        wparam: usize,
        lparam: isize,
    ) -> isize {
        if msg == WM_QUERYENDSESSION {
            if ALLOW_SHUTDOWN.load(Ordering::SeqCst) {
                return 1; // TRUE: let the shutdown/restart/logout proceed
            }
            // lParam bit 0x80000000 means logoff; otherwise shutdown/restart.
            let flags = if (lparam as u32) & 0x8000_0000 != 0 {
                0 // EWX_LOGOFF
            } else {
                EWX_SHUTDOWN | EWX_POWEROFF | EWX_FORCEIFHUNG
            };
            LAST_FLAGS.store(flags, Ordering::SeqCst);
            unsafe {
                let reason: Vec<u16> = "小宠正在等待关机确认"
                    .encode_utf16()
                    .chain(std::iter::once(0))
                    .collect();
                ShutdownBlockReasonCreate(hwnd, reason.as_ptr());
            }
            if let Some(app) = APP.get() {
                request_shutdown(app);
            }
            return 0; // FALSE: block shutdown until confirmed / timed out
        }
        if msg == WM_WTSSESSION_CHANGE && wparam == WTS_SESSION_UNLOCK {
            emit_trigger("wake");
        }
        let prev = PREV_WNDPROC.load(Ordering::SeqCst);
        if prev != 0 {
            return unsafe { CallWindowProcW(prev, hwnd, msg, wparam, lparam) };
        }
        unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
    }

    pub fn install(app: &AppHandle) {
        use tauri::Manager;
        let Some(window) = app.get_webview_window("main") else {
            return;
        };
        let Ok(h) = window.hwnd() else {
            return;
        };
        let hwnd = h.0 as Hwnd;
        MAIN_HWND.store(hwnd as isize, Ordering::SeqCst);
        unsafe {
            let prev = SetWindowLongPtrW(hwnd, GWLP_WNDPROC, wnd_proc as usize as isize);
            PREV_WNDPROC.store(prev, Ordering::SeqCst);
            WTSRegisterSessionNotification(hwnd, NOTIFY_FOR_THIS_SESSION);
        }
    }

    pub fn resolve(_app: &AppHandle, allow: bool) {
        let hwnd = MAIN_HWND.load(Ordering::SeqCst) as Hwnd;
        unsafe {
            if allow {
                ALLOW_SHUTDOWN.store(true, Ordering::SeqCst);
                let flags = LAST_FLAGS.load(Ordering::SeqCst);
                ExitWindowsEx(flags, 0);
            } else {
                ShutdownBlockReasonDestroy(hwnd);
            }
        }
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
mod platform {
    use super::*;
    pub fn install(_app: &AppHandle) {}
    pub fn resolve(_app: &AppHandle, _allow: bool) {}
}

use platform::{install as platform_install, resolve as resolve_shutdown};
