# OpenCom 串口调试工具

轻量、原生、专注串口调试。基于 Tauri 2 + Rust + WebView2。

![OpenCom 主界面](docs/preview.png)

## 功能

**串口**

- 自动扫描串口并显示设备描述
- 常用波特率与自定义波特率，数据位 / 停止位 / 校验 / 流控
- DTR / RTS 初始电平与手动控制
- 掉线自动重连，修改参数后提示重新打开

**接收与显示**

- 按整行成帧，文本 / HEX 双视图，时间戳（可含日期）、行号、RX/TX/SYS 着色
- 搜索、只看命中；输入关键词后点铃铛，命中时自动暂停一次
- 连续相同帧合并、类型过滤、暂停显示、回到底部
- 行数上限保护；选择不限制时自动窗口化渲染，长时间高速接收不爆内存

**关键词高亮**

- 错误 / 警告 / 成功三类规则，整行淡底 + 左色条
- 英文整词匹配、中文包含匹配，规则可增删改

![高亮设置（豆沙绿主题）](docs/preview-highlight.png)

**发送**

- 文本 / HEX 发送、结束符、HEX 校验
- 循环发送、发送次数与间隔可调
- 本地文件分块发送，可随时中止，发送节奏自动跟随串口速度
- 快捷指令分组管理，支持导入 / 导出

**实时日志**

- 将显示区镜像写入文件，默认关闭，开关在状态栏右下角
- 按当前视图、时间戳与类型过滤写入，四种文件命名格式
- 串行写盘 + 队列上限，不阻塞接收

**外观**

- 浅色 / 深色 / 豆沙绿 / 跟随系统
- 紧凑 / 标准 / 宽松三档界面密度，字体、字号、行距可调
- 记住窗口大小与位置，屏幕或缩放变化后自动回到可见区域

![OpenCom 深色主题](docs/preview-dark.png)

## 安装

支持 Windows 10 / 11，安装 `OpenCom_1.0.8_x64_zh-CN.msi`。

首次运行需要 WebView2：Windows 11 自带，Windows 10 缺失时安装程序会引导安装。安装包未签名，SmartScreen 可能提示“未知发布者”。

## 开发

需要 Node.js 20.19+、Rust stable、WebView2 Runtime。

```bash
npm install
npm run tauri dev
```

构建安装包：

```bash
npm run tauri build
```

产物位于 `src-tauri/target/release/bundle/msi/`。

## 技术栈

Tauri 2 · Rust（serialport）· Vanilla TypeScript · Vite · fontdb

## 说明

- 受 serialport 限制，1.5 停止位、Mark / Space 校验不支持，下拉里已置灰。
- 实时日志默认目录为 `%LOCALAPPDATA%\com.qiuzhiye.opencom\logs`，可在「设置 › 日志」中修改。

## 反馈

作者：丘知叶  
邮箱：qiuzhiyei@163.com

© 2026 丘知叶。保留所有权利。
