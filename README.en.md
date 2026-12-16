# OpenCom

**English** | [简体中文](README.md)

![Release](https://img.shields.io/github/v/release/qiuzhiyei/OpenCom?color=2f7cf6)
![Downloads](https://img.shields.io/github/downloads/qiuzhiyei/OpenCom/total?color=2f7cf6)
![License](https://img.shields.io/badge/license-MIT-green)

A lightweight, ad-free serial debugger. Native Tauri 2 + Rust — a 2.5MB installer that starts instantly.

![Main window](docs/preview.png)

## Download

**[→ Latest installer (Windows 10 / 11)](https://github.com/qiuzhiyei/OpenCom/releases/latest)**

The installer is unsigned — if SmartScreen shows a warning, click "Run anyway". Windows 11 ships with WebView2; on Windows 10 the installer will guide you through it.

## Why another serial tool?

Plenty of them exist, but most either look a decade old or keep growing heavier. OpenCom focuses on three things:

- **Survives long logging sessions** — unlimited lines without memory bloat; capture for a full day without restarting
- **Logs you can actually read** — errors/warnings/success auto-highlighted, auto-pause on keyword hits, full-text search
- **Stays out of your way** — auto-reconnect on disconnect, grouped quick commands, live log-to-file mirroring, chunked file sending

Everything else (dark theme, HEX mode, scheduled sending, UI density…) lives in Settings — discover it when you need it.

![Dark theme](docs/preview-dark.png)

## Known limitations

1.5 stop bits and Mark/Space parity aren't supported by the underlying library; they're greyed out in the dropdown.

## Development

Node.js 20.19+ / Rust stable / WebView2:

```bash
npm install && npm run tauri dev
```

## Feedback

qiuzhiye · qiuzhiyei@163.com · [Open an issue](https://github.com/qiuzhiyei/OpenCom/issues)

## License

MIT