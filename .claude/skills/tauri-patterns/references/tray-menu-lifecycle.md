# Tray, menus and app lifecycle

## System tray

Tray apps keep running with an icon in the notification area, with or without a visible window.

```toml
# src-tauri/Cargo.toml
tauri = { version = "2", features = ["tray-icon"] }
```

```rust
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Manager,
};

fn show_main(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let show = MenuItem::with_id(app, "show", "Show Window", true, None::<&str>)?;
            let hide = MenuItem::with_id(app, "hide", "Hide Window", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show, &hide, &quit])?;

            TrayIconBuilder::new()
                .icon(app.default_window_icon().ok_or("no default window icon")?.clone())
                .tooltip("My App")
                .menu(&menu)
                .show_menu_on_left_click(false) // left click shows the window, right click the menu
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => show_main(app),
                    "hide" => {
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = window.hide();
                        }
                    }
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_main(tray.app_handle());
                    }
                })
                .build(app)?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running application");
}
```

Notes:

- A tray built in Rust needs no capability. Capabilities guard calls from the webview: add `core:tray:default` (plus `allow-set-icon`, `allow-set-tooltip`) and `core:menu:default` only when JS uses the tray or menu API.
- Keep tray item ids in constants shared by the menu and the handler.
- Use a monochrome template icon on macOS (`icon_as_template(true)`); Linux needs `libayatana-appindicator3` at runtime and some desktops show no tray at all, so do not make the tray the only way to reach the app.
- Do not add plugins the tray does not use (a shell plugin in a tray sample is noise and widens the attack surface).

## Hide to tray on close

Preventing the close is not enough: also hide the window, or the app looks frozen.

```rust
use tauri::{Manager, WindowEvent};

.setup(|app| {
    let window = app.get_webview_window("main").ok_or("main window missing")?;
    let handle = window.clone();
    window.on_window_event(move |event| {
        if let WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
            let _ = handle.hide();
        }
    });
    Ok(())
})
```

The only way to quit is then the tray "Quit" item (`app.exit(0)`), plus the app menu's Quit. To keep the process alive after the last window closes without hiding, handle `RunEvent::ExitRequested { api, code: None, .. }` with `api.prevent_exit()` through `.build(...)?.run(|app, event| ...)`. On macOS the Dock icon reopens through `RunEvent::Reopen`.

Cancelling a close from the webview (unsaved changes) uses `onCloseRequested` in JS; do not mix both behaviors on one window without deciding which wins.

## Application menu

```rust
use tauri::menu::{MenuBuilder, MenuItemBuilder, SubmenuBuilder};

.setup(|app| {
    let file_menu = SubmenuBuilder::new(app, "File")
        .item(&MenuItemBuilder::with_id("new", "New").accelerator("CmdOrCtrl+N").build(app)?)
        .item(&MenuItemBuilder::with_id("open", "Open...").accelerator("CmdOrCtrl+O").build(app)?)
        .item(&MenuItemBuilder::with_id("save", "Save").accelerator("CmdOrCtrl+S").build(app)?)
        .separator()
        .quit()
        .build()?;

    // Predefined items wire native copy/paste; without them the shortcuts fail in the webview on macOS
    let edit_menu = SubmenuBuilder::new(app, "Edit")
        .undo().redo().separator().cut().copy().paste().select_all()
        .build()?;

    let menu = MenuBuilder::new(app).item(&file_menu).item(&edit_menu).build()?;
    app.set_menu(menu)?;

    app.on_menu_event(|app, event| match event.id().as_ref() {
        "new" | "open" | "save" => {
            // Forward to the webview, which owns the document state
            let _ = app.emit("menu", event.id().as_ref());
        }
        _ => {}
    });
    Ok(())
})
```

(`use tauri::Emitter;` for `emit`.)

- Menu item ids are strings: match on them, and let predefined items (`quit`, `about`, `copy`) do their own work.
- Accelerators use `CmdOrCtrl`; avoid ones the OS or the webview owns (`Cmd+H` on macOS, `Ctrl+W` in a tabbed UI).
- On macOS the menu is per app; on Windows and Linux it is per window (`window.set_menu`).
- Menu logic that needs frontend state emits an event; the webview listens and unsubscribes.

## Single instance

Stops a second launch (a double-clicked associated file, a duplicate shortcut) from opening another process.

```toml
[target.'cfg(not(any(target_os = "android", target_os = "ios")))'.dependencies]
tauri-plugin-single-instance = "2"
```

```rust
use tauri::{Emitter, Manager};

pub fn run() {
    let mut builder = tauri::Builder::default();

    #[cfg(desktop)]
    {
        // Register first: it must run before any other plugin does work
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
                // args[0] is the executable; the rest come from another process
                if let Some(path) = args.get(1) {
                    let _ = window.emit("open-file", path);
                }
            }
        }));
    }

    builder
        .run(tauri::generate_context!())
        .expect("error while running application");
}
```

Treat `args` as untrusted input: validate the path (exists, allowed extension, inside allowed scope) before opening it. Document-based apps should always use this plugin; the first instance's own launch args come from `std::env::args()`.
