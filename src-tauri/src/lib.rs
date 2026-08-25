use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use std::fs::{File, OpenOptions};
use std::io::{BufWriter, Write};
use std::path::PathBuf;
use tauri::Emitter;
use tauri::State;

// 串口配置结构体
#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SerialConfig {
    pub port_name: String,
    pub baud_rate: u32,
    pub data_bits: u8,
    pub stop_bits: u8,
    pub parity: u8,
}

// 串口状态管理
pub struct SerialPortState {
    pub port: Mutex<Option<Box<dyn serialport::SerialPort>>>,
    pub config: Mutex<Option<SerialConfig>>,
    pub running: Arc<AtomicBool>, // 接收线程运行标志（AtomicBool 无锁，比 Mutex<bool> 更快）
    pub log_file: Mutex<Option<BufWriter<File>>>, // 带缓冲的日志文件（避免每次写入都 flush 系统调用）
    pub log_path: Mutex<Option<PathBuf>>, // 日志文件路径
}

impl Default for SerialPortState {
    fn default() -> Self {
        Self {
            port: Mutex::new(None),
            config: Mutex::new(None),
            running: Arc::new(AtomicBool::new(false)),
            log_file: Mutex::new(None),
            log_path: Mutex::new(None),
        }
    }
}

// 串口信息结构体
#[derive(Debug, Serialize, Deserialize)]
pub struct PortInfo {
    pub name: String,
    pub port_type: String,
}

// 扫描可用串口
#[tauri::command]
fn list_ports() -> Vec<PortInfo> {
    let ports = serialport::available_ports();
    match ports {
        Ok(ports) => ports
            .into_iter()
            .map(|p| PortInfo {
                name: p.port_name,
                port_type: format!("{:?}", p.port_type),
            })
            .collect(),
        Err(_) => vec![],
    }
}

// 打开串口
#[tauri::command]
fn open_serial_port(
    config: SerialConfig,
    state: State<SerialPortState>,
    app_handle: tauri::AppHandle,
) -> Result<String, String> {
    // 关闭已有串口
    {
        let mut port_lock = state.port.lock().unwrap();
        *port_lock = None;
    }

    // 配置串口参数
    let data_bits = match config.data_bits {
        5 => serialport::DataBits::Five,
        6 => serialport::DataBits::Six,
        7 => serialport::DataBits::Seven,
        8 => serialport::DataBits::Eight,
        _ => serialport::DataBits::Eight,
    };

    let stop_bits = match config.stop_bits {
        1 => serialport::StopBits::One,
        2 => serialport::StopBits::Two,
        _ => serialport::StopBits::One,
    };

    let parity = match config.parity {
        0 => serialport::Parity::None,
        1 => serialport::Parity::Odd,
        2 => serialport::Parity::Even,
        _ => serialport::Parity::None,
    };

    // 打开串口
    let port = serialport::new(&config.port_name, config.baud_rate)
        .data_bits(data_bits)
        .stop_bits(stop_bits)
        .parity(parity)
        .timeout(Duration::from_millis(10)) // 降低超时时间提高响应速度
        .open();

    match port {
        Ok(port) => {
            // 保存配置
            {
                let mut config_lock = state.config.lock().unwrap();
                *config_lock = Some(config.clone());
            }

            // 设置运行标志
            state.running.store(true, Ordering::Relaxed);

            // 启动接收线程
            let mut port_clone = port.try_clone().map_err(|e| e.to_string())?;
            let app_handle_clone = app_handle.clone();
            let running_arc = Arc::clone(&state.running);

            std::thread::spawn(move || {
                let mut buffer: Vec<u8> = vec![0; 4096];
                let mut accumulated: Vec<u8> = Vec::with_capacity(4096);

                loop {
                    // 无锁检查是否应该停止（AtomicBool，比 Mutex 快得多）
                    if !running_arc.load(Ordering::Relaxed) {
                        break;
                    }

                    match port_clone.read(buffer.as_mut_slice()) {
                        Ok(n) if n > 0 => {
                            accumulated.extend_from_slice(&buffer[..n]);

                            // 批量发送：当缓冲区超过100字节或遇到换行符时发送
                            if accumulated.len() >= 100 || accumulated.contains(&b'\n') {
                                // 用 mem::take 避免 clone，直接转移所有权
                                let bytes = std::mem::take(&mut accumulated);
                                let _ = app_handle_clone.emit(
                                    "serial-data",
                                    SerialDataEvent { bytes },
                                );
                            }
                        }
                        Err(ref e) if e.kind() == std::io::ErrorKind::TimedOut => {
                            // 超时，发送剩余数据
                            if !accumulated.is_empty() {
                                let bytes = std::mem::take(&mut accumulated);
                                let _ = app_handle_clone.emit(
                                    "serial-data",
                                    SerialDataEvent { bytes },
                                );
                            }
                        }
                        Err(_) => break,
                        _ => {}
                    }
                }
            });

            // 保存串口实例
            {
                let mut port_lock = state.port.lock().unwrap();
                *port_lock = Some(port);
            }

            Ok(format!("串口 {} 已打开", config.port_name))
        }
        Err(e) => Err(format!("打开串口失败: {}", e)),
    }
}

// 关闭串口
#[tauri::command]
fn close_serial_port(state: State<SerialPortState>) -> Result<String, String> {
    // 先停止接收线程（无锁写）
    state.running.store(false, Ordering::Relaxed);

    // 等待一小段时间让线程退出
    std::thread::sleep(Duration::from_millis(50));

    // 释放串口资源
    {
        let mut port_lock = state.port.lock().unwrap();
        if port_lock.is_some() {
            *port_lock = None;
            let mut config_lock = state.config.lock().unwrap();
            *config_lock = None;

            // 关闭日志文件时刷新缓冲
            let mut log_file_lock = state.log_file.lock().unwrap();
            if let Some(ref mut writer) = *log_file_lock {
                let _ = writer.flush();
            }
            *log_file_lock = None;

            Ok("串口已关闭".to_string())
        } else {
            Err("串口未打开".to_string())
        }
    }
}

// 发送数据
#[tauri::command]
fn send_data(data: String, is_hex: bool, state: State<SerialPortState>) -> Result<String, String> {
    let mut port_lock = state.port.lock().unwrap();

    if let Some(ref mut port) = *port_lock {
        let bytes = if is_hex {
            // HEX模式：将字符串按空格分割并转换为字节
            let hex_strs: Vec<&str> = data.split_whitespace().collect();
            let mut bytes = Vec::with_capacity(hex_strs.len());
            for hex_str in hex_strs {
                match u8::from_str_radix(hex_str, 16) {
                    Ok(b) => bytes.push(b),
                    Err(_) => return Err(format!("无效的HEX数据: {}", hex_str)),
                }
            }
            bytes
        } else {
            // 文本模式：直接消费 String 转字节，无需 clone
            data.into_bytes()
        };

        match port.write_all(&bytes) {
            Ok(_) => {
                match port.flush() {
                    Ok(_) => {
                        if is_hex {
                            // 预分配字符串，避免多次 format! 分配
                            let mut hex_str = String::with_capacity(bytes.len() * 3);
                            for (i, b) in bytes.iter().enumerate() {
                                if i > 0 { hex_str.push(' '); }
                                hex_str.push_str(&format!("{:02X}", b));
                            }
                            Ok(hex_str)
                        } else {
                            // data 已被消费，用 bytes 还原
                            Ok(String::from_utf8_lossy(&bytes).into_owned())
                        }
                    },
                    Err(e) => Err(format!("刷新串口失败: {}", e)),
                }
            },
            Err(e) => Err(format!("发送失败: {}", e)),
        }
    } else {
        Err("串口未打开".to_string())
    }
}

// 创建日志文件
#[tauri::command]
fn create_log_file(
    directory: String,
    filename: String,
    state: State<SerialPortState>,
) -> Result<String, String> {
    let path = PathBuf::from(&directory).join(&filename);

    // 创建文件（追加模式），用 BufWriter 包裹减少系统调用
    let file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|e| format!("创建日志文件失败: {}", e))?;
    let writer = BufWriter::new(file);

    // 保存文件和路径
    {
        let mut log_file_lock = state.log_file.lock().unwrap();
        *log_file_lock = Some(writer);
    }
    {
        let mut log_path_lock = state.log_path.lock().unwrap();
        *log_path_lock = Some(path.clone());
    }

    Ok(format!("日志文件已创建: {}", path.display()))
}

// 写入日志（BufWriter 自动缓冲，只在缓冲区满时才写入系统，不再每次 flush）
#[tauri::command]
fn write_log(data: String, state: State<SerialPortState>) -> Result<(), String> {
    let mut log_file_lock = state.log_file.lock().unwrap();

    if let Some(ref mut writer) = *log_file_lock {
        writer.write_all(data.as_bytes())
            .map_err(|e| format!("写入日志失败: {}", e))?;
        // 不再每次 flush，BufWriter 会在缓冲区满时自动写入
        // 真正的 flush 在 close_serial_port / close_log_file 时执行
    }

    Ok(())
}

// 关闭日志文件
#[tauri::command]
fn close_log_file(state: State<SerialPortState>) -> Result<(), String> {
    {
        let mut log_file_lock = state.log_file.lock().unwrap();
        // 关闭前刷新缓冲区，确保数据落盘
        if let Some(ref mut writer) = *log_file_lock {
            let _ = writer.flush();
        }
        *log_file_lock = None;
    }
    {
        let mut log_path_lock = state.log_path.lock().unwrap();
        *log_path_lock = None;
    }
    Ok(())
}

// 手动保存日志文件（完整保存）
#[tauri::command]
fn save_log_file(
    directory: String,
    filename: String,
    content: String,
) -> Result<String, String> {
    let path = PathBuf::from(&directory).join(&filename);
    
    // 创建文件（覆盖模式）
    let mut file = OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(true)
        .open(&path)
        .map_err(|e| format!("创建日志文件失败: {}", e))?;
    
    // 写入完整内容
    file.write_all(content.as_bytes())
        .map_err(|e| format!("写入日志失败: {}", e))?;
    file.flush()
        .map_err(|e| format!("刷新日志文件失败: {}", e))?;
    
    Ok(format!("日志已保存: {}", path.display()))
}

// 获取串口状态
#[tauri::command]
fn get_serial_status(state: State<SerialPortState>) -> bool {
    let port_lock = state.port.lock().unwrap();
    port_lock.is_some()
}

// 串口数据事件结构体
#[derive(Debug, Serialize, Deserialize, Clone)]
struct SerialDataEvent {
    bytes: Vec<u8>,
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(SerialPortState::default())
        .invoke_handler(tauri::generate_handler![
            list_ports,
            open_serial_port,
            close_serial_port,
            send_data,
            get_serial_status,
            create_log_file,
            write_log,
            close_log_file,
            save_log_file
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}