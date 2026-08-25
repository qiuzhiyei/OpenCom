# OpenCom - 现代化串口调试工具

基于 Tauri 2.x + Rust 开发的 Windows 桌面端现代化卡片式串口调试工具，前端使用 HTML + Tailwind CSS v3 实现界面。

![OpenCom Logo](src-tauri/icons/icon.png)

## ✨ 功能特性

### 核心功能
1. **串口管理**：
   - 自动扫描系统可用串口
   - 支持选择串口号、配置波特率（预设 + 自定义）
   - 配置数据位、停止位、校验位
   - 一键打开/关闭串口，实时显示连接状态

2. **数据接收**：
   - 实时渲染串口接收数据
   - 支持「文本模式 / HEX模式」切换
   - 可开启时间戳、自动滚动
   - 一键清空接收区、复制接收内容
   - 手动保存日志为本地txt文件
   - 实时自动保存日志（防止断电丢失）

3. **数据发送**：
   - 支持「文本发送 / HEX发送」切换
   - 可勾选追加换行符
   - 开启循环发送并自定义间隔毫秒数
   - 保留最近10条发送历史可快速复用

4. **日志管理**：
   - 设置保存目录（支持系统目录选择对话框）
   - 文件名格式：串口名_时间.txt
   - 手动保存使用点击时间，自动保存使用打开串口时间
   - 实时写入日志，确保断电不丢失

### UI设计
- 现代化卡片式分栏布局
- 大圆角、柔和阴影、中性低饱和配色
- 自适应窗口大小，接收区支持内容溢出滚动
- 界面简洁干净，无冗余元素

## 🛠️ 技术栈

- **后端**：Tauri 2.x + Rust
- **前端**：HTML + Tailwind CSS v3 + 原生 JavaScript
- **串口通信**：serialport 4.5

## 📦 安装与运行

### 前置要求

1. **Node.js**：v18 或更高版本
2. **Rust**：最新稳定版（通过 [rustup](https://rustup.rs/) 安装）
3. **Windows**：Windows 10 或更高版本

### 安装依赖

```bash
# 克隆项目
git clone <your-repo-url>
cd OpenCom

# 安装前端依赖
npm install
```

### 开发模式运行

```bash
npm run tauri dev
```

### 生产构建

```bash
npm run tauri build
```

构建完成后，在 `src-tauri/target/release/bundle/` 目录下可以找到安装包。

## 🚀 性能优化

- **批量接收处理**：100ms批量更新DOM，减少性能开销
- **批量日志写入**：500ms批量写入文件，减少API调用
- **异步循环发送**：使用async/await循环，不阻塞UI线程
- **内存管理**：限制最大1000行显示数据，防止内存溢出
- **requestAnimationFrame**：优化渲染性能

## 📝 项目结构

```
OpenCom/
├── src-tauri/           # Rust 后端代码
│   ├── src/
│   │   ├── lib.rs       # 串口功能实现
│   │   └── main.rs      # 应用入口
│   ├── Cargo.toml       # Rust 依赖配置
│   └── tauri.conf.json  # Tauri 应用配置
│   ├── capabilities/    # Tauri 权限配置
│   └── icons/           # 应用图标
├── index.html           # 前端界面（HTML + Tailwind CSS）
├── package.json         # 前端依赖配置
├── LICENSE              # MIT License
└── README.md            # 项目说明文档
```

## 🔧 配置说明

### Tauri 权限配置

项目使用了以下 Tauri 插件权限：
- `core:default`：核心功能
- `opener:default`：文件打开功能
- `dialog:default`：目录选择对话框

### 串口配置

默认支持以下波特率：
- 预设：1200、2400、4800、9600、19200、38400、57600、115200
- 自定义：可手动输入任意合法数值

## 📧 联系方式

- **作者**：QiuZhiYe
- **邮箱**：qiuzhiye@163.com
- **版本**：v1.0.0

## 📄 许可证

本项目采用 [MIT License](LICENSE) 开源协议。

Copyright (c) 2026 QiuZhiYe

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

---

**欢迎贡献代码和提出建议！**