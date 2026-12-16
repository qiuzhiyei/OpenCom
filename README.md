# OpenCom

轻量、无广告的串口调试工具。Tauri 2 + Rust 原生，安装包 2.5MB，启动秒开。

![主界面](docs/preview.png)

## 下载

**[→ 最新版安装包（Windows 10 / 11）](https://github.com/qiuzhiyei/OpenCom/releases/latest)**

安装包未签名，SmartScreen 弹窗点「仍要运行」即可。Win11 自带 WebView2，Win10 缺失时安装程序会引导。

## 为什么再写一个串口工具

现有工具不少，但要么界面停在上个时代，要么越做越重。OpenCom 就做好三件事：

- **长时间高速接收不爆内存** —— 行数放开也不卡，挂一天抓日志不用重启
- **日志能直接看** —— 错误/警告/成功自动高亮，关键词命中自动暂停，全文搜索
- **日常顺手** —— 掉线自动重连、快捷指令分组、收发内容实时镜像成文件、大文件分块发送

其余的（深色/豆沙绿主题、HEX 收发、循环发送、界面密度……）在设置里，用到再说。

![关键词高亮](docs/preview-highlight.png)
![深色主题](docs/preview-dark.png)

## 已知限制

1.5 停止位、Mark / Space 校验受底层库限制，下拉里已置灰。

## 开发

Node.js 20.19+ / Rust stable / WebView2：

```bash
npm install && npm run tauri dev
```

## 反馈

丘知叶 · qiuzhiyei@163.com · [提 Issue](https://github.com/qiuzhiyei/OpenCom/issues)

作者用 AI 工作流做嵌入式开发，更多工具和方法论见知识星球「丘知叶·嵌入式AI工坊」。

MIT License