use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Deserialize;
use serialport::{DataBits, FlowControl, Parity, SerialPort, StopBits};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

#[derive(Default)]
struct SerialInner {
    writer: Option<Box<dyn SerialPort>>,
    stop: Option<Arc<AtomicBool>>,
    reader: Option<std::thread::JoinHandle<()>>,
}

#[derive(Default)]
struct SerialState(Mutex<SerialInner>);

struct LogState(Mutex<Option<File>>);

struct ExportState(Mutex<Option<File>>);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpenConfig {
    port: String,
    baud: u32,
    data_bits: u8,
    stop_bits: f32,
    parity: String,
    flow: String,
    dtr: bool,
    rts: bool,
}

#[derive(serde::Serialize)]
struct PortItem {
    id: String,
    desc: String,
}

fn close_inner(inner: &mut SerialInner) {
    if let Some(flag) = inner.stop.take() {
        flag.store(true, Ordering::Relaxed);
    }
    if let Some(handle) = inner.reader.take() {
        let _ = handle.join();
    }
    inner.writer.take();
}

fn short_label(product: Option<String>, manufacturer: Option<String>) -> String {
    const MAX: usize = 24;
    let product = product.filter(|s| !s.is_empty());
    let manufacturer = manufacturer.filter(|s| !s.is_empty());
    if let Some(p) = &product {
        if p.chars().count() <= MAX {
            return p.clone();
        }
    }
    if let Some(m) = &manufacturer {
        if m.chars().count() <= MAX {
            return m.clone();
        }
    }
    if let Some(p) = product {
        let mut s: String = p.chars().take(MAX).collect();
        s.push('…');
        return s;
    }
    String::new()
}

#[tauri::command]
fn list_ports() -> Result<Vec<PortItem>, String> {
    let ports = serialport::available_ports().map_err(|e| e.to_string())?;
    let mut items: Vec<PortItem> = ports
        .into_iter()
        .map(|p| {
            let mut desc = match p.port_type {
                serialport::SerialPortType::UsbPort(info) => {
                    short_label(info.product, info.manufacturer)
                }
                _ => String::new(),
            };
            let suffix = format!(" ({})", p.port_name);
            if desc.ends_with(&suffix) {
                desc.truncate(desc.len() - suffix.len());
                desc = desc.trim_end().to_string();
            }
            PortItem {
                id: p.port_name,
                desc,
            }
        })
        .collect();
    items.sort_by(|a, b| a.id.cmp(&b.id));
    Ok(items)
}

#[tauri::command]
fn open_serial(app: AppHandle, state: State<SerialState>, config: OpenConfig) -> Result<(), String> {
    let mut inner = state.0.lock().map_err(|_| "串口状态锁定失败".to_string())?;

    let data_bits = match config.data_bits {
        5 => DataBits::Five,
        6 => DataBits::Six,
        7 => DataBits::Seven,
        _ => DataBits::Eight,
    };
    if (config.stop_bits - 1.5).abs() < f32::EPSILON {
        return Err("当前串口后端不支持 1.5 停止位，请选择 1 或 2。".to_string());
    }
    let stop_bits = if config.stop_bits >= 2.0 { StopBits::Two } else { StopBits::One };
    if config.parity == "mark" || config.parity == "space" {
        return Err("当前串口后端不支持 Mark / Space 校验，请选择 无 / 偶 / 奇。".to_string());
    }
    let parity = match config.parity.as_str() {
        "even" => Parity::Even,
        "odd" => Parity::Odd,
        _ => Parity::None,
    };
    let flow = match config.flow.as_str() {
        "hardware" => FlowControl::Hardware,
        "software" => FlowControl::Software,
        _ => FlowControl::None,
    };

    close_inner(&mut inner);
    let mut port = serialport::new(&config.port, config.baud)
        .data_bits(data_bits)
        .stop_bits(stop_bits)
        .parity(parity)
        .flow_control(flow)
        .timeout(Duration::from_millis(40))
        .open()
        .map_err(|e| e.to_string())?;

    let _ = port.write_data_terminal_ready(config.dtr);
    let _ = port.write_request_to_send(config.rts);

    let reader_port = port.try_clone().map_err(|e| e.to_string())?;
    let stop = Arc::new(AtomicBool::new(false));
    let thread_stop = stop.clone();

    let reader_handle = std::thread::spawn(move || {
        let mut reader = reader_port;
        let mut buf = [0u8; 8192];
        loop {
            if thread_stop.load(Ordering::Relaxed) {
                break;
            }
            match reader.read(&mut buf) {
                Ok(0) => {}
                Ok(n) => {
                    if thread_stop.load(Ordering::Relaxed) {
                        break;
                    }
                    let _ = app.emit("serial-data", buf[..n].to_vec());
                }
                Err(ref e) if e.kind() == std::io::ErrorKind::TimedOut => {}
                Err(e) => {
                    if !thread_stop.load(Ordering::Relaxed) {
                        let _ = app.emit("serial-error", e.to_string());
                    }
                    break;
                }
            }
        }
    });

    inner.writer = Some(port);
    inner.stop = Some(stop);
    inner.reader = Some(reader_handle);
    Ok(())
}

#[tauri::command]
fn close_serial(state: State<SerialState>) -> Result<(), String> {
    let mut inner = state.0.lock().map_err(|_| "串口状态锁定失败".to_string())?;
    close_inner(&mut inner);
    Ok(())
}

#[tauri::command]
fn write_data(state: State<SerialState>, bytes: Vec<u8>) -> Result<(), String> {
    let mut inner = state.0.lock().map_err(|_| "串口状态锁定失败".to_string())?;
    let port = inner.writer.as_mut().ok_or_else(|| "串口未连接".to_string())?;
    port.write_all(&bytes).map_err(|e| e.to_string())
}

#[tauri::command]
fn set_signals(state: State<SerialState>, dtr: Option<bool>, rts: Option<bool>) -> Result<(), String> {
    let mut inner = state.0.lock().map_err(|_| "串口状态锁定失败".to_string())?;
    let port = inner.writer.as_mut().ok_or_else(|| "串口未连接".to_string())?;
    if let Some(level) = dtr {
        port.write_data_terminal_ready(level).map_err(|e| e.to_string())?;
    }
    if let Some(level) = rts {
        port.write_request_to_send(level).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
async fn list_fonts() -> Vec<String> {
    tauri::async_runtime::spawn_blocking(|| {
        let mut db = fontdb::Database::new();
        db.load_system_fonts();
        let mut names = std::collections::BTreeSet::new();
        for face in db.faces() {
            for (family, _) in &face.families {
                let name = family.trim();
                if !name.is_empty() {
                    names.insert(name.to_string());
                }
            }
        }
        names.into_iter().collect::<Vec<String>>()
    })
    .await
    .unwrap_or_default()
}

#[tauri::command]
async fn pick_open_file(
    app: AppHandle,
    title: String,
    filter_name: String,
    extensions: Vec<String>,
) -> Option<String> {
    let builder = app.dialog().file().set_title(title);
    let builder = if extensions.is_empty() {
        builder
    } else {
        let refs: Vec<&str> = extensions.iter().map(|s| s.as_str()).collect();
        builder.add_filter(filter_name, &refs)
    };
    builder
        .blocking_pick_file()
        .and_then(|p| p.into_path().ok())
        .map(|p| p.to_string_lossy().into_owned())
}

#[tauri::command]
async fn pick_save_file(
    app: AppHandle,
    title: String,
    default_name: String,
    filter_name: String,
    extensions: Vec<String>,
) -> Option<String> {
    let builder = app.dialog().file().set_title(title).set_file_name(default_name);
    let builder = if extensions.is_empty() {
        builder
    } else {
        let refs: Vec<&str> = extensions.iter().map(|s| s.as_str()).collect();
        builder.add_filter(filter_name, &refs)
    };
    builder
        .blocking_save_file()
        .and_then(|p| p.into_path().ok())
        .map(|p| p.to_string_lossy().into_owned())
}

#[tauri::command]
fn read_file_bytes(path: String) -> Result<Vec<u8>, String> {
    fs::read(&path).map_err(|e| format!("无法读取文件：{e}"))
}

#[tauri::command]
fn read_text_file(path: String) -> Result<String, String> {
    let data = fs::read(&path).map_err(|e| format!("无法读取文件：{e}"))?;
    if data.starts_with(&[0xFF, 0xFE]) || data.starts_with(&[0xFE, 0xFF]) {
        let (body, little) = if data.starts_with(&[0xFF, 0xFE]) { (&data[2..], true) } else { (&data[2..], false) };
        if body.len() % 2 != 0 {
            return Err("无法读取文件：UTF-16 内容长度无效".to_string());
        }
        let units: Vec<u16> = body
            .chunks_exact(2)
            .map(|c| if little { u16::from_le_bytes([c[0], c[1]]) } else { u16::from_be_bytes([c[0], c[1]]) })
            .collect();
        return String::from_utf16(&units).map_err(|e| format!("无法读取文件：{e}"));
    }
    let data = if data.starts_with(&[0xEF, 0xBB, 0xBF]) { &data[3..] } else { &data[..] };
    String::from_utf8(data.to_vec()).map_err(|e| format!("无法读取文件：{e}"))
}

#[tauri::command]
fn write_text_file(path: String, content: String) -> Result<(), String> {
    fs::write(&path, content).map_err(|e| format!("无法写入文件：{e}"))
}

#[tauri::command]
fn log_open(state: State<LogState>, path: String) -> Result<(), String> {
    let p = PathBuf::from(&path);
    if let Some(dir) = p.parent() {
        fs::create_dir_all(dir).map_err(|e| format!("无法创建日志目录：{e}"))?;
    }
    let file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&p)
        .map_err(|e| format!("无法打开日志文件：{e}"))?;
    let mut guard = state.0.lock().map_err(|_| "日志状态锁定失败".to_string())?;
    *guard = Some(file);
    Ok(())
}

#[tauri::command]
fn log_write(state: State<LogState>, text: String) -> Result<(), String> {
    let mut guard = state.0.lock().map_err(|_| "日志状态锁定失败".to_string())?;
    let file = guard.as_mut().ok_or_else(|| "日志未开启".to_string())?;
    file.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
    file.flush().map_err(|e| e.to_string())
}

#[tauri::command]
fn log_close(state: State<LogState>) -> Result<(), String> {
    let mut guard = state.0.lock().map_err(|_| "日志状态锁定失败".to_string())?;
    if let Some(mut file) = guard.take() {
        let _ = file.flush();
    }
    Ok(())
}

#[tauri::command]
fn export_open(state: State<ExportState>, path: String) -> Result<(), String> {
    let mut guard = state.0.lock().map_err(|_| "导出状态锁定失败".to_string())?;
    let p = PathBuf::from(&path);
    if let Some(dir) = p.parent() {
        fs::create_dir_all(dir).map_err(|e| format!("无法创建导出目录：{e}"))?;
    }
    let file = OpenOptions::new()
        .create(true)
        .truncate(true)
        .write(true)
        .open(&p)
        .map_err(|e| format!("无法创建导出文件：{e}"))?;
    *guard = Some(file);
    Ok(())
}

#[tauri::command]
fn export_write(state: State<ExportState>, text: String) -> Result<(), String> {
    let mut guard = state.0.lock().map_err(|_| "导出状态锁定失败".to_string())?;
    let file = guard.as_mut().ok_or_else(|| "导出文件未打开".to_string())?;
    file.write_all(text.as_bytes()).map_err(|e| e.to_string())
}

#[tauri::command]
fn export_close(state: State<ExportState>) -> Result<(), String> {
    let mut guard = state.0.lock().map_err(|_| "导出状态锁定失败".to_string())?;
    if let Some(mut file) = guard.take() {
        let _ = file.flush();
    }
    Ok(())
}

#[tauri::command]
fn open_path(app: AppHandle, path: String) -> Result<(), String> {
    let p = PathBuf::from(&path);
    if !p.exists() {
        return Err("目录不存在".to_string());
    }
    app.opener()
        .open_path(path, None::<&str>)
        .map_err(|e| e.to_string())
}

static WINDOW_GEOMETRY_LOADED: AtomicBool = AtomicBool::new(false);

fn window_geometry_path(app: &AppHandle) -> Option<PathBuf> {
    let dir = app.path().app_config_dir().ok()?;
    fs::create_dir_all(&dir).ok()?;
    Some(dir.join("window-geometry.txt"))
}

fn parse_window_geometry(text: &str) -> Option<(f64, f64, f64, f64, f64)> {
    let parts: Vec<&str> = text.trim().split(',').collect();
    if parts.len() != 5 { return None; }
    Some((parts[0].parse().ok()?, parts[1].parse().ok()?, parts[2].parse().ok()?, parts[3].parse().ok()?, parts[4].parse().ok()?))
}

#[tauri::command]
fn save_window_geometry(app: AppHandle, x: i32, y: i32, w: u32, h: u32, scale: f64) -> Result<(), String> {
    let path = window_geometry_path(&app).ok_or_else(|| "无法定位窗口状态目录".to_string())?;
    fs::write(path, format!("{x},{y},{w},{h},{scale}")).map_err(|e| e.to_string())
}

#[tauri::command]
fn window_geometry_loaded() -> bool {
    WINDOW_GEOMETRY_LOADED.load(Ordering::Relaxed)
}

#[tauri::command]
fn show_main_window(app: AppHandle) -> Result<(), String> {
    let windows = app.webview_windows();
    if windows.is_empty() { return Err("窗口尚未创建".to_string()); }
    for (_, window) in windows { window.show().map_err(|e| e.to_string())?; }
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let geometry = window_geometry_path(app.handle())
                .and_then(|path| fs::read_to_string(path).ok())
                .and_then(|text| parse_window_geometry(&text));
            let has_geometry = geometry.is_some();
            let (x, y, w, h, scale) = geometry.unwrap_or((0.0, 0.0, 1280.0, 800.0, 1.0));
            let scale = if scale > 0.1 { scale } else { 1.0 };
            let mut builder = tauri::WebviewWindowBuilder::new(
                app, "main", tauri::WebviewUrl::App("index.html".into())
            )
            .title("OpenCom 串口调试工具")
            .inner_size((w / scale).max(960.0), (h / scale).max(560.0))
            .min_inner_size(960.0, 560.0)
            .decorations(true)
            .resizable(true)
            .visible(false)
            .on_page_load(|window, _| {
                if WINDOW_GEOMETRY_LOADED.load(Ordering::Relaxed) {
                    let _ = window.show();
                }
            });
            if has_geometry {
                builder = builder.position(x / scale, y / scale);
            } else {
                builder = builder.center();
            }
            if has_geometry {
                WINDOW_GEOMETRY_LOADED.store(true, Ordering::Relaxed);
            }
            builder.build()?;
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_secs(3));
                for (_, window) in handle.webview_windows() {
                    if !window.is_visible().unwrap_or(false) {
                        let _ = window.show();
                    }
                }
            });
            Ok(())
        })
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(SerialState::default())
        .manage(LogState(Mutex::new(None)))
        .manage(ExportState(Mutex::new(None)))
        .invoke_handler(tauri::generate_handler![
            list_ports,
            open_serial,
            close_serial,
            write_data,
            set_signals,
            list_fonts,
            pick_open_file,
            pick_save_file,
            read_file_bytes,
            read_text_file,
            write_text_file,
            log_open,
            log_write,
            log_close,
            export_open,
            export_write,
            export_close,
            open_path,
            save_window_geometry,
            window_geometry_loaded,
            show_main_window
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
