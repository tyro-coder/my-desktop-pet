mod packs;
mod transcode;

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicBool, AtomicU32, Ordering},
    Mutex,
};

use tauri::{
    menu::{CheckMenuItem, IsMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu},
    tray::TrayIconBuilder,
    AppHandle, Emitter, Listener, Manager, WebviewUrl, WebviewWindowBuilder, Wry,
};
use tauri_plugin_autostart::ManagerExt as AutostartExt;
use tauri_plugin_dialog::{DialogExt, FilePath, MessageDialogKind};

/// The three fixed pet sizes (logical px, square window) offered in the menus.
const SIZES: [(u32, &str); 3] = [(120, "小"), (180, "中"), (240, "大")];

/// Default size, must be one of `SIZES`.
const DEFAULT_SIZE: u32 = 180;

/// Rust -> front-end: a menu command was triggered.
const EVENT_COMMAND: &str = "animapet://command";
/// Front-end -> Rust: the pet size changed (keeps the check marks in sync).
const EVENT_SIZE: &str = "animapet://size";
/// Settings changed (from either window); both windows refresh their own view.
const EVENT_SETTINGS: &str = "animapet://settings-changed";
/// The set of installed action packs changed; the front-end re-pulls the registry.
const EVENT_REGISTRY: &str = "animapet://registry-changed";

/// Label of the separate settings window.
const SETTINGS_WINDOW: &str = "settings";
/// Label of the "about" window.
const ABOUT_WINDOW: &str = "about";
/// Id of the tray icon (needed to swap its menu after a pack import/remove).
const TRAY_ID: &str = "animapet";

/// The stateful menu items whose check marks the event handler has to maintain.
/// Replaced wholesale whenever the menu is rebuilt.
struct MenuState {
    size_items: Vec<CheckMenuItem<Wry>>,
    passthrough_item: CheckMenuItem<Wry>,
}

/// Cross-cutting state shared with the (long-lived) menu handler.
struct PetState {
    /// Current pet size in logical px, mirrored from the front-end.
    size: AtomicU32,
    /// Whether click-through is on.
    passthrough: AtomicBool,
    /// Handles of the live menu's stateful items.
    menu: Mutex<Option<MenuState>>,
}

impl PetState {
    fn new() -> Self {
        Self {
            size: AtomicU32::new(DEFAULT_SIZE),
            passthrough: AtomicBool::new(false),
            menu: Mutex::new(None),
        }
    }
}

/// Build the tray menu (and its stateful items) from the current registry.
fn build_menu(app: &AppHandle) -> tauri::Result<(Menu<Wry>, MenuState)> {
    let state = app.state::<PetState>();
    let size = state.size.load(Ordering::SeqCst);
    let passthrough = state.passthrough.load(Ordering::SeqCst);

    let size_items = SIZES
        .iter()
        .map(|(px, label)| {
            CheckMenuItem::with_id(
                app,
                format!("size:{px}"),
                *label,
                true,
                *px == size,
                None::<&str>,
            )
        })
        .collect::<tauri::Result<Vec<_>>>()?;

    let size_refs = size_items
        .iter()
        .map(|item| item as &dyn IsMenuItem<Wry>)
        .collect::<Vec<_>>();
    let size_menu = Submenu::with_id_and_items(app, "size", "大小", true, &size_refs)?;

    // "切换动作": one item per registry entry.
    let action_items = packs::registry(app)
        .iter()
        .map(|entry| {
            let label = format!("[{}] {}", entry.pack_name, entry.name);
            MenuItem::with_id(app, format!("action:{}", entry.key), label, true, None::<&str>)
        })
        .collect::<tauri::Result<Vec<_>>>()?;

    let action_refs = action_items
        .iter()
        .map(|item| item as &dyn IsMenuItem<Wry>)
        .collect::<Vec<_>>();
    let action_menu = Submenu::with_id_and_items(app, "action", "切换动作", true, &action_refs)?;

    // "动作包": import, then one "remove" per installed pack.
    let import_item = MenuItem::with_id(app, "pack:import", "导入动作包…", true, None::<&str>)?;
    let pack_sep = PredefinedMenuItem::separator(app)?;
    let remove_items = packs::installed(app)
        .iter()
        .map(|m| {
            MenuItem::with_id(
                app,
                format!("pack:remove:{}", m.id),
                format!("移除「{}」", m.name),
                true,
                None::<&str>,
            )
        })
        .collect::<tauri::Result<Vec<_>>>()?;

    let mut pack_refs: Vec<&dyn IsMenuItem<Wry>> = vec![&import_item];
    if !remove_items.is_empty() {
        pack_refs.push(&pack_sep);
        for item in &remove_items {
            pack_refs.push(item);
        }
    }
    let pack_menu = Submenu::with_id_and_items(app, "pack", "动作包", true, &pack_refs)?;

    let passthrough_item = CheckMenuItem::with_id(
        app,
        "passthrough",
        "固定位置",
        true,
        passthrough,
        None::<&str>,
    )?;

    let settings = MenuItem::with_id(app, "settings", "设置…", true, None::<&str>)?;
    let about = MenuItem::with_id(app, "about", "关于小宠", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "退出小宠", true, None::<&str>)?;
    let sep1 = PredefinedMenuItem::separator(app)?;
    let sep2 = PredefinedMenuItem::separator(app)?;
    let sep3 = PredefinedMenuItem::separator(app)?;

    let items: Vec<&dyn IsMenuItem<Wry>> = vec![
        &size_menu,
        &action_menu,
        &pack_menu,
        &sep1,
        &passthrough_item,
        &settings,
        &sep2,
        &about,
        &sep3,
        &quit,
    ];
    let menu = Menu::with_items(app, &items)?;

    Ok((
        menu,
        MenuState {
            size_items,
            passthrough_item,
        },
    ))
}

/// Rebuild the tray menu from the current registry and swap it in.
fn rebuild_menu(app: &AppHandle) -> Result<(), String> {
    let (menu, state) = build_menu(app).map_err(|e| e.to_string())?;
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        tray.set_menu(Some(menu)).map_err(|e| e.to_string())?;
    }
    *app.state::<PetState>().menu.lock().unwrap() = Some(state);
    Ok(())
}

/// Configure the macOS pet window:
/// - never join screen-edge tiling / zoom previews or full screen;
/// - appear on every Space so switching desktops keeps the pet visible.
#[cfg(target_os = "macos")]
fn configure_pet_window(window: &tauri::WebviewWindow) {
    use objc2_app_kit::{NSWindow, NSWindowCollectionBehavior};

    let Ok(ptr) = window.ns_window() else {
        return;
    };
    if ptr.is_null() {
        return;
    }
    unsafe {
        let ns_window = &*(ptr as *const NSWindow);
        let mut behavior = ns_window.collectionBehavior();
        behavior &= !NSWindowCollectionBehavior::FullScreenAllowsTiling;
        behavior |= NSWindowCollectionBehavior::FullScreenDisallowsTiling;
        behavior |= NSWindowCollectionBehavior::FullScreenNone;
        behavior |= NSWindowCollectionBehavior::CanJoinAllSpaces;
        behavior |= NSWindowCollectionBehavior::FullScreenAuxiliary;
        ns_window.setCollectionBehavior(behavior);
    }
}

/// Move the pet window onto the display where the mouse currently is.
/// Preserves the pet's relative position inside that display's visible frame
/// so it lands in a similar corner of the newly active monitor.
#[cfg(target_os = "macos")]
fn place_pet_on_cursor_screen(window: &tauri::WebviewWindow) {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSEvent, NSScreen, NSWindow};
    use objc2_foundation::NSPoint;

    let Some(_mtm) = MainThreadMarker::new() else {
        return;
    };
    // Don't steal the window while the user is dragging it.
    if NSEvent::pressedMouseButtons() & 1 != 0 {
        return;
    }
    let Ok(ptr) = window.ns_window() else {
        return;
    };
    if ptr.is_null() {
        return;
    }

    let screens = NSScreen::screens(_mtm);
    if screens.iter().count() < 2 {
        return; // single display: nothing to follow
    }
    let mouse = NSEvent::mouseLocation();
    let Some(target) = screens.iter().find(|s| {
        let f = s.frame();
        mouse.x >= f.origin.x
            && mouse.x <= f.origin.x + f.size.width
            && mouse.y >= f.origin.y
            && mouse.y <= f.origin.y + f.size.height
    }) else {
        return;
    };

    let ns_window = unsafe { &*(ptr as *const NSWindow) };
    let wf = ns_window.frame();
    let win_w = wf.size.width;
    let win_h = wf.size.height;
    if win_w <= 0.0 || win_h <= 0.0 {
        return;
    }
    let wcx = wf.origin.x + win_w / 2.0;
    let wcy = wf.origin.y + win_h / 2.0;
    let current = screens.iter().find(|s| {
        let f = s.frame();
        wcx >= f.origin.x
            && wcx <= f.origin.x + f.size.width
            && wcy >= f.origin.y
            && wcy <= f.origin.y + f.size.height
    });

    // Already on the mouse's display.
    if let Some(cur) = &current {
        let cf = cur.frame();
        let tf = target.frame();
        if (cf.origin.x - tf.origin.x).abs() < 0.5
            && (cf.origin.y - tf.origin.y).abs() < 0.5
            && (cf.size.width - tf.size.width).abs() < 0.5
            && (cf.size.height - tf.size.height).abs() < 0.5
        {
            return;
        }
    }

    // Preserve the window's relative position within the current visible frame.
    let (rel_x, rel_y_top) = if let Some(cur) = &current {
        let cv = cur.visibleFrame();
        let avail_w = (cv.size.width - win_w).max(1.0);
        let avail_h = (cv.size.height - win_h).max(1.0);
        let rel_x = ((wf.origin.x - cv.origin.x) / avail_w).clamp(0.0, 1.0);
        let rel_y_top = (((cv.origin.y + cv.size.height) - (wf.origin.y + win_h)) / avail_h)
            .clamp(0.0, 1.0);
        (rel_x, rel_y_top)
    } else {
        (0.5, 0.5)
    };

    let tv = target.visibleFrame();
    let avail_w = (tv.size.width - win_w).max(1.0);
    let avail_h = (tv.size.height - win_h).max(1.0);
    let new_x = tv.origin.x + rel_x * avail_w;
    // Cocoa's window origin is bottom-left; rel_y_top is measured from the top.
    let new_y = tv.origin.y + tv.size.height - win_h - rel_y_top * avail_h;
    ns_window.setFrameOrigin(NSPoint::new(new_x, new_y));
}

/// Create the menu-bar icon and wire up all menu commands.
fn setup_tray(app: &AppHandle) -> tauri::Result<()> {
    let (menu, state) = build_menu(app)?;
    *app.state::<PetState>().menu.lock().unwrap() = Some(state);

    // Keep the size check marks in sync with the front-end (e.g. after a
    // restart, or when the in-window context menu changes the size).
    let handle = app.clone();
    app.listen(EVENT_SIZE, move |event| {
        let Ok(px) = serde_json::from_str::<u32>(event.payload()) else {
            return;
        };
        let state = handle.state::<PetState>();
        state.size.store(px, Ordering::SeqCst);
        let want = format!("size:{px}");
        if let Some(menu) = state.menu.lock().unwrap().as_ref() {
            for item in &menu.size_items {
                let _ = item.set_checked(item.id().as_ref() == want.as_str());
            }
        }
    });

    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .menu(&menu)
        .show_menu_on_left_click(true)
        .tooltip("小宠")
        .on_menu_event(|app, event| handle_menu(app, event.id().as_ref()));

    // On macOS the menu-bar icon is a template image: system-recolored from a
    // pure black + alpha bitmap so it always matches the bar's light/dark look.
    // Other platforms keep the full-colour app icon.
    #[cfg(target_os = "macos")]
    {
        let template = tauri::image::Image::from_bytes(include_bytes!("../icons/tray-template.png"))?;
        builder = builder.icon(template).icon_as_template(true);
    }
    #[cfg(not(target_os = "macos"))]
    {
        if let Some(icon) = app.default_window_icon().cloned() {
            builder = builder.icon(icon);
        }
    }
    builder.build(app)?;

    Ok(())
}

/// Dispatch a tray menu command by its item id.
fn handle_menu(app: &AppHandle, id: &str) {
    if let Some(px) = id.strip_prefix("size:") {
        let state = app.state::<PetState>();
        if let Ok(px) = px.parse::<u32>() {
            state.size.store(px, Ordering::SeqCst);
        }
        if let Some(menu) = state.menu.lock().unwrap().as_ref() {
            for item in &menu.size_items {
                let _ = item.set_checked(item.id().as_ref() == id);
            }
        }
        let _ = app.emit(
            EVENT_COMMAND,
            serde_json::json!({ "type": "size", "value": px }),
        );
        return;
    }

    if let Some(key) = id.strip_prefix("action:") {
        let _ = app.emit(
            EVENT_COMMAND,
            serde_json::json!({ "type": "action", "value": key }),
        );
        return;
    }

    if let Some(pack_id) = id.strip_prefix("pack:remove:") {
        match packs::remove(app, pack_id) {
            Ok(()) => {
                let _ = rebuild_menu(app);
                let _ = app.emit(EVENT_REGISTRY, ());
            }
            Err(e) => notify(app, &format!("移除失败：{e}"), MessageDialogKind::Error),
        }
        return;
    }

    match id {
        "pack:import" => prompt_import(app),
        "settings" => open_settings_window(app),
        "about" => open_about_window(app),
        "passthrough" => {
            let state = app.state::<PetState>();
            let on = !state.passthrough.fetch_xor(true, Ordering::SeqCst);
            if let Some(menu) = state.menu.lock().unwrap().as_ref() {
                let _ = menu.passthrough_item.set_checked(on);
            }
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.set_ignore_cursor_events(on);
            }
            let _ = app.emit(
                EVENT_COMMAND,
                serde_json::json!({ "type": "passthrough", "value": on }),
            );
        }
        "quit" => app.exit(0),
        _ => {}
    }
}

/// Where the reminder settings JSON lives (shared by both windows).
///
/// Lives in a `config/` subdirectory of the app data dir (mirroring how packs
/// live in `packs/`). On this macOS install, writing a file directly into the
/// app data root hit `EPERM` from the Tauri process, but creating a subdirectory
/// first (then writing inside it) works — same pattern as `packs::packs_dir`.
fn settings_path(app: &AppHandle) -> PathBuf {
    let base = app.path().app_data_dir().unwrap_or_else(|_| PathBuf::from("."));
    let dir = base.join("config");
    match fs::create_dir_all(&dir) {
        Ok(()) => eprintln!("[settings_path] created dir {}", dir.display()),
        Err(e) => eprintln!("[settings_path] create_dir_all FAILED: {e}"),
    }
    dir.join("settings.json")
}

/// Read the settings JSON (empty object when nothing has been saved yet).
#[tauri::command]
fn get_settings(app: AppHandle) -> String {
    fs::read_to_string(settings_path(&app)).unwrap_or_else(|_| "{}".into())
}

/// Persist the settings JSON and notify both windows so they can refresh.
#[tauri::command]
fn set_settings(app: AppHandle, json: String) -> Result<(), String> {
    eprintln!("[set_settings] json len = {}", json.len());
    serde_json::from_str::<serde_json::Value>(&json).map_err(|e| format!("json parse: {e}"))?;
    let path = settings_path(&app);
    eprintln!("[set_settings] path = {}", path.display());
    match fs::write(&path, &json) {
        Ok(()) => eprintln!("[set_settings] write OK"),
        Err(e) => {
            eprintln!("[set_settings] write FAILED: {e}");
            return Err(e.to_string());
        }
    }
    // Verify the file exists after writing.
    eprintln!(
        "[set_settings] file exists after write = {}",
        path.exists()
    );
    let _ = app.emit(EVENT_SETTINGS, ());
    Ok(())
}

/// The full playable registry (every imported pack).
#[tauri::command]
fn get_registry(app: AppHandle) -> Vec<packs::Entry> {
    packs::registry(&app)
}

/// Raw bytes of one clip inside an imported pack, read over IPC.
#[tauri::command]
fn read_action_asset(
    app: AppHandle,
    pack_id: String,
    file: String,
) -> Result<tauri::ipc::Response, String> {
    let bytes = packs::read_asset(&app, &pack_id, &file)?;
    Ok(tauri::ipc::Response::new(bytes))
}

/// Remove an installed pack, then refresh the menu and the front-end.
#[tauri::command]
fn remove_pack(app: AppHandle, id: String) -> Result<(), String> {
    packs::remove(&app, &id)?;
    rebuild_menu(&app)?;
    let _ = app.emit(EVENT_REGISTRY, ());
    Ok(())
}

/// Open the "import action pack" dialog (used by the empty-state box).
#[tauri::command]
fn import_action_pack(app: AppHandle) {
    prompt_import(&app);
}

/// Cancel an in-flight client-side transcode (kills ffmpeg, discards temp files).
#[tauri::command]
fn cancel_transcode() {
    transcode::cancel();
}

/// The app version, shown in the "about" window.
#[tauri::command]
fn get_app_version(app: AppHandle) -> String {
    app.package_info().version.to_string()
}

/// Whether the app is currently registered to start automatically at login.
#[tauri::command]
fn get_autostart_enabled(app: AppHandle) -> Result<bool, String> {
    app.autolaunch().is_enabled().map_err(|e| e.to_string())
}

/// Enable or disable start-at-login (Windows Run key / macOS LaunchAgent)
/// and return the resulting state.
#[tauri::command]
fn set_autostart_enabled(app: AppHandle, enabled: bool) -> Result<bool, String> {
    let manager = app.autolaunch();
    if enabled {
        manager.enable().map_err(|e| e.to_string())?;
    } else {
        manager.disable().map_err(|e| e.to_string())?;
    }
    manager.is_enabled().map_err(|e| e.to_string())
}

/// Show the settings window, creating it on first use.
fn open_settings_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(SETTINGS_WINDOW) {
        let _ = window.show();
        let _ = window.set_focus();
        return;
    }
    let _ = WebviewWindowBuilder::new(
        app,
        SETTINGS_WINDOW,
        WebviewUrl::App("settings.html".into()),
    )
    .title("小宠 设置")
    .inner_size(680.0, 520.0)
    .min_inner_size(600.0, 440.0)
    .resizable(true)
    .center()
    .build();
}

/// Show the "about" window, creating it on first use.
fn open_about_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(ABOUT_WINDOW) {
        let _ = window.show();
        let _ = window.set_focus();
        return;
    }
    let _ = WebviewWindowBuilder::new(app, ABOUT_WINDOW, WebviewUrl::App("about.html".into()))
        .title("关于小宠")
        .inner_size(340.0, 480.0)
        .resizable(false)
        .center()
        .build();
}

/// Non-blocking message box; hops to the main thread so it is safe to call
/// after background imports/transcodes.
fn notify(app: &AppHandle, text: &str, kind: MessageDialogKind) {
    let app = app.clone();
    let text = text.to_string();
    let _ = app.clone().run_on_main_thread(move || {
        app.dialog()
            .message(text)
            .title("小宠")
            .kind(kind)
            .show(|_| {});
    });
}

fn file_path_to_path(fp: &FilePath) -> Option<PathBuf> {
    match fp {
        FilePath::Path(p) => Some(p.clone()),
        FilePath::Url(u) => u.to_file_path().ok(),
    }
}

/// Import a pack from a path (off the UI thread, so video packs can transcode
/// in the background) and refresh the menu + front-end when it finishes.
fn import_pack_path(app: &AppHandle, path: &Path) {
    let handle = app.clone();
    let path = path.to_path_buf();
    std::thread::spawn(move || {
        match packs::import(&handle, &path) {
            Ok(m) => {
                let _ = rebuild_menu(&handle);
                let _ = handle.emit(EVENT_REGISTRY, ());
                notify(
                    &handle,
                    &format!("已导入动作包「{}」", m.name),
                    MessageDialogKind::Info,
                );
            }
            Err(e) => {
                let cancelled = e == "已取消转码";
                let _ = handle.emit(
                    transcode::EVENT_TRANSCODE,
                    serde_json::json!({
                        "phase": if cancelled { "cancelled" } else { "error" },
                        "message": e,
                    }),
                );
                if cancelled {
                    notify(&handle, "已取消导入动作包", MessageDialogKind::Info);
                } else {
                    notify(&handle, &format!("导入失败：{e}"), MessageDialogKind::Error);
                }
            }
        }
    });
}

/// Cold-start "open with": on Windows/Linux the file arrives as a CLI argument.
#[cfg(not(target_os = "macos"))]
fn import_open_args(app: &AppHandle) {
    for arg in std::env::args_os().skip(1) {
        let path = PathBuf::from(arg);
        let ext = path.extension().and_then(|e| e.to_str());
        if matches!(ext, Some("pet") | Some("zip")) {
            import_pack_path(app, &path);
        }
    }
}

/// Ask for a `.zip` action pack and install it. Non-blocking: the dialog runs
/// on the event loop and the install happens in the completion callback.
fn prompt_import(app: &AppHandle) {
    let handle = app.clone();
    app.dialog()
        .file()
        .add_filter("小宠 动作包", &["pet", "zip"])
        .set_title("导入动作包")
        .pick_file(move |picked| {
            let Some(fp) = picked else {
                return; // user cancelled
            };
            let Some(path) = file_path_to_path(&fp) else {
                notify(&handle, "无法读取所选文件", MessageDialogKind::Error);
                return;
            };
            import_pack_path(&handle, &path);
        });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            get_settings,
            set_settings,
            get_registry,
            read_action_asset,
            remove_pack,
            import_action_pack,
            cancel_transcode,
            get_app_version,
            get_autostart_enabled,
            set_autostart_enabled
        ])
        .setup(|app| {
            // macOS: run as an accessory app so the pet has no Dock icon / menu bar.
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);

            app.manage(PetState::new());

            let handle = app.handle().clone();
            setup_tray(&handle)?;

            // macOS: show the pet on every Space, opt out of screen-edge tiling,
            // and follow the display containing the mouse cursor.
            #[cfg(target_os = "macos")]
            if let Some(window) = app.get_webview_window("main") {
                configure_pet_window(&window);
                place_pet_on_cursor_screen(&window);
                let handle = app.handle().clone();
                std::thread::spawn(move || loop {
                    std::thread::sleep(std::time::Duration::from_millis(800));
                    let h = handle.clone();
                    let h2 = handle.clone();
                    if h
                        .run_on_main_thread(move || {
                            if let Some(win) = h2.get_webview_window("main") {
                                place_pet_on_cursor_screen(&win);
                            }
                        })
                        .is_err()
                    {
                        break;
                    }
                });
            }

            // Cold start via "open with" (Windows / Linux pass the file as argv).
            #[cfg(not(target_os = "macos"))]
            import_open_args(&handle);
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            // macOS hands "open this document" to the running app instead of
            // launching a second instance; import whatever was double-clicked.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { urls } = event {
                for url in urls {
                    if let Ok(path) = url.to_file_path() {
                        import_pack_path(app, &path);
                    }
                }
            }
            #[cfg(not(target_os = "macos"))]
            let _ = (app, event);
        });
}
