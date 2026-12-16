use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LockResult, Mutex};
use std::time::Duration;

use serde::Deserialize;
use serialport::{DataBits, FlowControl, Parity, SerialPort, StopBits};
use tauri::webview::PageLoadEvent;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, State};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

#[derive(Default)]
struct SerialInner {
    writer: Option<Box<dyn SerialPort>>,
    stop: Option<Arc<AtomicBool>>,
    reader: Option<std::thread::JoinHandle<()>>,
}

/* 命令在阻塞线程池上执行，多个线程共用同一份状态，所以用 Arc 包一层 */
#[derive(Clone, Default)]
struct SerialState(Arc<Mutex<SerialInner>>);

#[derive(Clone, Default)]
struct LogState(Arc<Mutex<Option<File>>>);

#[derive(Clone, Default)]
struct ExportState(Arc<Mutex<Option<File>>>);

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

fn locked<T>(guard: LockResult<T>, what: &str) -> Result<T, String> {
    guard.map_err(|_| format!("{what}锁定失败"))
}

/* 串口读写、磁盘 IO 都可能阻塞：放到阻塞线程池执行，不占用主线程和异步工作线程 */
async fn run_blocking<T, F>(task: F) -> Result<T, String>
where
    F: FnOnce() -> Result<T, String> + Send + 'static,
    T: Send + 'static,
{
    match tauri::async_runtime::spawn_blocking(task).await {
        Ok(result) => result,
        Err(e) => Err(e.to_string()),
    }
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

/* 串口名按数字大小排：COM2 排在 COM10 前面 */
fn port_sort_key(name: &str) -> (String, u64, String) {
    let head_len = name.find(|c: char| c.is_ascii_digit()).unwrap_or(name.len());
    let (head, rest) = name.split_at(head_len);
    let num_len = rest.find(|c: char| !c.is_ascii_digit()).unwrap_or(rest.len());
    let (num, tail) = rest.split_at(num_len);
    (head.to_lowercase(), num.parse().unwrap_or(u64::MAX), tail.to_lowercase())
}

#[tauri::command]
async fn list_ports() -> Result<Vec<PortItem>, String> {
    run_blocking(|| {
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
        items.sort_by_key(|item| port_sort_key(&item.id));
        Ok(items)
    })
    .await
}

fn open_serial_inner(app: AppHandle, serial: Arc<Mutex<SerialInner>>, config: OpenConfig) -> Result<(), String> {
    let mut inner = locked(serial.lock(), "串口状态")?;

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
async fn open_serial(app: AppHandle, state: State<'_, SerialState>, config: OpenConfig) -> Result<(), String> {
    let serial = state.0.clone();
    run_blocking(move || open_serial_inner(app, serial, config)).await
}

#[tauri::command]
async fn close_serial(state: State<'_, SerialState>) -> Result<(), String> {
    let serial = state.0.clone();
    run_blocking(move || {
        let mut inner = locked(serial.lock(), "串口状态")?;
        close_inner(&mut inner);
        Ok(())
    })
    .await
}

#[tauri::command]
async fn write_data(state: State<'_, SerialState>, bytes: Vec<u8>) -> Result<(), String> {
    let serial = state.0.clone();
    run_blocking(move || {
        let mut inner = locked(serial.lock(), "串口状态")?;
        let port = inner.writer.as_mut().ok_or_else(|| "串口未连接".to_string())?;
        port.write_all(&bytes).map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn set_signals(state: State<'_, SerialState>, dtr: Option<bool>, rts: Option<bool>) -> Result<(), String> {
    let serial = state.0.clone();
    run_blocking(move || {
        let mut inner = locked(serial.lock(), "串口状态")?;
        let port = inner.writer.as_mut().ok_or_else(|| "串口未连接".to_string())?;
        if let Some(level) = dtr {
            port.write_data_terminal_ready(level).map_err(|e| e.to_string())?;
        }
        if let Some(level) = rts {
            port.write_request_to_send(level).map_err(|e| e.to_string())?;
        }
        Ok(())
    })
    .await
}

/* 驱动发送缓冲里还没发出去的字节数，前端据此让发送节奏跟随口速 */
#[tauri::command]
async fn tx_pending(state: State<'_, SerialState>) -> Result<u32, String> {
    let serial = state.0.clone();
    run_blocking(move || {
        let inner = locked(serial.lock(), "串口状态")?;
        let port = inner.writer.as_ref().ok_or_else(|| "串口未连接".to_string())?;
        port.bytes_to_write().map_err(|e| e.to_string())
    })
    .await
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
async fn read_file_bytes(path: String) -> Result<Vec<u8>, String> {
    run_blocking(move || fs::read(&path).map_err(|e| format!("无法读取文件：{e}"))).await
}

fn decode_text_file(data: Vec<u8>) -> Result<String, String> {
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
async fn read_text_file(path: String) -> Result<String, String> {
    run_blocking(move || {
        let data = fs::read(&path).map_err(|e| format!("无法读取文件：{e}"))?;
        decode_text_file(data)
    })
    .await
}

#[tauri::command]
async fn write_text_file(path: String, content: String) -> Result<(), String> {
    run_blocking(move || fs::write(&path, content).map_err(|e| format!("无法写入文件：{e}"))).await
}

#[tauri::command]
async fn log_open(state: State<'_, LogState>, path: String) -> Result<(), String> {
    let log = state.0.clone();
    run_blocking(move || {
        let p = PathBuf::from(&path);
        if let Some(dir) = p.parent() {
            fs::create_dir_all(dir).map_err(|e| format!("无法创建日志目录：{e}"))?;
        }
        let file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&p)
            .map_err(|e| format!("无法打开日志文件：{e}"))?;
        *locked(log.lock(), "日志状态")? = Some(file);
        Ok(())
    })
    .await
}

#[tauri::command]
async fn log_write(state: State<'_, LogState>, text: String) -> Result<(), String> {
    let log = state.0.clone();
    run_blocking(move || {
        let mut guard = locked(log.lock(), "日志状态")?;
        let file = guard.as_mut().ok_or_else(|| "日志未开启".to_string())?;
        file.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
        file.flush().map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn log_close(state: State<'_, LogState>) -> Result<(), String> {
    let log = state.0.clone();
    run_blocking(move || {
        let mut guard = locked(log.lock(), "日志状态")?;
        if let Some(mut file) = guard.take() {
            let _ = file.flush();
        }
        Ok(())
    })
    .await
}

#[tauri::command]
async fn export_open(state: State<'_, ExportState>, path: String) -> Result<(), String> {
    let export = state.0.clone();
    run_blocking(move || {
        let mut guard = locked(export.lock(), "导出状态")?;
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
    })
    .await
}

#[tauri::command]
async fn export_write(state: State<'_, ExportState>, text: String) -> Result<(), String> {
    let export = state.0.clone();
    run_blocking(move || {
        let mut guard = locked(export.lock(), "导出状态")?;
        let file = guard.as_mut().ok_or_else(|| "导出文件未打开".to_string())?;
        file.write_all(text.as_bytes()).map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn export_close(state: State<'_, ExportState>) -> Result<(), String> {
    let export = state.0.clone();
    run_blocking(move || {
        let mut guard = locked(export.lock(), "导出状态")?;
        if let Some(mut file) = guard.take() {
            let _ = file.flush();
        }
        Ok(())
    })
    .await
}

#[tauri::command]
async fn open_path(app: AppHandle, path: String) -> Result<(), String> {
    let p = PathBuf::from(&path);
    // 只打开文件夹：目录框里填了文件路径时，不能让默认程序把它打开或执行起来
    if !p.is_dir() {
        return Err(if p.exists() { "该路径不是文件夹".to_string() } else { "目录不存在".to_string() });
    }
    run_blocking(move || app.opener().open_path(path, None::<&str>).map_err(|e| e.to_string())).await
}

/* 日志目录跟随当前用户的环境，不再写死某个盘符 */
#[tauri::command]
fn default_log_dir(app: AppHandle) -> Result<String, String> {
    let dir = app.path().app_log_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| format!("无法创建日志目录：{e}"))?;
    Ok(dir.to_string_lossy().into_owned())
}

#[tauri::command]
fn dir_exists(path: String) -> bool {
    Path::new(&path).is_dir()
}

/* ---------- 窗口几何 ---------- */
/* 窗口矩形与显示器工作区一律用物理像素：换过缩放的显示器上也能原样恢复 */
static WINDOW_GEOMETRY_LOADED: AtomicBool = AtomicBool::new(false);

/* 最小窗口和默认窗口，逻辑像素 */
const MIN_WIN_W: f64 = 960.0;
const MIN_WIN_H: f64 = 560.0;
const DEFAULT_WIN_W: f64 = 1280.0;
const DEFAULT_WIN_H: f64 = 800.0;

#[derive(Clone, Copy, Debug, PartialEq)]
struct Rect {
    x: i32,
    y: i32,
    w: u32,
    h: u32,
}

#[derive(Clone, Copy, Debug)]
struct Screen {
    work: Rect,
    scale: f64,
}

#[derive(Clone, Copy)]
struct SavedGeometry {
    rect: Rect,
    scale: f64,
}

struct Placement {
    rect: Rect,
    min: (u32, u32),
    scale: f64,
}

fn window_geometry_path(app: &AppHandle) -> Option<PathBuf> {
    let dir = app.path().app_config_dir().ok()?;
    fs::create_dir_all(&dir).ok()?;
    Some(dir.join("window-geometry.txt"))
}

fn parse_window_geometry(text: &str) -> Option<(f64, f64, f64, f64, f64)> {
    let parts: Vec<&str> = text.trim().split(',').collect();
    if parts.len() != 5 { return None; }
    let value = |s: &str| s.trim().parse::<f64>().ok().filter(|n: &f64| n.is_finite());
    Some((value(parts[0])?, value(parts[1])?, value(parts[2])?, value(parts[3])?, value(parts[4])?))
}

fn load_window_geometry(app: &AppHandle) -> Option<SavedGeometry> {
    let text = fs::read_to_string(window_geometry_path(app)?).ok()?;
    let (x, y, w, h, scale) = parse_window_geometry(&text)?;
    let px = |v: f64, lo: f64, hi: f64| v.clamp(lo, hi).round();
    Some(SavedGeometry {
        rect: Rect {
            x: px(x, -100_000.0, 100_000.0) as i32,
            y: px(y, -100_000.0, 100_000.0) as i32,
            w: px(w, 1.0, 100_000.0) as u32,
            h: px(h, 1.0, 100_000.0) as u32,
        },
        scale: if (0.5..=5.0).contains(&scale) { scale } else { 1.0 },
    })
}

fn collect_screens(app: &AppHandle) -> Vec<Screen> {
    let screen_of = |m: &tauri::Monitor| Screen {
        work: Rect {
            x: m.work_area().position.x,
            y: m.work_area().position.y,
            w: m.work_area().size.width,
            h: m.work_area().size.height,
        },
        scale: m.scale_factor(),
    };
    let primary = app.primary_monitor().ok().flatten();
    let primary_pos = primary.as_ref().map(|m| *m.position());
    let mut out = Vec::new();
    // 主显示器排在第一位：窗口跑出屏幕时回到它上面
    if let Some(m) = &primary {
        out.push(screen_of(m));
    }
    if let Ok(monitors) = app.available_monitors() {
        for m in &monitors {
            if Some(*m.position()) == primary_pos {
                continue;
            }
            out.push(screen_of(m));
        }
    }
    out
}

fn overlap(a: Rect, b: Rect) -> i64 {
    let w = (i64::from(a.x) + i64::from(a.w)).min(i64::from(b.x) + i64::from(b.w))
        - i64::from(a.x).max(i64::from(b.x));
    let h = (i64::from(a.y) + i64::from(a.h)).min(i64::from(b.y) + i64::from(b.h))
        - i64::from(a.y).max(i64::from(b.y));
    w.max(0) * h.max(0)
}

/* 与窗口重叠最多的显示器下标，以及窗口是否已经基本在屏幕外 */
fn locate(win: Rect, screens: &[Screen]) -> (usize, bool) {
    let mut best = 0;
    let mut best_area = -1;
    let mut total = 0;
    for (i, s) in screens.iter().enumerate() {
        let area = overlap(win, s.work);
        total += area;
        if area > best_area {
            best = i;
            best_area = area;
        }
    }
    let whole = i64::from(win.w) * i64::from(win.h);
    (best, total * 10 < whole * 6)
}

/* 最小窗口是逻辑像素；工作区放不下时（高缩放的小屏）缩到工作区大小 */
fn min_size(work: Rect, scale: f64) -> (u32, u32) {
    let w = (MIN_WIN_W * scale).round() as u32;
    let h = (MIN_WIN_H * scale).round() as u32;
    (w.min(work.w), h.min(work.h))
}

/* 有记录就原样恢复（只夹回屏幕内）；在屏幕外或首次启动就放到主显示器中央 */
fn resolve_placement(saved: Option<&SavedGeometry>, screens: &[Screen]) -> Option<Placement> {
    let primary = screens.first()?;
    let (win, target, offscreen) = match saved {
        Some(saved) => {
            let (best, offscreen) = locate(saved.rect, screens);
            (saved.rect, if offscreen { 0 } else { best }, offscreen)
        }
        None => (
            Rect {
                x: primary.work.x,
                y: primary.work.y,
                w: (DEFAULT_WIN_W * primary.scale).round() as u32,
                h: (DEFAULT_WIN_H * primary.scale).round() as u32,
            },
            0,
            true,
        ),
    };
    let screen = screens[target];
    if screen.work.w == 0 || screen.work.h == 0 {
        return None;
    }
    let min = min_size(screen.work, screen.scale);
    let size = Rect { w: win.w.clamp(min.0, screen.work.w), h: win.h.clamp(min.1, screen.work.h), ..win };
    let place = |from: i32, origin: i32, size: u32, room: u32| {
        if offscreen {
            origin + ((room - size) / 2) as i32
        } else {
            from.clamp(origin, origin + (room - size) as i32)
        }
    };
    Some(Placement {
        rect: Rect {
            x: place(size.x, screen.work.x, size.w, screen.work.w),
            y: place(size.y, screen.work.y, size.h, screen.work.h),
            ..size
        },
        min,
        scale: screen.scale,
    })
}

#[tauri::command]
fn save_window_geometry(app: AppHandle, x: i32, y: i32, w: u32, h: u32, scale: f64) -> Result<(), String> {
    let path = window_geometry_path(&app).ok_or_else(|| "无法定位窗口状态目录".to_string())?;
    fs::write(path, format!("{x},{y},{w},{h},{scale}")).map_err(|e| e.to_string())
}

/* 关掉「记住窗口大小与位置」时删除记录，下次启动回到默认位置 */
#[tauri::command]
fn clear_window_geometry(app: AppHandle) -> Result<(), String> {
    match window_geometry_path(&app) {
        Some(path) => match fs::remove_file(path) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
            _ => Ok(()),
        },
        None => Ok(()),
    }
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
            let saved = load_window_geometry(app.handle());
            let screens = collect_screens(app.handle());
            let placement = resolve_placement(saved.as_ref(), &screens);
            let mut builder = tauri::WebviewWindowBuilder::new(
                app, "main", tauri::WebviewUrl::App("index.html".into())
            )
            .title("OpenCom 串口调试工具")
            .decorations(true)
            .resizable(true)
            .visible(false)
            .on_page_load(|window, payload| {
                // 等页面加载完成再显示；刚开始加载时内容还没画出来，会闪一下默认主题
                if payload.event() == PageLoadEvent::Finished && WINDOW_GEOMETRY_LOADED.load(Ordering::Relaxed) {
                    let _ = window.show();
                }
            });
            // 构建器只收逻辑坐标，先按目标显示器的缩放给个近似值
            builder = match &placement {
                Some(p) => builder
                    .inner_size(p.rect.w as f64 / p.scale, p.rect.h as f64 / p.scale)
                    .min_inner_size(p.min.0 as f64 / p.scale, p.min.1 as f64 / p.scale)
                    .position(p.rect.x as f64 / p.scale, p.rect.y as f64 / p.scale),
                None => {
                    // 拿不到显示器信息：按逻辑尺寸原样恢复并居中
                    let scale = saved.map_or(1.0, |g| g.scale);
                    let (w, h) = saved.map_or((DEFAULT_WIN_W, DEFAULT_WIN_H), |g| (g.rect.w as f64 / scale, g.rect.h as f64 / scale));
                    builder
                        .inner_size(w.max(MIN_WIN_W), h.max(MIN_WIN_H))
                        .min_inner_size(MIN_WIN_W, MIN_WIN_H)
                        .center()
                }
            };
            let window = builder.build()?;
            if let Some(p) = placement {
                // 窗口还隐藏着，再按物理坐标精确摆一次：换过缩放的显示器上也不会偏。
                // 先定位再定尺寸：跨到不同缩放的显示器时系统会按比例改窗口大小，尺寸要放在它之后
                let _ = window.set_position(PhysicalPosition::new(p.rect.x, p.rect.y));
                let _ = window.set_size(PhysicalSize::new(p.rect.w, p.rect.h));
                let _ = window.set_position(PhysicalPosition::new(p.rect.x, p.rect.y));
            }
            WINDOW_GEOMETRY_LOADED.store(saved.is_some(), Ordering::Relaxed);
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
        .manage(LogState::default())
        .manage(ExportState::default())
        .invoke_handler(tauri::generate_handler![
            list_ports,
            open_serial,
            close_serial,
            write_data,
            set_signals,
            tx_pending,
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
            default_log_dir,
            dir_exists,
            save_window_geometry,
            clear_window_geometry,
            window_geometry_loaded,
            show_main_window
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rect(x: i32, y: i32, w: u32, h: u32) -> Rect {
        Rect { x, y, w, h }
    }

    fn screen(x: i32, y: i32, w: u32, h: u32, scale: f64) -> Screen {
        Screen { work: rect(x, y, w, h), scale }
    }

    fn saved(x: i32, y: i32, w: u32, h: u32) -> SavedGeometry {
        SavedGeometry { rect: rect(x, y, w, h), scale: 1.0 }
    }

    #[test]
    fn ports_sort_by_number() {
        let mut names = ["COM10", "COM2", "COM1", "COM"];
        names.sort_by_key(|n| port_sort_key(n));
        assert_eq!(names, ["COM1", "COM2", "COM10", "COM"]);
    }

    #[test]
    fn geometry_file_is_parsed_strictly() {
        assert_eq!(parse_window_geometry(" 10,20,1280,800,1.75\r\n"), Some((10.0, 20.0, 1280.0, 800.0, 1.75)));
        assert_eq!(parse_window_geometry("NaN,20,1280,800,1"), None);
        assert_eq!(parse_window_geometry("1,2,3,4"), None);
        assert_eq!(parse_window_geometry("a,b,c,d,e"), None);
    }

    #[test]
    fn window_inside_screen_is_restored_as_is() {
        let screens = [screen(0, 0, 1920, 1040, 1.0)];
        let p = resolve_placement(Some(&saved(300, 200, 1280, 800)), &screens).unwrap();
        assert_eq!(p.rect, rect(300, 200, 1280, 800));
    }

    #[test]
    fn window_on_second_screen_stays_there() {
        let screens = [screen(0, 0, 1920, 1040, 1.0), screen(1920, 0, 2560, 1400, 1.75)];
        let p = resolve_placement(Some(&saved(3000, 300, 1800, 1000)), &screens).unwrap();
        // 留在右边那块屏上，右边缘超出的部分夹回来
        assert_eq!(p.rect, rect(2680, 300, 1800, 1000));
    }

    #[test]
    fn window_beyond_screens_returns_to_primary() {
        // 上次开在外接显示器上，这次没接：回到主显示器中央
        let screens = [screen(0, 0, 1920, 1040, 1.0)];
        let p = resolve_placement(Some(&saved(3000, 300, 1280, 800)), &screens).unwrap();
        assert_eq!(p.rect, rect(320, 120, 1280, 800));
    }

    #[test]
    fn oversized_window_is_shrunk_to_work_area() {
        let screens = [screen(0, 0, 1920, 1040, 1.0)];
        let p = resolve_placement(Some(&saved(1800, 1000, 2560, 1400)), &screens).unwrap();
        assert_eq!(p.rect, rect(0, 0, 1920, 1040));
    }

    #[test]
    fn too_small_window_is_raised_to_minimum() {
        let screens = [screen(0, 0, 1920, 1040, 1.0)];
        let p = resolve_placement(Some(&saved(-50, 900, 400, 200)), &screens).unwrap();
        assert_eq!(p.rect, rect(0, 480, 960, 560));
    }

    #[test]
    fn minimum_size_yields_to_small_work_area() {
        // 200% 缩放的 1080p：工作区只有 960×492 逻辑像素，不能再要 560 高
        let screens = [screen(0, 0, 1920, 984, 2.0)];
        let p = resolve_placement(Some(&saved(0, 0, 960, 500)), &screens).unwrap();
        assert_eq!(p.min, (1920, 984));
        assert_eq!(p.rect, rect(0, 0, 1920, 984));
    }

    #[test]
    fn first_launch_centers_default_window() {
        let screens = [screen(0, 0, 2560, 1384, 1.75)];
        let p = resolve_placement(None, &screens).unwrap();
        // 1280×800 逻辑像素是 2240×1400 物理像素，高度超出工作区时缩到工作区
        assert_eq!(p.rect, rect(160, 0, 2240, 1384));
        assert_eq!(p.min, (1680, 980));
    }
}
