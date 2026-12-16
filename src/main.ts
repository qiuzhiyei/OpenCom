import { getVersion } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow, PhysicalPosition, PhysicalSize, availableMonitors, primaryMonitor } from "@tauri-apps/api/window";

/* ---------- 小工具 ---------- */
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const $$ = <T extends Element = HTMLElement>(sel: string, root: ParentNode = document) =>
  Array.from(root.querySelectorAll<T>(sel));
const svgUse = (id: string) => document.getElementById(id) as SVGUseElement | null;

const isTauri = "__TAURI_INTERNALS__" in window;

const enc = new TextEncoder();
let decUtf8: TextDecoder;
let decUtf8Strict: TextDecoder;
let decGb: TextDecoder;
try { decUtf8 = new TextDecoder("utf-8"); } catch { decUtf8 = new TextDecoder(); }
try { decUtf8Strict = new TextDecoder("utf-8", { fatal: true }); } catch { decUtf8Strict = decUtf8; }
try { decGb = new TextDecoder("gb18030"); } catch { decGb = decUtf8; }

const pad = (n: number | string, w: number) => String(n).padStart(w, "0");
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

function stamp(d: Date) {
  const time = pad(d.getHours(), 2) + ":" + pad(d.getMinutes(), 2) + ":" + pad(d.getSeconds(), 2) + "." + pad(d.getMilliseconds(), 3);
  if (!state.cfg.showDate) return time;
  return d.getFullYear() + "-" + pad(d.getMonth() + 1, 2) + "-" + pad(d.getDate(), 2) + " " + time;
}
function fileStamp(d: Date) {
  return d.getFullYear() + pad(d.getMonth() + 1, 2) + pad(d.getDate(), 2) + "_" + pad(d.getHours(), 2) + pad(d.getMinutes(), 2) + pad(d.getSeconds(), 2);
}
function fmtBytes(n: number) {
  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return (n / 1024).toFixed(n < 10240 ? 2 : 1) + " KB";
  return (n / 1048576).toFixed(2) + " MB";
}
function fmtNum(n: number) { return n.toLocaleString("en-US"); }
function hex2(n: number) { return pad(n.toString(16).toUpperCase(), 2); }

function icon(name: string, size?: string) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "od-icon");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  if (size) svg.style.setProperty("--od-icon-size", size);
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", "#i-" + name);
  svg.appendChild(use);
  return svg;
}

/* ---------- 存储 ---------- */
const STORE_KEY = "opencom.app.v1";
let memoryStore: StoreShape | null = null;
function loadStore(): StoreShape | null {
  try {
    const raw = window.localStorage.getItem(STORE_KEY);
    return raw ? (JSON.parse(raw) as StoreShape) : null;
  } catch { return memoryStore; }
}
function saveStore(obj: StoreShape) {
  memoryStore = obj;
  try { window.localStorage.setItem(STORE_KEY, JSON.stringify(obj)); } catch { /* 写入失败时保持内存态 */ }
}

/* ---------- 类型 ---------- */
type ViewMode = "text" | "hex";
type SendMode = "text" | "hex";
type EncMode = "auto" | "utf-8" | "gb18030";
type Kind = "rx" | "tx" | "sys" | "err";

interface Entry {
  id: string;
  t: Date;
  kind: Kind;
  bytes?: Uint8Array;
  text?: string;
  fno?: number;
  trigger?: boolean;
  dropped?: boolean;
  decoded?: string;
  decodedEnc?: EncMode;
}

interface PortItem { id: string; desc: string; status: "ok" | "busy" | "driver"; note?: string; }

interface CommandItem {
  id: string;
  name: string;
  group: string;
  kind: "text" | "hex" | "action";
  eol: string;
  content: string;
}

type HighlightColor = "err" | "warn" | "ok";
interface HighlightRule { id: string; color: HighlightColor; enabled: boolean; keywords: string[]; }

interface Cfg {
  autoScan: boolean;
  autoReconnect: boolean;
  onlyUsable: boolean;
  dtrInit: "high" | "low";
  rtsInit: "high" | "low";
  defView: ViewMode;
  defAutoscroll: boolean;
  defEnc: EncMode;
  maxLines: number;
  unlimited: boolean;
  distinct: boolean;
  showFno: boolean;
  showDate: boolean;
  caseSensitive: boolean;
  highlightOn: boolean;
  highlightRules: HighlightRule[];
  defSendMode: SendMode;
  defEol: string;
  loopInterval: number;
  logDir: string;
  logNameFmt: "port_time" | "time_port" | "time" | "port";
  theme: "dark" | "light" | "sage" | "system";
  monoFont: string;
  dataSize: number;
  uiSize: number;
  lineHeight: number;
  density: "compact" | "standard" | "relaxed";
  rememberWindow: boolean;
}

interface StoreShape { cfg?: Partial<Cfg>; commands?: CommandItem[]; groups?: string[]; defaultsVersion?: number; }

interface Payload { empty?: boolean; err?: string; bytes?: Uint8Array; preview?: string; }

interface LoopState { on: boolean; timer: number | null; sent: number; limit: number; interval: number; busy: boolean; }
interface FileState { on: boolean; timer: number | null; name: string; total: number; sent: number; chunk: number; gap: number; buf: Uint8Array | null; }
interface LogState { on: boolean; name: string; bytes: number; }

interface AppState {
  cfg: Cfg;
  commands: CommandItem[];
  groups: string[];
  cmdGroup: string;
  ports: PortItem[];
  scanning: boolean;
  scanned: boolean;
  port: string;
  baud: number;
  dataBits: number;
  stopBits: number;
  parity: string;
  flow: string;
  dtr: boolean;
  rts: boolean;
  connected: boolean;
  lastRxAt: number;
  connError: string;
  entries: Entry[];
  seq: number;
  view: ViewMode;
  encoding: EncMode;
  sendMode: SendMode;
  eol: string;
  query: string;
  onlyHits: boolean;
  triggerArmed: boolean;
  stick: boolean;
  unseenBelow: number;
  showTs: boolean;
  paused: boolean;
  pausedNew: number;
  merge: boolean;
  expandedGroups: Set<string>;
  typeFilter: { rx: boolean; tx: boolean; sys: boolean };
  sendHistory: string[];
  histIdx: number;
  cksum: string;
  stats: { rx: number; tx: number; frames: number };
  rxWindow: { t: number; n: number }[];
  txWindow: { t: number; n: number }[];
  loop: LoopState;
  file: FileState;
  log: LogState;
  droppedTotal: number;
  dropNoticeAt: number;
  timers: { reconnect: number | null };
  reconnectLeft: number;
  editingCmdId: string | null;
  lastFocus: Record<string, HTMLElement | null>;
}

/* ---------- 默认设置 ---------- */
const DEFAULT_HIGHLIGHT_RULES: HighlightRule[] = [
  { id: "hl-err", color: "err", enabled: true, keywords: ["error", "err", "fail", "failed", "fatal", "panic", "失败", "错误"] },
  { id: "hl-warn", color: "warn", enabled: true, keywords: ["warn", "warning", "警告"] },
  { id: "hl-ok", color: "ok", enabled: true, keywords: ["success", "done", "成功"] }
];
const LEGACY_HL_OK_KEYWORDS = ["success", "ok", "done", "成功"];
/* 旧版默认成功规则带 ok，会把串口日志里大量 OK 行整片染绿；只迁移原封未动的默认规则，用户手动加回的 ok 不受影响 */
function normalizeHighlightRules(rules: unknown): HighlightRule[] {
  if (!Array.isArray(rules)) return DEFAULT_HIGHLIGHT_RULES.map((r) => ({ ...r, keywords: [...r.keywords] }));
  return rules
    .filter((r) => r && typeof r === "object")
    .map((r, i) => {
      const o = r as Record<string, unknown>;
      const color: HighlightColor = o.color === "err" || o.color === "warn" || o.color === "ok" ? o.color : "warn";
      const keywords = Array.isArray(o.keywords)
        ? o.keywords.filter((k): k is string => typeof k === "string" && !!k.trim()).map((k) => k.trim())
        : [];
      return {
        id: typeof o.id === "string" && o.id ? o.id : "hl" + Date.now() + "_" + i,
        color,
        enabled: o.enabled !== false,
        keywords
      };
    })
    .map((r) => {
      if (r.id === "hl-ok" && r.keywords.join("\u0000") === LEGACY_HL_OK_KEYWORDS.join("\u0000")) {
        r.keywords = r.keywords.filter((k) => k.toLowerCase() !== "ok");
      }
      return r;
    });
}

const DEFAULTS: Cfg = {
  autoScan: true,
  autoReconnect: true,
  onlyUsable: false,
  dtrInit: "high",
  rtsInit: "high",
  defView: "text",
  defAutoscroll: true,
  defEnc: "auto",
  maxLines: 10000,
  unlimited: false,
  distinct: true,
  showFno: true,
  showDate: false,
  caseSensitive: false,
  highlightOn: true,
  highlightRules: DEFAULT_HIGHLIGHT_RULES.map((r) => ({ ...r, keywords: [...r.keywords] })),
  defSendMode: "text",
  defEol: "\r\n",
  loopInterval: 1000,
  /* 留空表示使用当前用户的默认日志目录，由 Rust 侧给出 */
  logDir: "",
  logNameFmt: "port_time",
  theme: "light",
  monoFont: "",
  dataSize: 15,
  uiSize: 14,
  lineHeight: 1.7,
  density: "standard",
  rememberWindow: true
};

/* 旧版把日志目录写死在 D 盘，没有 D 盘的电脑上开日志会直接失败。
   这个目录在这台机器上确实存在（用过）才沿用，否则回到默认目录 */
const LEGACY_LOG_DIR = "D:\\OpenCom\\logs";
let defaultLogDir = "";
function effectiveLogDir() {
  return state.cfg.logDir.trim() || defaultLogDir;
}
/* 取当前用户的默认日志目录；旧版写死的 D 盘目录没在用就迁移过来 */
async function resolveLogDir() {
  if (!isTauri) return;
  try { defaultLogDir = await invoke<string>("default_log_dir"); } catch { /* 拿不到默认目录时沿用设置里的值 */ }
  if (state.cfg.logDir !== LEGACY_LOG_DIR) return;
  let legacyInUse = false;
  try { legacyInUse = await invoke<boolean>("dir_exists", { path: LEGACY_LOG_DIR }); } catch { /* 目录访问不了，按不存在处理 */ }
  if (!legacyInUse) { state.cfg.logDir = ""; persist(); }
}

const LEGACY_MONO: Record<string, string> = {
  default: "",
  consolas: "Consolas",
  courier: "Courier New",
  yahei: "Microsoft YaHei"
};
function normalizeMonoFont(value: string) {
  return Object.prototype.hasOwnProperty.call(LEGACY_MONO, value) ? LEGACY_MONO[value] : value;
}

/* 配置导入/旧版本存储都可能带非法类型，先逐项归一化再使用 */
function normalizeCfg(raw: unknown): Cfg {
  const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const cfg = Object.assign({}, DEFAULTS) as Cfg;
  const bool = (k: keyof Cfg, def: boolean) => typeof src[k] === "boolean" ? src[k] as boolean : def;
  const num = (k: keyof Cfg, def: number, lo: number, hi: number, round = false) => {
    const n = typeof src[k] === "number" ? src[k] as number : NaN;
    if (!Number.isFinite(n) || n < lo || n > hi) return def;
    return round ? Math.round(n) : n;
  };
  const str = (k: keyof Cfg, def: string) => typeof src[k] === "string" ? src[k] as string : def;
  const oneOf = <T extends string>(k: keyof Cfg, allowed: readonly T[], def: T): T =>
    allowed.includes(src[k] as T) ? src[k] as T : def;
  const eolMap: Record<string, string> = {
    "": "", "crlf": "\r\n", "lf": "\n", "cr": "\r", "\r\n": "\r\n", "\n": "\n", "\r": "\r"
  };
  const rawEol = src.defEol;
  cfg.autoScan = bool("autoScan", cfg.autoScan);
  cfg.autoReconnect = bool("autoReconnect", cfg.autoReconnect);
  cfg.onlyUsable = false;
  cfg.dtrInit = src.dtrInit === "low" ? "low" : "high";
  cfg.rtsInit = src.rtsInit === "low" ? "low" : "high";
  cfg.defView = oneOf("defView", ["text", "hex"] as const, cfg.defView);
  cfg.defAutoscroll = bool("defAutoscroll", cfg.defAutoscroll);
  cfg.defEnc = oneOf("defEnc", ["auto", "utf-8", "gb18030"] as const, cfg.defEnc);
  cfg.maxLines = num("maxLines", cfg.maxLines, 50, 200000, true);
  cfg.unlimited = bool("unlimited", cfg.unlimited);
  cfg.distinct = bool("distinct", cfg.distinct);
  cfg.showFno = bool("showFno", cfg.showFno);
  cfg.showDate = bool("showDate", cfg.showDate);
  cfg.caseSensitive = bool("caseSensitive", cfg.caseSensitive);
  cfg.highlightOn = bool("highlightOn", cfg.highlightOn);
  cfg.highlightRules = normalizeHighlightRules(src.highlightRules);
  cfg.defSendMode = oneOf("defSendMode", ["text", "hex"] as const, cfg.defSendMode);
  cfg.defEol = typeof rawEol === "string" && eolMap[rawEol] !== undefined ? eolMap[rawEol] : cfg.defEol;
  cfg.loopInterval = num("loopInterval", cfg.loopInterval, 20, 600000, true);
  cfg.logDir = str("logDir", cfg.logDir);
  cfg.logNameFmt = oneOf("logNameFmt", ["port_time", "time_port", "time", "port"] as const, cfg.logNameFmt);
  cfg.theme = oneOf("theme", ["dark", "light", "sage", "system"] as const, cfg.theme);
  cfg.monoFont = normalizeMonoFont(str("monoFont", ""));
  cfg.dataSize = num("dataSize", cfg.dataSize, 12, 22, true);
  cfg.uiSize = num("uiSize", cfg.uiSize, 12, 18, true);
  cfg.lineHeight = num("lineHeight", cfg.lineHeight, 1.2, 2.2);
  cfg.density = oneOf("density", ["compact", "standard", "relaxed"] as const, cfg.density);
  cfg.rememberWindow = bool("rememberWindow", cfg.rememberWindow);
  return cfg;
}

const DEFAULT_COMMANDS: CommandItem[] = [
  { id: "net1", name: "SIM状态", group: "网络", kind: "text", eol: "\r\n", content: "AT+CPIN?" },
  { id: "net2", name: "信号质量", group: "网络", kind: "text", eol: "\r\n", content: "AT+CSQ" },
  { id: "net3", name: "注网状态", group: "网络", kind: "text", eol: "\r\n", content: "AT+CEREG?" },
  { id: "net4", name: "获取IP", group: "网络", kind: "text", eol: "\r\n", content: "AT+CIFSR" }
];
const DEFAULTS_VERSION = 4;

const RETIRED_DEFAULT_COMMANDS: CommandItem[] = [
  { id: "c2", name: "查询版本", group: "基础", kind: "text", eol: "\r\n", content: "AT+GMR" },
  { id: "c3", name: "查询 IP", group: "基础", kind: "text", eol: "\r\n", content: "AT+CIFSR" },
  { id: "c4", name: "扫描 WiFi", group: "基础", kind: "text", eol: "\r\n", content: "AT+CWLAP" },
  { id: "c5", name: "软复位", group: "基础", kind: "text", eol: "\r\n", content: "AT+RST" },
  { id: "c6", name: "读温湿度", group: "传感器", kind: "hex", eol: "", content: "01 03 00 00 00 02 C4 0B" },
  { id: "c7", name: "读气压", group: "传感器", kind: "hex", eol: "", content: "01 03 00 02 00 01 25 CA" },
  { id: "c8", name: "零点校准", group: "传感器", kind: "text", eol: "\n", content: "CAL 0" },
  { id: "c9", name: "下载模式", group: "调试", kind: "action", eol: "", content: "bootloader" }
];

function isRetiredDefault(c: CommandItem) {
  return RETIRED_DEFAULT_COMMANDS.some((d) =>
    d.id === c.id && d.name === c.name && d.group === c.group &&
    d.kind === c.kind && d.eol === c.eol && d.content === c.content
  );
}

/* ---------- 全局状态 ---------- */
const saved = loadStore();
const initialCfg = normalizeCfg(saved && saved.cfg ? saved.cfg : null);

const savedCommands = saved && Array.isArray(saved.commands) ? saved.commands : null;
const savedDefaultsVersion = saved && typeof saved.defaultsVersion === "number" ? saved.defaultsVersion : 0;
let defaultsMigrated = false;
let initialCommands: CommandItem[];
if (savedCommands && savedCommands.length) {
  initialCommands = savedCommands.map((c) => ({ ...c })).filter((c) => !isRetiredDefault(c));
  if (savedDefaultsVersion < DEFAULTS_VERSION) {
    initialCommands = initialCommands.filter((c) => c.group === "网络" && c.name !== "测试" && c.name !== "测试指令");
    if (!initialCommands.length) initialCommands = DEFAULT_COMMANDS.map((c) => ({ ...c }));
    defaultsMigrated = true;
  }
  if (!initialCommands.length) {
    initialCommands = DEFAULT_COMMANDS.map((c) => ({ ...c }));
  }
} else {
  initialCommands = DEFAULT_COMMANDS.map((c) => ({ ...c }));
}
const initialGroups: string[] = [];
if (saved && Array.isArray(saved.groups)) {
  saved.groups.forEach((g) => {
    if (typeof g !== "string") return;
    const name = g.trim();
    if (name && !initialGroups.includes(name)) initialGroups.push(name);
  });
}
initialCommands.forEach((c) => {
  const name = (c.group || "").trim() || "未分组";
  c.group = name;
  if (!initialGroups.includes(name)) initialGroups.push(name);
});
if (savedDefaultsVersion < DEFAULTS_VERSION) {
  const kept = Array.from(new Set(initialCommands.map((c) => c.group)));
  initialGroups.length = 0;
  kept.forEach((g) => initialGroups.push(g));
}
if (!initialGroups.length) initialGroups.push("网络");

const state: AppState = {
  cfg: initialCfg,
  commands: initialCommands,
  groups: initialGroups,
  cmdGroup: "全部",
  ports: [],
  scanning: false,
  scanned: false,
  port: "",
  baud: 115200,
  dataBits: 8,
  stopBits: 1,
  parity: "none",
  flow: "none",
  dtr: true,
  rts: true,
  connected: false,
  lastRxAt: 0,
  connError: "",
  entries: [],
  seq: 0,
  view: "text",
  encoding: "auto",
  sendMode: "text",
  eol: "\r\n",
  query: "",
  onlyHits: false,
  triggerArmed: false,
  stick: true,
  unseenBelow: 0,
  showTs: true,
  paused: false,
  pausedNew: 0,
  merge: false,
  expandedGroups: new Set<string>(),
  typeFilter: { rx: true, tx: true, sys: true },
  sendHistory: [],
  histIdx: -1,
  cksum: "none",
  stats: { rx: 0, tx: 0, frames: 0 },
  rxWindow: [],
  txWindow: [],
  loop: { on: false, timer: null, sent: 0, limit: 0, interval: 1000, busy: false },
  file: { on: false, timer: null, name: "", total: 0, sent: 0, chunk: 512, gap: 20, buf: null },
  log: { on: false, name: "", bytes: 0 },
  droppedTotal: 0,
  dropNoticeAt: 0,
  timers: { reconnect: null },
  reconnectLeft: 0,
  editingCmdId: null,
  lastFocus: {}
};

function persist() {
  saveStore({ cfg: state.cfg, commands: state.commands, groups: state.groups, defaultsVersion: DEFAULTS_VERSION });
}

/* ---------- 串口后端 ---------- */
function openConfig() {
  return {
    port: state.port,
    baud: state.baud,
    dataBits: state.dataBits,
    stopBits: state.stopBits,
    parity: state.parity,
    flow: state.flow,
    dtr: state.cfg.dtrInit === "high",
    rts: state.cfg.rtsInit === "high"
  };
}

async function initSerialEvents() {
  if (!isTauri) return;
  try {
    await listen<number[]>("serial-data", (ev) => {
      handleSerialData(new Uint8Array(ev.payload));
    });
    await listen<string>("serial-error", (ev) => {
      if (!state.connected) return;
      onDeviceLost(ev.payload);
    });
  } catch { /* 事件注册失败时保持界面可操作 */ }
}

function visiblePorts() {
  return state.cfg.onlyUsable ? state.ports.filter((p) => p.status === "ok") : state.ports;
}

async function rescan(announce: boolean) {
  if (state.scanning) return;
  state.scanning = true;
  const btn = $<HTMLButtonElement>("btnRescan");
  btn.disabled = true;
  btn.classList.add("is-busy");
  const started = Date.now();
  let scanError = "";
  try {
    const ports = await invoke<{ id: string; desc: string }[]>("list_ports");
    const wait = Math.max(0, 420 - (Date.now() - started));
    if (wait) await new Promise((r) => setTimeout(r, wait));
    state.ports = ports.map((p) => ({ id: p.id, desc: p.desc, status: "ok" as const }));
    state.scanned = true;
    if (!state.connected) state.connError = "";
  } catch (e) {
    if (!state.connected) state.ports = [];
    state.scanned = true;
    scanError = String(e);
  } finally {
    state.scanning = false;
    btn.disabled = false;
    btn.classList.remove("is-busy");
    renderPorts();
    if (scanError) {
      pushSys("扫描串口失败：" + scanError, true);
      if (announce) toast("err", "扫描失败", scanError);
    } else if (announce) {
      const usable = state.ports.filter((p) => p.status === "ok").length;
      if (visiblePorts().length === 0) {
        pushSys("未检测到串口设备，请检查 USB 连接与 CH340 / CP210x 驱动是否安装。", true);
        toast("err", "未检测到串口设备", "请检查驱动");
      } else {
        pushSys("扫描完成 · 发现 " + visiblePorts().length + " 个串口，其中 " + usable + " 个可用");
      }
    }
    syncAll();
  }
}

function renderPorts() {
  const sel = $<HTMLSelectElement>("portSelect");
  const list = visiblePorts();
  const prev = state.port;
  sel.textContent = "";
  if (!state.scanned) {
    const o = document.createElement("option");
    o.value = ""; o.textContent = "尚未扫描 — 点击右侧刷新";
    sel.appendChild(o);
  } else if (list.length === 0) {
    const o = document.createElement("option");
    o.value = ""; o.textContent = "未检测到串口设备，请检查驱动";
    sel.appendChild(o);
  } else {
    list.forEach((p) => {
      const o = document.createElement("option");
      o.value = p.id;
      o.textContent = p.id + (p.desc ? "  ·  " + p.desc : "") + (p.status === "ok" ? "" : "（" + (p.note || "") + "）");
      sel.appendChild(o);
    });
  }
  if (state.connected && prev && !list.some((p) => p.id === prev)) {
    const o = document.createElement("option");
    o.value = prev;
    o.textContent = prev + "（当前连接）";
    sel.appendChild(o);
    sel.value = prev;
  } else if (list.some((p) => p.id === prev)) {
    sel.value = prev;
  } else if (!state.connected) {
    state.port = sel.value || "";
  }
  sel.disabled = state.connected || list.length === 0;
  $<HTMLButtonElement>("btnOpen").disabled = state.scanning || (!state.connected && !state.port);
}

/* ---------- 数据条目 ---------- */
function decodeBytes(bytes: Uint8Array) {
  const mode = state.encoding;
  if (mode === "utf-8") return decUtf8.decode(bytes);
  if (mode === "gb18030") return decGb.decode(bytes);
  try { return decUtf8Strict.decode(bytes); } catch { return decGb.decode(bytes); }
}
function entryText(en: Entry, cache = true) {
  if (en.kind === "sys" || en.kind === "err") return en.text || "";
  if (!en.bytes) return "";
  const enc = state.encoding;
  if (en.decoded === undefined || en.decodedEnc !== enc) {
    const text = decodeBytes(en.bytes).replace(/[\r\n]+$/, "");
    if (!cache) return text;
    en.decoded = text;
    en.decodedEnc = enc;
  }
  return en.decoded;
}
/* 滑出显示窗口后释放解码缓存，翻回时再解码 */
function clearDecoded(start: number, end: number) {
  for (let i = start; i < end; i++) {
    const en = state.entries[i];
    if (en) { en.decoded = undefined; en.decodedEnc = undefined; }
  }
}
function hexRows(bytes: Uint8Array) {
  const rows: { off: string; hex: string }[] = [];
  for (let i = 0; i < bytes.length; i += 16) {
    let s = "";
    for (let j = i; j < Math.min(i + 16, bytes.length); j++) s += (j > i ? " " : "") + hex2(bytes[j]);
    rows.push({ off: pad(i.toString(16).toUpperCase(), 4), hex: s });
  }
  if (!rows.length) rows.push({ off: "0000", hex: "" });
  return rows;
}

function addEntry(en: Entry) {
  noteFrames(1);
  en.id = "e" + (++state.seq);
  en.t = new Date();
  state.entries.push(en);
  noteHit(en);
  enqueueLog(en);
  trimEntries();
  scheduleAppend(en);
}

/* 串口读取按小块返回，这里按换行重组后再成帧，避免一行日志被拆成多条 */
let rxPending = new Uint8Array(0);
let rxFlushTimer: number | null = null;
let opening = false;
let openingRx: Uint8Array[] = [];
let logOpening = false;
let resumeLogAfterReconnect = false;

function beginOpenBuffer() {
  opening = true;
  openingRx = [];
}
function takeOpenBuffer() {
  opening = false;
  const out = openingRx;
  openingRx = [];
  return out;
}
function clearOpenBuffer() {
  opening = false;
  openingRx = [];
}

function cancelRxFlush() {
  if (rxFlushTimer !== null) { window.clearTimeout(rxFlushTimer); rxFlushTimer = null; }
}

function scheduleRxFlush() {
  cancelRxFlush();
  rxFlushTimer = window.setTimeout(() => {
    rxFlushTimer = null;
    flushPendingRx();
  }, 60);
}

function handleSerialData(bytes: Uint8Array) {
  if (!bytes.length) return;
  if (!state.connected) {
    if (opening && openingRx.length < 128) openingRx.push(bytes.slice());
    return;
  }
  state.stats.rx += bytes.length;
  state.rxWindow.push({ t: Date.now(), n: bytes.length });
  state.lastRxAt = Date.now();
  const merged = new Uint8Array(rxPending.length + bytes.length);
  merged.set(rxPending, 0);
  merged.set(bytes, rxPending.length);
  const lines: Uint8Array[] = [];
  let start = 0;
  for (let i = 0; i < merged.length; i++) {
    if (merged[i] === 0x0a) {
      lines.push(merged.slice(start, i + 1));
      start = i + 1;
    }
  }
  rxPending = merged.slice(start);
  if (lines.length) emitRxFrames(lines);
  if (rxPending.length > 4096) flushPendingRx();
  else if (rxPending.length) scheduleRxFlush();
  else cancelRxFlush();
}

function flushPendingRx(force = false) {
  cancelRxFlush();
  if (!rxPending.length) return;
  const tail = rxPending;
  rxPending = new Uint8Array(0);
  if (state.connected || force) emitRxFrames([tail]);
}

function emitRxFrames(frames: Uint8Array[]) {
  for (const bytes of frames) {
    state.stats.frames += 1;
    const en: Entry = { id: "", t: new Date(), kind: "rx", bytes, fno: state.stats.frames };
    addEntry(en);
    checkTrigger(en);
  }
}

function pushSys(text: string, isErr = false) {
  addEntry({ id: "", t: new Date(), kind: isErr ? "err" : "sys", text });
}

const TRIM_MAX_BATCH = 128;
function trimEntries(force = false) {
  if (state.cfg.unlimited) return;
  const max = state.cfg.maxLines;
  const overflow = state.entries.length - max;
  if (overflow <= 0) return;
  const batch = Math.min(TRIM_MAX_BATCH, Math.max(4, Math.floor(max / 16)));
  if (!force && overflow < batch) return;
  const removed = state.entries.splice(0, overflow);
  for (const gone of removed) {
    gone.dropped = true;
    state.expandedGroups.delete(gone.id);
    noteDrop(gone);
  }
  pruneList(0);
  state.droppedTotal += removed.length;
  const now = Date.now();
  if (now - state.dropNoticeAt > 8000) {
    state.dropNoticeAt = now;
    pushSys("显示区已达上限 " + fmtNum(max) + " 行，累计丢弃最早的 " + fmtNum(state.droppedTotal) + " 行（可在设置 › 显示中调整）");
  }
}

/* 无限制模式：数据全留内存，显示区只渲染最近的窗口 */
const WINDOW_LINES = 5000;
const WINDOW_LINES_HIGH = 4000;
const WINDOW_LINES_FAST = 3000;
const WINDOW_PAGE = 1000;
const PAGE_PREFETCH_PX = 600;
const HIGH_RATE_FPS = 200;
const FAST_RATE_FPS = 800;
const HIGH_RATE_FRAME_MS = 33;
const FAST_RATE_FRAME_MS = 66;
const APPEND_QUEUE_MAX = 4000;
let winStart = 0;
let winEnd = 0;
let viewStale = false;
let pageLock = false;
let rateFrames = 0;
let rateMarkAt = Date.now();
let rateFps = 0;
let lastRenderAt = 0;
let throttleTimer: number | null = null;

/* 数据率越高窗口越小、刷新越慢 */
function windowLines() {
  if (rateFps > FAST_RATE_FPS) return WINDOW_LINES_FAST;
  if (rateFps > HIGH_RATE_FPS) return WINDOW_LINES_HIGH;
  return WINDOW_LINES;
}
function frameBudgetMs() {
  return rateFps > FAST_RATE_FPS ? FAST_RATE_FRAME_MS : HIGH_RATE_FRAME_MS;
}

/* 高数据率时把显示刷新压到约 30Hz，数据仍全部保留 */
function noteFrames(n: number) {
  rateFrames += n;
  const now = Date.now();
  const dt = now - rateMarkAt;
  if (dt >= 500) {
    rateFps = rateFrames * 1000 / dt;
    rateFrames = 0;
    rateMarkAt = now;
  }
}

/* ---------- 渲染 ---------- */
function passes(en: Entry) {
  const kind = en.kind === "err" ? "sys" : en.kind;
  if (!state.typeFilter[kind]) return false;
  if (!state.query) return true;
  if (!state.onlyHits) return true;
  return matchesText(en);
}

function fillHighlighted(node: HTMLElement, text: string) {
  const q = state.query;
  if (!q) { node.textContent = text; return; }
  const hay = state.cfg.caseSensitive ? text : text.toLowerCase();
  const needle = state.cfg.caseSensitive ? q : q.toLowerCase();
  let from = 0, at = hay.indexOf(needle, from);
  if (at < 0) { node.textContent = text; return; }
  while (at >= 0) {
    if (at > from) node.appendChild(document.createTextNode(text.slice(from, at)));
    const m = document.createElement("mark");
    m.textContent = text.slice(at, at + needle.length);
    node.appendChild(m);
    from = at + needle.length;
    at = hay.indexOf(needle, from);
  }
  if (from < text.length) node.appendChild(document.createTextNode(text.slice(from)));
}

function makeLine(en: Entry, isFirst: boolean, payloadNode: HTMLElement) {
  const line = document.createElement("div");
  line.className = "line";
  const fno = document.createElement("span");
  fno.className = "fno";
  fno.textContent = isFirst && en.kind === "rx" && en.fno ? String(en.fno) : "";
  const ts = document.createElement("span");
  ts.className = "ts od-nowrap";
  ts.textContent = isFirst ? stamp(en.t) : "";
  const dir = document.createElement("span");
  dir.className = "dir";
  dir.textContent = isFirst ? (en.kind === "rx" ? "RX" : en.kind === "tx" ? "TX" : en.kind === "err" ? "ERR" : "SYS") : "";
  line.appendChild(fno); line.appendChild(ts); line.appendChild(dir); line.appendChild(payloadNode);
  return line;
}

/* 关键词高亮：按规则顺序，先命中先用 */
let hlRules: { color: HighlightColor; needles: string[] }[] = [];
function rebuildHighlightRules() {
  hlRules = state.cfg.highlightOn
    ? state.cfg.highlightRules
      .filter((r) => r.enabled && r.keywords.length)
      .map((r) => ({ color: r.color, needles: r.keywords.map((k) => k.toLowerCase()) }))
    : [];
}
function highlightClassFor(text: string): string {
  if (!hlRules.length) return "";
  const hay = text.toLowerCase();
  for (const rule of hlRules) {
    for (const n of rule.needles) if (keywordHit(hay, n)) return "hl-" + rule.color;
  }
  return "";
}
function isWordCode(c: number) {
  return (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95;
}
/* 英文关键词按整词匹配，避免 ok 命中 token、done 命中 abandoned */
function keywordHit(hay: string, needle: string) {
  const firstWord = isWordCode(needle.charCodeAt(0));
  const lastWord = isWordCode(needle.charCodeAt(needle.length - 1));
  let from = 0;
  while (true) {
    const at = hay.indexOf(needle, from);
    if (at < 0) return false;
    const beforeOk = !firstWord || at === 0 || !isWordCode(hay.charCodeAt(at - 1));
    const afterOk = !lastWord || at + needle.length >= hay.length || !isWordCode(hay.charCodeAt(at + needle.length));
    if (beforeOk && afterOk) return true;
    from = at + 1;
  }
}

function renderEntry(en: Entry) {
  const wrap = document.createElement("div");
  const useHex = state.view === "hex" && en.bytes;
  const text = useHex && !hlRules.length ? "" : entryText(en);
  const hl = hlRules.length ? highlightClassFor(text) : "";
  wrap.className = "entry entry-" + en.kind + (hl ? " " + hl : "") + (en.trigger ? " entry-trigger" : "");
  wrap.dataset.id = en.id;
  if (useHex) {
    hexRows(en.bytes as Uint8Array).forEach((r, i) => {
      const p = document.createElement("span");
      p.className = "payload hexrow";
      const off = document.createElement("span");
      off.className = "hexoff";
      off.textContent = r.off + "  ";
      p.appendChild(off);
      const holder = document.createElement("span");
      fillHighlighted(holder, r.hex);
      p.appendChild(holder);
      wrap.appendChild(makeLine(en, i === 0, p));
    });
  } else {
    const p = document.createElement("span");
    p.className = "payload";
    fillHighlighted(p, text);
    wrap.appendChild(makeLine(en, true, p));
  }
  return wrap;
}

let appendQueue: Entry[] = [];
let appendScheduled = false;
const APPEND_CHUNK = 200;
function scheduleAppend(en: Entry) {
  if (document.hidden) { viewStale = true; return; }
  if (appendQueue.length >= APPEND_QUEUE_MAX) { appendQueue = []; viewStale = true; }
  appendQueue.push(en);
  if (appendScheduled) return;
  appendScheduled = true;
  window.requestAnimationFrame(flushAppend);
}
const MERGE_RENDER_MS = 400;
let mergeLast = 0;
let mergeTimer: number | null = null;
function scheduleMergeRender() {
  const wait = MERGE_RENDER_MS - (Date.now() - mergeLast);
  if (wait <= 0) { mergeLast = Date.now(); renderAll(); return; }
  if (!mergeTimer) {
    mergeTimer = window.setTimeout(() => { mergeTimer = null; mergeLast = Date.now(); renderAll(); }, wait);
  }
}

function flushAppend() {
  appendScheduled = false;
  if (viewStale) { viewStale = false; renderAll(); return; }
  if (state.cfg.unlimited && state.stick && !state.paused && rateFps > HIGH_RATE_FPS && state.entries.length > winEnd) {
    const wait = frameBudgetMs() - (Date.now() - lastRenderAt);
    if (wait > 0) {
      if (throttleTimer === null) {
        throttleTimer = window.setTimeout(() => { throttleTimer = null; flushAppend(); }, wait);
      }
      return;
    }
  }
  lastRenderAt = Date.now();
  const queue = appendQueue; appendQueue = [];
  const fresh = queue.filter((en) => !en.dropped);
  if (state.paused) {
    state.pausedNew += fresh.length;
    $("btnPause").title = "已暂停显示 · 新增 " + state.pausedNew + " 帧（点击恢复）";
    updateHits();
    return;
  }
  if (state.cfg.unlimited) { flushUnlimited(fresh); return; }
  if (state.merge) { scheduleMergeRender(); return; }
  const first = fresh.slice(0, APPEND_CHUNK);
  if (fresh.length > APPEND_CHUNK) {
    appendQueue = fresh.slice(APPEND_CHUNK).concat(appendQueue);
    appendScheduled = true;
    window.requestAnimationFrame(flushAppend);
  }
  const list = $("dataList");
  const frag = document.createDocumentFragment();
  let added = 0;
  first.forEach((en) => { if (passes(en)) { frag.appendChild(renderEntry(en)); added++; } });
  if (added) {
    list.appendChild(frag);
    if (state.stick) {
      const pane = $("dataPane");
      pane.scrollTop = pane.scrollHeight;
      state.unseenBelow = 0;
    } else {
      state.unseenBelow += added;
    }
  }
  updateHits();
  renderJump();
}

/* 无限制模式：窗口跟着最新数据滑动，回看时不再追加新行。
   一帧最多追加 UNLIMITED_APPEND_MAX 行，积压再多也留到下一帧，不再动不动整窗重绘 */
const UNLIMITED_APPEND_MAX = 1000;
function flushUnlimited(fresh: Entry[]) {
  if (!state.stick) {
    let n = 0;
    for (const en of fresh) if (passes(en)) n++;
    state.unseenBelow += n;
    updateHits();
    renderJump();
    return;
  }
  if (state.merge) { scheduleMergeRender(); return; }
  const len = state.entries.length;
  if (winEnd > len) { renderAll(); return; }
  const newEnd = Math.min(len, winEnd + UNLIMITED_APPEND_MAX);
  const newStart = Math.max(0, newEnd - windowLines());
  if (newStart < winStart) { renderAll(); return; }
  const from = Math.max(winEnd, newStart);
  if (newStart > winStart) { clearDecoded(winStart, newStart); pruneList(newStart); }
  const list = $("dataList");
  const frag = document.createDocumentFragment();
  let added = 0;
  for (let i = from; i < newEnd; i++) {
    const en = state.entries[i];
    if (passes(en)) { frag.appendChild(renderEntry(en)); added++; }
  }
  winStart = newStart;
  winEnd = newEnd;
  if (added) {
    list.appendChild(frag);
    const pane = $("dataPane");
    pane.scrollTop = pane.scrollHeight;
    state.unseenBelow = 0;
  }
  updateHits();
  renderJump();
  if (newEnd < len) { appendScheduled = true; window.requestAnimationFrame(flushAppend); }
}

function renderGroup(en: Entry, count: number) {
  const wrap = document.createElement("div");
  const text = entryText(en);
  const hl = highlightClassFor(text);
  wrap.className = "entry entry-rx entry-merged" + (hl ? " " + hl : "") + (en.trigger ? " entry-trigger" : "");
  wrap.dataset.id = en.id;
  wrap.dataset.group = en.id;
  wrap.title = "连续 " + count + " 帧相同，点击展开";
  const p = document.createElement("span");
  p.className = "payload";
  fillHighlighted(p, text);
  const badge = document.createElement("span");
  badge.className = "merge-badge od-nowrap";
  badge.textContent = "×" + count;
  p.appendChild(badge);
  wrap.appendChild(makeLine(en, true, p));
  return wrap;
}

function renderRange(start: number, end: number) {
  const list = $("dataList");
  list.textContent = "";
  const frag = document.createDocumentFragment();
  const vis = state.entries.slice(start, end).filter(passes);
  if (state.merge && state.view === "text") {
    let i = 0;
    while (i < vis.length) {
      const en = vis[i];
      if (en.kind === "rx") {
        const txt = entryText(en);
        let j = i + 1;
        while (j < vis.length && vis[j].kind === "rx" && entryText(vis[j]) === txt) j++;
        const count = j - i;
        if (count > 1 && !state.expandedGroups.has(en.id)) frag.appendChild(renderGroup(en, count));
        else for (let k = i; k < j; k++) frag.appendChild(renderEntry(vis[k]));
        i = j;
      } else { frag.appendChild(renderEntry(en)); i++; }
    }
  } else {
    vis.forEach((en) => frag.appendChild(renderEntry(en)));
  }
  list.appendChild(frag);
  updateHits();
  if (state.stick && !state.paused) { const pane = $("dataPane"); pane.scrollTop = pane.scrollHeight; state.unseenBelow = 0; }
  renderJump();
}

function renderAll() {
  appendQueue = [];
  lastRenderAt = Date.now();
  if (!state.cfg.unlimited) { renderRange(0, state.entries.length); return; }
  const oldStart = winStart;
  const len = state.entries.length;
  if (state.stick || (winEnd === 0 && len > 0)) {
    winEnd = len;
    winStart = Math.max(0, len - windowLines());
  } else {
    winEnd = Math.min(winEnd, len);
    winStart = Math.max(winStart, winEnd - WINDOW_LINES);
    winStart = Math.max(0, Math.min(winStart, winEnd));
  }
  if (winStart > oldStart) clearDecoded(oldStart, winStart);
  renderRange(winStart, winEnd);
}

/* 把 start 之前已不在窗口/内存里的行从 DOM 头部移除 */
function pruneList(start: number) {
  if (state.merge) return;
  const list = $("dataList");
  let firstId = "";
  for (let i = start; i < state.entries.length; i++) {
    if (passes(state.entries[i])) { firstId = state.entries[i].id; break; }
  }
  while (list.firstElementChild) {
    const el = list.firstElementChild as HTMLElement;
    if ((el.dataset.id || "") === firstId) break;
    list.removeChild(el);
  }
}

function pageUp(pane: HTMLElement) {
  if (pageLock || winStart <= 0) return;
  pageLock = true;
  const list = $("dataList");
  const paneTop = pane.getBoundingClientRect().top;
  let anchorId = "";
  let anchorDelta = 0;
  for (const child of Array.from(list.children) as HTMLElement[]) {
    const r = child.getBoundingClientRect();
    if (r.bottom > paneTop) { anchorId = child.dataset.id || ""; anchorDelta = r.top - paneTop; break; }
  }
  const oldTop = pane.scrollTop;
  const oldHeight = pane.scrollHeight;
  const oldStart = winStart;
  const span = winEnd - winStart;
  winStart = Math.max(0, winStart - WINDOW_PAGE);
  winEnd = Math.min(state.entries.length, winStart + span);
  if (state.merge) {
    renderRange(winStart, winEnd);
  } else {
    const frag = document.createDocumentFragment();
    for (let i = winStart; i < oldStart && i < winEnd; i++) {
      const en = state.entries[i];
      if (passes(en)) frag.appendChild(renderEntry(en));
    }
    if (frag.childNodes.length) list.insertBefore(frag, list.firstChild);
    let lastId = "";
    for (let i = winEnd - 1; i >= winStart; i--) {
      if (passes(state.entries[i])) { lastId = state.entries[i].id; break; }
    }
    while (list.lastElementChild && (list.lastElementChild as HTMLElement).dataset.id !== lastId) {
      list.removeChild(list.lastElementChild);
    }
    updateHits();
    renderJump();
  }
  let anchor: HTMLElement | null = null;
  if (anchorId) {
    for (const child of Array.from(list.children) as HTMLElement[]) {
      if (child.dataset.id === anchorId) { anchor = child; break; }
    }
  }
  if (anchor) pane.scrollTop += anchor.getBoundingClientRect().top - paneTop - anchorDelta;
  else pane.scrollTop = oldTop + (pane.scrollHeight - oldHeight);
  window.requestAnimationFrame(() => { pageLock = false; });
}

function setPaused(on: boolean) {
  const hadNew = state.pausedNew;
  state.paused = on;
  $("btnPause").setAttribute("aria-pressed", on ? "true" : "false");
  svgUse("btnPauseIcon")?.setAttribute("href", on ? "#i-play" : "#i-pause");
  state.pausedNew = 0;
  $("btnPause").title = on ? "已暂停显示 · 新增 0 帧（点击恢复）" : "暂停显示（数据仍接收与记录）";
  if (!on && hadNew) renderAll();
  renderJump();
}

function toggleMerge() {
  state.merge = !state.merge;
  state.expandedGroups.clear();
  $("btnMerge").setAttribute("aria-pressed", state.merge ? "true" : "false");
  renderAll();
}

function updateHighlights() {
  const byId = new Map<string, Entry>();
  for (const en of state.entries) byId.set(en.id, en);
  const q = state.query;
  for (const wrap of $$("#dataList .entry")) {
    const el = wrap as HTMLElement;
    const en = byId.get(el.dataset.id || "");
    if (!en) continue;
    const hit = q ? matchesText(en) : false;
    if (state.view === "hex" && en.bytes) {
      const rows = hexRows(en.bytes);
      const nodes = el.querySelectorAll(".hexrow");
      for (let i = 0; i < nodes.length; i++) {
        const holder = nodes[i].lastElementChild as HTMLElement | null;
        if (!holder) continue;
        if (!q && !holder.querySelector("mark")) continue;
        if (q && !hit && !holder.querySelector("mark")) continue;
        fillHighlighted(holder, rows[i]?.hex || "");
      }
    } else {
      const holder = el.querySelector(".payload") as HTMLElement | null;
      if (!holder) continue;
      if (!q && !holder.querySelector("mark")) continue;
      if (q && !hit && !holder.querySelector("mark")) continue;
      fillHighlighted(holder, entryText(en));
    }
  }
}

let hitCount = 0;
let hitKey = "";
let hitScanToken = 0;
let hitScanning = false;
const HIT_SCAN_CHUNK = 2000;
function hitSignature() {
  return state.query + "\u0000" + state.view + "\u0000" + state.encoding + "\u0000" + (state.cfg.caseSensitive ? "1" : "0");
}
function noteHit(en: Entry) {
  if (!state.query || hitKey !== hitSignature()) return;
  if (matchesText(en)) hitCount++;
}
function noteDrop(en: Entry) {
  if (!state.query || hitKey !== hitSignature()) return;
  if (matchesText(en)) hitCount--;
}
function paintHits() {
  const badge = $("hitCount");
  if (!state.query) { badge.hidden = true; return; }
  badge.hidden = false;
  badge.textContent = (hitScanning ? "统计中 · " : "") + Math.max(0, hitCount) + " 条命中";
}
function resetHits() {
  hitCount = 0;
  hitKey = "";
  hitScanning = false;
  hitScanToken++;
}
function startHitScan(key: string) {
  hitKey = key;
  hitCount = 0;
  hitScanning = true;
  const token = ++hitScanToken;
  const list = state.cfg.unlimited ? state.entries : state.entries.slice();
  const end = list.length;
  let i = 0;
  const step = () => {
    if (token !== hitScanToken) return;
    const stop = Math.min(end, i + HIT_SCAN_CHUNK);
    for (; i < stop; i++) if (matchesText(list[i], false)) hitCount++;
    if (i < end) { paintHits(); window.setTimeout(step, 0); }
    else { hitScanning = false; paintHits(); }
  };
  step();
}
let searchTimer: number | null = null;
function cancelSearchTimer() {
  if (searchTimer !== null) { window.clearTimeout(searchTimer); searchTimer = null; }
}
function updateHits() {
  const badge = $("hitCount");
  if (!state.query) { badge.hidden = true; resetHits(); return; }
  const key = hitSignature();
  if (key !== hitKey) startHitScan(key);
  paintHits();
}

function renderJump() {
  const btn = $("btnJump");
  const show = !state.stick && state.unseenBelow > 0 && !state.paused;
  btn.hidden = !show;
  if (show) {
    const label = "回到底部（" + state.unseenBelow + " 条新数据）";
    btn.title = label;
    btn.setAttribute("aria-label", label);
  }
}

/* 无限制模式下攒下的数据明显多于默认上限才在清空前确认；
   限行模式丢的本来就是一个有界的缓冲（最多比上限多出一批），不打扰 */
const CLEAR_CONFIRM_LINES = DEFAULTS.maxLines * 2;
function clearNeedsConfirm() {
  return state.entries.length > (state.cfg.unlimited ? CLEAR_CONFIRM_LINES : state.cfg.maxLines * 1.1);
}
function clearDisplay() {
  const n = state.entries.length;
  state.entries = []; state.droppedTotal = 0;
  state.expandedGroups.clear();
  appendQueue = [];
  resetHits();
  renderAll();
  pushSys("显示区已清空（" + fmtNum(n) + " 行）· 统计数据未清零");
  toast("info", "显示区已清空", fmtNum(n) + " 行");
}

/* ---------- 接收触发：命中搜索内容时暂停一次 ---------- */
function syncTriggerArm() {
  const btn = $<HTMLButtonElement>("btnTriggerArm");
  if (!btn) return;
  btn.disabled = !state.query;
  btn.setAttribute("aria-pressed", state.triggerArmed ? "true" : "false");
  btn.title = state.triggerArmed ? "已启用：命中搜索内容时暂停（点击关闭）" : "命中搜索内容时暂停";
}
function checkTrigger(en: Entry) {
  if (!state.triggerArmed || !state.query || en.kind !== "rx" || !state.typeFilter.rx) return;
  if (!matchesText(en, false)) return;
  state.triggerArmed = false;
  syncTriggerArm();
  en.trigger = true;
  toast("warn", "已触发", "命中「" + state.query + "」，显示已暂停");
  const wasPaused = state.paused;
  state.stick = true;
  state.unseenBelow = 0;
  $("btnScroll").setAttribute("aria-pressed", "true");
  renderAll();
  const pane = $("dataPane");
  pane.scrollTop = pane.scrollHeight;
  if (wasPaused) {
    state.pausedNew = 0;
    $("btnPause").title = "已暂停显示 · 新增 0 帧";
  } else {
    setPaused(true);
  }
}
function matchesText(en: Entry, cache = true) {
  const q = state.query;
  if (!q) return false;
  let hay = state.view === "hex" && en.bytes ? hexRows(en.bytes).map((r) => r.hex).join(" ") : entryText(en, cache);
  if (!state.cfg.caseSensitive) { hay = hay.toLowerCase(); return hay.indexOf(q.toLowerCase()) >= 0; }
  return hay.indexOf(q) >= 0;
}

/* ---------- 连接状态机 ---------- */
async function openPort() {
  if (opening) return;
  if (state.connected) {
    try { await invoke("close_serial"); } catch { /* 已断开 */ }
    setConnected(false);
    pushSys("串口已关闭");
    return;
  }
  cancelReconnect();
  resumeLogAfterReconnect = false;
  const p = state.ports.find((x) => x.id === state.port);
  if (!p) {
    failOpen("端口不存在", "端口 " + (state.port || "(未选择)") + " 不存在，设备可能已被拔出。请刷新串口列表，确认设备仍在列表中后再打开。");
    return;
  }
  beginOpenBuffer();
  try {
    await invoke("open_serial", { config: openConfig() });
  } catch (e) {
    clearOpenBuffer();
    const msg = String(e);
    if (/access is denied|拒绝访问|permission denied|另一个程序/i.test(msg)) {
      failOpen("端口被占用", p.id + " 正被其他程序占用（如另一个串口工具或烧录软件）。请关闭占用该端口的程序后重试。");
    } else {
      failOpen("打开串口失败", msg || "未知错误。请检查设备连接与驱动后重试。");
    }
    return;
  }
  const buffered = takeOpenBuffer();
  state.connError = "";
  setConnected(true);
  for (const chunk of buffered) handleSerialData(chunk);
}

function setConnected(on: boolean) {
  state.connected = on;
  $("btnOpen").classList.toggle("is-open", on);
  $("btnOpenLabel").textContent = on ? "关闭串口" : "打开串口";
  svgUse("btnOpenIcon")?.setAttribute("href", on ? "#i-power-off" : "#i-power");
  $<HTMLSelectElement>("portSelect").disabled = on || visiblePorts().length === 0;
  $<HTMLSelectElement>("baudSelect").disabled = false;
  $("reopenNotice").hidden = true;
  if (on) {
    cancelRxFlush();
    rxPending = new Uint8Array(0);
    state.lastRxAt = 0;
    state.dtr = state.cfg.dtrInit === "high";
    state.rts = state.cfg.rtsInit === "high";
    pushSys("串口已打开 · " + state.port + " · " + state.baud + " bps · " + paramText());
  } else {
    if (opening) clearOpenBuffer();
    flushPendingRx(true);
    stopLoop("串口已关闭");
    stopFile("串口已关闭");
    flushLog("串口关闭");
  }
  syncAll();
}

function paramText() {
  const parity = ({ none: "N", even: "E", odd: "O", mark: "M", space: "S" } as Record<string, string>)[state.parity] || "N";
  const flow = ({ none: "无流控", hardware: "硬件流控", software: "软件流控" } as Record<string, string>)[state.flow] || "无流控";
  return state.dataBits + parity + state.stopBits + " · " + flow;
}

function failOpen(reason: string, detail: string) {
  state.connError = reason;
  pushSys("打开失败：" + detail, true);
  $("failReason").textContent = reason;
  $("failDetail").textContent = detail;
  $("failPort").textContent = (state.port || "未选择串口") + " · " + state.baud + " bps · " + paramText();
  syncAll();
  openDialog($<HTMLDialogElement>("dlgOpenFail"), $("btnOpen"), $("btnFailRetry"));
}

function markDirty() {
  if (!state.connected) return;
  $("reopenNotice").hidden = false;
}

function onDeviceLost(reason: string) {
  if (!state.connected) return;
  const wasLogging = state.log.on;
  state.connError = "设备掉线";
  void invoke("close_serial").catch(() => { /* 已断开 */ });
  setConnected(false);
  pushSys("设备掉线：" + reason + "。循环发送与文件发送已自动停止。", true);
  toast("err", "设备掉线", reason + "，已停止所有发送任务。");
  syncAll();
  if (state.cfg.autoReconnect) {
    resumeLogAfterReconnect = wasLogging;
    pushSys("正在尝试自动重连…");
    scheduleReconnect();
  } else {
    resumeLogAfterReconnect = false;
    pushSys("自动重连已关闭，请手动点击「打开串口」。");
  }
}

function cancelReconnect() {
  if (state.timers.reconnect !== null) {
    window.clearTimeout(state.timers.reconnect);
    state.timers.reconnect = null;
  }
  state.reconnectLeft = 0;
}

function scheduleReconnect() {
  cancelReconnect();
  state.reconnectLeft = 15;
  const tick = async () => {
    state.timers.reconnect = null;
    if (state.connected) return;
    if (!state.cfg.autoReconnect) { resumeLogAfterReconnect = false; return; }
    if (opening) return;
    beginOpenBuffer();
    try {
      await invoke("open_serial", { config: openConfig() });
      const buffered = takeOpenBuffer();
      state.connError = "";
      setConnected(true);
      for (const chunk of buffered) handleSerialData(chunk);
      pushSys("自动重连成功");
      toast("ok", "已自动重连", "");
      if (resumeLogAfterReconnect) { resumeLogAfterReconnect = false; void startLog(); }
      return;
    } catch {
      clearOpenBuffer();
      state.reconnectLeft--;
      if (state.reconnectLeft <= 0) {
        resumeLogAfterReconnect = false;
        pushSys("自动重连失败：设备未重新出现。请检查连接后手动打开串口。", true);
        return;
      }
      state.timers.reconnect = window.setTimeout(() => { void tick(); }, 1200);
    }
  };
  state.timers.reconnect = window.setTimeout(() => { void tick(); }, 1200);
}

/* ---------- 发送 ---------- */
function parseHex(text: string) {
  const clean = text.replace(/0x/gi, "").replace(/[\s,;]+/g, "");
  if (!clean.length) return null;
  if (!/^[0-9a-fA-F]+$/.test(clean)) return null;
  if (clean.length % 2 !== 0) return null;
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.substr(i * 2, 2), 16);
  return out;
}

function crc16(bytes: Uint8Array) {
  let crc = 0xFFFF;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i];
    for (let b = 0; b < 8; b++) crc = (crc & 1) ? ((crc >> 1) ^ 0xA001) : (crc >> 1);
  }
  return [crc & 0xFF, (crc >> 8) & 0xFF];
}

function appendChecksum(bytes: Uint8Array) {
  const mode = state.cksum;
  if (mode === "none" || !bytes.length) return bytes;
  let extra: number[];
  if (mode === "crc16") extra = crc16(bytes);
  else if (mode === "sum") { let s = 0; for (const b of bytes) s = (s + b) & 0xFF; extra = [s]; }
  else { let x = 0; for (const b of bytes) x ^= b; extra = [x & 0xFF]; }
  const out = new Uint8Array(bytes.length + extra.length);
  out.set(bytes, 0); out.set(extra, bytes.length);
  return out;
}

let sendErrTimer: number | null = null;
function sendError(msg: string) {
  const box = $("sendErr");
  if (sendErrTimer) { window.clearTimeout(sendErrTimer); sendErrTimer = null; }
  if (!msg) { box.hidden = true; box.textContent = ""; return; }
  box.hidden = false;
  box.textContent = "";
  box.appendChild(icon("alert", "13px"));
  const s = document.createElement("span");
  s.textContent = msg;
  box.appendChild(s);
  sendErrTimer = window.setTimeout(() => { box.hidden = true; box.textContent = ""; }, 5000);
}

function nudgeEmpty() {
  const cap = document.querySelector(".send-capsule");
  const el = $<HTMLTextAreaElement>("sendInput");
  el.focus();
  if (!cap) return;
  cap.classList.add("is-nudge");
  window.setTimeout(() => cap.classList.remove("is-nudge"), 700);
}

function currentPayload(): Payload {
  const raw = $<HTMLTextAreaElement>("sendInput").value;
  if (state.sendMode === "hex") {
    const parsed = parseHex(raw);
    if (!raw.trim()) return { empty: true };
    if (!parsed) return { err: "HEX 格式不正确：只允许 0-9 / A-F，字节数为偶数，可用空格分隔。" };
    const bytes = appendChecksum(parsed);
    const tail = state.eol ? enc.encode(state.eol) : new Uint8Array(0);
    const all = new Uint8Array(bytes.length + tail.length);
    all.set(bytes, 0); all.set(tail, bytes.length);
    return { bytes: all, preview: raw.trim() };
  }
  if (!raw.length) return { empty: true };
  return { bytes: enc.encode(raw + state.eol), preview: raw };
}

function autoGrowSend() {
  const el = $<HTMLTextAreaElement>("sendInput");
  const base = parseFloat(window.getComputedStyle(el).minHeight) || 44;
  el.style.height = "auto";
  el.style.height = Math.min(180, Math.max(base, el.scrollHeight)) + "px";
}

function pushHistory(text: string) {
  const t = text.trim();
  if (!t) return;
  if (state.sendHistory[state.sendHistory.length - 1] !== t) {
    state.sendHistory.push(t);
    if (state.sendHistory.length > 50) state.sendHistory.shift();
  }
  state.histIdx = state.sendHistory.length;
}
function recallHistory(dir: number) {
  const el = $<HTMLTextAreaElement>("sendInput");
  const n = state.sendHistory.length;
  if (!n) return;
  if (dir < 0) state.histIdx = Math.max(0, state.histIdx - 1);
  else state.histIdx = Math.min(n, state.histIdx + 1);
  el.value = state.histIdx >= n ? "" : state.sendHistory[state.histIdx];
  autoGrowSend();
  el.setSelectionRange(el.value.length, el.value.length);
}

/* 写串口前先等驱动发送缓冲排空：发送节奏自动跟随口速，
   低波特率上不会因为缓冲写满而超时失败（serialport 的写超时只有 40ms） */
const TX_STALL_MS = 3000;
async function waitTxDrain(alive: () => boolean): Promise<"ok" | "closed" | "stalled"> {
  let lastPending = -1;
  let stallSince = Date.now();
  for (;;) {
    if (!alive()) return "closed";
    let pending: number;
    try { pending = await invoke<number>("tx_pending"); } catch { return "closed"; }
    if (!pending) return "ok";
    /* 一直有字节在往外发就不算卡住；流控被对端拉住时及时报错，而不是无限等 */
    if (pending !== lastPending) { lastPending = pending; stallSince = Date.now(); }
    else if (Date.now() - stallSince > TX_STALL_MS) return "stalled";
    /* 8N1 每字节 10 位：按剩余数据的发送时间决定多久后再查 */
    await new Promise((r) => window.setTimeout(r, clamp(pending * 10000 / state.baud - 2, 3, 60)));
  }
}
function reportTxStalled() {
  pushSys("发送失败：串口发送缓冲 " + (TX_STALL_MS / 1000) + " 秒内没有排空，请检查硬件流控或对端设备。", true);
  toast("err", "发送失败", "串口发送缓冲没有排空。");
}

async function doSend(fromLoop: boolean, fixed?: Payload): Promise<boolean> {
  if (!state.connected) { toast("warn", "串口未连接", ""); return false; }
  const p = fixed || currentPayload();
  if (p.empty) { if (!fromLoop) nudgeEmpty(); return false; }
  if (p.err) { sendError(p.err); return false; }
  sendError("");
  const drain = await waitTxDrain(() => state.connected && (!fromLoop || state.loop.on));
  if (drain === "closed") return false;
  if (drain === "stalled") { reportTxStalled(); return false; }
  try {
    await invoke("write_data", { bytes: Array.from(p.bytes as Uint8Array) });
    const len = (p.bytes as Uint8Array).length;
    state.stats.tx += len;
    state.txWindow.push({ t: Date.now(), n: len });
    addEntry({ id: "", t: new Date(), kind: "tx", bytes: p.bytes as Uint8Array });
    if (!fromLoop) pushHistory($<HTMLTextAreaElement>("sendInput").value);
    return true;
  } catch {
    pushSys("发送失败：写入串口时发生错误。", true);
    toast("err", "发送失败", "写入串口时发生错误，请检查连接。");
    return false;
  }
}

function startLoop() {
  const interval = clamp(parseInt($<HTMLInputElement>("loopInterval").value, 10) || 1000, 20, 600000);
  const limit = Math.max(0, parseInt($<HTMLInputElement>("loopCount").value, 10) || 0);
  $<HTMLInputElement>("loopInterval").value = String(interval);
  $<HTMLInputElement>("loopCount").value = String(limit);
  const p = currentPayload();
  if (p.empty) { nudgeEmpty(); return; }
  if (p.err) { sendError(p.err); return; }
  const payload = p;
  state.loop.on = true; state.loop.sent = 0; state.loop.limit = limit; state.loop.interval = interval;
  $<HTMLInputElement>("loopInterval").disabled = true;
  $<HTMLInputElement>("loopCount").disabled = true;
  $("btnLoopLabel").textContent = "停止循环";
  $("btnLoop").classList.add("btn-danger");
  $("btnLoop").classList.remove("btn-outline");
  pushSys("循环发送已开始 · 间隔 " + interval + " ms" + (limit ? " · 限 " + limit + " 次" : " · 不限次数"));
  const tick = async () => {
    if (!state.loop.on || state.loop.busy) return;
    if (!state.connected) { stopLoop("串口已断开"); return; }
    state.loop.busy = true;
    let ok = false;
    try { ok = await doSend(true, payload); } finally { state.loop.busy = false; }
    if (!state.loop.on) return;
    if (ok) {
      state.loop.sent++;
      renderLoop();
      if (state.loop.limit && state.loop.sent >= state.loop.limit) { stopLoop("已完成设定次数"); }
    } else { stopLoop("发送失败"); }
  };
  void tick();
  if (state.loop.on) state.loop.timer = window.setInterval(() => { void tick(); }, interval);
  syncAll();
}

function stopLoop(reason: string) {
  if (!state.loop.on) { renderLoop(); return; }
  state.loop.on = false;
  if (state.loop.timer) { window.clearInterval(state.loop.timer); state.loop.timer = null; }
  $<HTMLInputElement>("loopInterval").disabled = !state.connected;
  $<HTMLInputElement>("loopCount").disabled = !state.connected;
  $("btnLoopLabel").textContent = "循环发送";
  $("btnLoop").classList.remove("btn-danger");
  $("btnLoop").classList.add("btn-outline");
  if (reason) {
    pushSys("循环发送已停止（" + reason + "）· 共发送 " + state.loop.sent + " 次");
    toast("info", "循环发送已停止", reason + "，共发送 " + state.loop.sent + " 次。");
  }
  renderLoop();
  syncAll();
}

function renderLoop() {
  const el = $("loopProgress");
  if (state.loop.on) {
    el.textContent = state.loop.sent + (state.loop.limit ? " / " + state.loop.limit : "") + " 次";
    el.classList.add("is-live");
  } else {
    el.textContent = "—";
    el.classList.remove("is-live");
  }
}

/* ---------- 文件发送 ---------- */
function startFileSend() {
  const f = state.file;
  if (f.on) return;
  if (!f.buf || !f.buf.length) { $("fileErr").hidden = false; $("fileErr").textContent = "请先选择文件，或载入示例固件片段。"; return; }
  if (!state.connected) { $("fileErr").hidden = false; $("fileErr").textContent = "串口未连接，无法发送文件。"; return; }
  $("fileErr").hidden = true;
  f.chunk = parseInt($<HTMLSelectElement>("fileChunk").value, 10) || 512;
  const gapRaw = parseInt($<HTMLInputElement>("fileGap").value, 10);
  f.gap = Number.isNaN(gapRaw) ? 20 : clamp(gapRaw, 0, 2000);
  f.on = true; f.sent = 0;
  closeDialog($<HTMLDialogElement>("dlgFile"));
  $("fileBar").hidden = false;
  $("fileName").textContent = f.name;
  pushSys("开始发送文件 " + f.name + " · " + fmtBytes(f.total) + " · 块 " + f.chunk + " B · 间隔 " + f.gap + " ms");
  const step = async () => {
    if (!f.on) return;
    if (!state.connected) { stopFile("串口已断开"); return; }
    const drain = await waitTxDrain(() => f.on && state.connected);
    if (!f.on) return;
    if (!state.connected) { stopFile("串口已断开"); return; }
    if (drain === "stalled") { stopFile("写入串口失败"); return; }
    const end = Math.min(f.sent + f.chunk, f.total);
    const slice = (f.buf as Uint8Array).slice(f.sent, end);
    try {
      await invoke("write_data", { bytes: Array.from(slice) });
    } catch {
      if (f.on) stopFile("写入串口失败");
      return;
    }
    if (!f.on) return;
    f.sent = end;
    state.stats.tx += slice.length;
    state.txWindow.push({ t: Date.now(), n: slice.length });
    renderFile();
    if (f.sent >= f.total) {
      f.on = false;
      $("fileBar").hidden = true;
      pushSys("文件发送完成 · " + f.name + " · " + fmtBytes(f.total));
      toast("ok", "文件发送完成", f.name + " 共 " + fmtBytes(f.total) + " 已写入串口。");
      syncAll();
      return;
    }
    f.timer = window.setTimeout(() => { void step(); }, f.gap);
  };
  void step();
  syncAll();
}

function stopFile(reason: string) {
  const f = state.file;
  if (!f.on) return;
  f.on = false;
  if (f.timer) { window.clearTimeout(f.timer); f.timer = null; }
  $("fileBar").hidden = true;
  pushSys("文件发送已中止（" + reason + "）· 已发送 " + fmtBytes(f.sent) + " / " + fmtBytes(f.total), true);
  toast("warn", "文件发送已中止", reason + "，已发送 " + fmtBytes(f.sent) + "。");
  syncAll();
}

function renderFile() {
  const f = state.file;
  const pct = f.total ? Math.round((f.sent / f.total) * 100) : 0;
  $("fileProgress").style.width = pct + "%";
  $("filePct").textContent = pct + "% · " + fmtBytes(f.sent) + " / " + fmtBytes(f.total);
}

/* ---------- 日志 ---------- */
function joinPath(dir: string, name: string) {
  const d = dir.replace(/[\\/]+$/, "");
  return (d ? d + "\\" : "") + name;
}
function logFileName() {
  const port = state.port || "COMx";
  const ts = fileStamp(new Date());
  const fmt = state.cfg.logNameFmt;
  const base = fmt === "time_port" ? ts + "_" + port
    : fmt === "time" ? ts
    : fmt === "port" ? port
    : port + "_" + ts;
  return base + ".log";
}
async function startLog() {
  if (state.log.on || logOpening) return;
  logOpening = true;
  syncLog();
  try {
    const dir = effectiveLogDir();
    if (!dir) {
      pushSys("日志写入失败：保存目录为空，请在设置 › 日志中指定目录。", true);
      toast("err", "日志写入失败", "保存目录为空。");
      return;
    }
    const name = logFileName();
    const path = joinPath(dir, name);
    await closeLogFile();
    try {
      await invoke("log_open", { path });
    } catch (e) {
      pushSys("日志写入失败：" + String(e), true);
      toast("err", "日志写入失败", String(e));
      return;
    }
    pendingLogLines = [];
    state.log.on = true;
    state.log.name = name;
    state.log.bytes = 0;
    pushSys("实时日志已开启 · " + path);
    syncAll();
  } finally {
    logOpening = false;
    syncLog();
  }
}

/* 实时保存 = 显示区镜像：按类型开关、时间戳开关与文本/HEX 视图写入 */
let pendingLogLines: string[] = [];
let logFlushTimer: number | null = null;
let logChain: Promise<unknown> = Promise.resolve();
let logBusy = false;
const LOG_QUEUE_MAX = 50000;

function failLog(msg: string) {
  const name = state.log.name;
  state.log.on = false;
  pendingLogLines = [];
  if (logFlushTimer !== null) { window.clearTimeout(logFlushTimer); logFlushTimer = null; }
  void invoke("log_close").catch(() => { /* 已关闭 */ });
  pushSys("日志写入失败：" + msg + "，请检查保存目录。", true);
  toast("err", "日志写入失败", name);
  syncAll();
}

function logLine(en: Entry) {
  const tag = en.kind === "rx" ? "RX" : en.kind === "tx" ? "TX" : en.kind === "err" ? "ERR" : "SYS";
  const head = (state.showTs ? stamp(en.t) + " " : "") + tag + " ";
  if (state.view === "hex" && en.bytes) {
    const indent = " ".repeat(head.length);
    return hexRows(en.bytes).map((r, i) => (i === 0 ? head : indent) + r.off + "  " + r.hex).join("\n");
  }
  return head + entryText(en, false);
}

function enqueueLog(en: Entry) {
  if (!state.log.on) return;
  const cat = en.kind === "err" ? "sys" : en.kind;
  if (!state.typeFilter[cat]) return;
  if (pendingLogLines.length >= LOG_QUEUE_MAX) { failLog("写入排队超过 " + fmtNum(LOG_QUEUE_MAX) + " 行"); return; }
  pendingLogLines.push(logLine(en));
  if (logFlushTimer === null) {
    logFlushTimer = window.setTimeout(() => { logFlushTimer = null; flushLogQueue(); }, 40);
  }
}

function flushLogQueue() {
  if (logFlushTimer !== null) { window.clearTimeout(logFlushTimer); logFlushTimer = null; }
  if (logBusy || !pendingLogLines.length) return;
  const text = pendingLogLines.join("\n") + "\n";
  pendingLogLines = [];
  writeLogText(text);
}

function writeLogText(text: string) {
  if (!state.log.on) return;
  state.log.bytes += enc.encode(text).length;
  logBusy = true;
  logChain = logChain
    .catch(() => undefined)
    .then(() => invoke("log_write", { text }))
    .then(() => {
      logBusy = false;
      if (state.log.on && pendingLogLines.length) flushLogQueue();
    })
    .catch((e) => {
      logBusy = false;
      if (!state.log.on) return;
      failLog(String(e));
    });
}

async function closeLogFile() {
  if (logFlushTimer !== null) { window.clearTimeout(logFlushTimer); logFlushTimer = null; }
  try { await logChain; } catch { /* 忽略 */ }
  logBusy = false;
  if (pendingLogLines.length) {
    const text = pendingLogLines.join("\n") + "\n";
    pendingLogLines = [];
    state.log.bytes += enc.encode(text).length;
    try { await invoke("log_write", { text }); } catch { /* 忽略 */ }
  }
  logChain = Promise.resolve();
  try { await invoke("log_close"); } catch { /* 已关闭 */ }
}

function flushLog(reason: string) {
  if (!state.log.on) return;
  flushLogQueue();
  const n = state.log.bytes, name = state.log.name;
  state.log.on = false;
  void closeLogFile().then(() => {
    pushSys("日志已完整写入并关闭（" + reason + "）· " + name + " · " + fmtBytes(n));
    syncAll();
  });
}
function stopLog() { flushLog("手动关闭"); }

/* ---------- 文件对话框 / 保存 ---------- */
async function pickOpenText(title: string, filterName: string, extensions: string[]): Promise<{ path: string; text: string } | null> {
  const path = await invoke<string | null>("pick_open_file", { title, filterName, extensions });
  if (!path) return null;
  const text = await invoke<string>("read_text_file", { path });
  return { path, text };
}
async function saveTextAs(defaultName: string, content: string, title: string, filterName: string, extensions: string[]): Promise<string | null> {
  const path = await invoke<string | null>("pick_save_file", { title, defaultName, filterName, extensions });
  if (!path) return null;
  await invoke("write_text_file", { path, content });
  return path;
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* 回退到 execCommand */ }
  return legacyCopy(text);
}
function legacyCopy(text: string) {
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed"; ta.style.opacity = "0";
    document.body.appendChild(ta); ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch { return false; }
}
/* 显示区是 flex 行，浏览器原生复制会在 时间戳 / RX / 正文 之间插换行；选中复制时按行重新拼回一行 */
function selectionCopyText(): string | null {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
  const pane = $("dataPane");
  const range = sel.getRangeAt(0);
  if (!pane.contains(range.commonAncestorContainer)) return null;
  const frag = range.cloneContents();
  const lines = frag.querySelectorAll(".line");
  const noTs = pane.classList.contains("pane-nots");
  const noFno = pane.classList.contains("pane-nofno");
  const lineText = (children: ArrayLike<Element>) => {
    const parts: string[] = [];
    for (const child of Array.from(children)) {
      if (noFno && child.classList.contains("fno")) continue;
      if (noTs && child.classList.contains("ts")) continue;
      let text = "";
      if (child.classList.contains("payload")) {
        const badge = child.querySelector(".merge-badge");
        if (badge) {
          const copy = child.cloneNode(true) as HTMLElement;
          copy.querySelector(".merge-badge")?.remove();
          text = (copy.textContent || "").replace(/\s+$/, "") + " " + (badge.textContent || "");
        } else {
          text = (child.textContent || "").replace(/\s+$/, "");
        }
      } else {
        text = (child.textContent || "").trim();
      }
      if (text) parts.push(text);
    }
    return parts.join(" ");
  };
  if (lines.length) {
    const out: string[] = [];
    for (const line of Array.from(lines)) {
      const text = lineText(line.children);
      if (text) out.push(text);
    }
    return out.length ? out.join("\n") : null;
  }
  const cols = Array.from(frag.children).filter((el) =>
    el.classList.contains("fno") || el.classList.contains("ts") || el.classList.contains("dir") || el.classList.contains("payload")
  );
  if (cols.length < 2) return null;
  return lineText(cols) || null;
}

let exporting = false;
function viewRange() {
  const len = state.entries.length;
  let from = 0;
  let to = len;
  if (state.cfg.unlimited) {
    from = Math.min(winStart, len);
    to = Math.min(winEnd, len);
    if (to <= from) {
      to = len;
      from = Math.max(0, len - windowLines());
    }
  }
  return { from, to };
}
function buildViewText(): { text: string; count: number } {
  const { from, to } = viewRange();
  const parts: string[] = [];
  let count = 0;
  for (let i = from; i < to; i++) {
    const en = state.entries[i];
    if (!passes(en)) continue;
    count++;
    parts.push(logLine(en));
  }
  return { text: parts.length ? parts.join("\n") + "\n" : "", count };
}
async function saveViewStream(path: string) {
  const { from, to } = viewRange();
  const list = state.entries.slice(from, to);
  await invoke("export_open", { path });
  try {
    let buf: string[] = [];
    let i = 0;
    const end = list.length;
    while (i < end) {
      const stop = Math.min(end, i + 2000);
      for (; i < stop; i++) {
        const en = list[i];
        if (passes(en)) buf.push(logLine(en));
      }
      if (buf.length) {
        await invoke("export_write", { text: buf.join("\n") + "\n" });
        buf = [];
      }
      if (i < end) await new Promise((r) => setTimeout(r, 0));
    }
  } catch (e) {
    await invoke("export_close").catch(() => undefined);
    throw e;
  }
  await invoke("export_close");
}

/* ---------- 提示 ---------- */
let flashTimer: number | null = null;
function toast(kind: string, title: string, desc: string) {
  const el = $("flash");
  if (!el) return;
  el.hidden = false;
  el.dataset.kind = kind;
  el.textContent = desc ? title + " · " + desc : title;
  el.title = el.textContent;
  el.setAttribute("role", kind === "err" ? "alert" : "status");
  if (flashTimer) window.clearTimeout(flashTimer);
  flashTimer = window.setTimeout(() => { el.hidden = true; el.textContent = ""; }, kind === "err" || kind === "warn" ? 6000 : 2600);
}

/* ---------- 弹层 ---------- */
function openDialog(dlg: HTMLDialogElement | null, trigger?: HTMLElement | null, focusTarget?: HTMLElement | null) {
  if (!dlg || dlg.open) return;
  state.lastFocus[dlg.id] = trigger || (document.activeElement as HTMLElement);
  dlg.showModal();
  const target = focusTarget || dlg.querySelector<HTMLElement>("input:not([type=hidden]), select, textarea, button");
  if (target) window.setTimeout(() => target.focus(), 30);
}
function closeDialog(dlg: HTMLDialogElement | null) {
  if (!dlg || !dlg.open) return;
  dlg.close();
}
function bindDialog(dlg: HTMLDialogElement | null) {
  if (!dlg) return;
  dlg.addEventListener("close", () => {
    const back = state.lastFocus[dlg.id];
    if (back && document.contains(back) && !(back as HTMLButtonElement).disabled) back.focus();
    else if (dlg.id === "dlgGroupRename" || dlg.id === "dlgGroupDel") $("btnGroupAdd").focus();
    else $("btnOpen").focus();
  });
  dlg.addEventListener("click", (ev) => { if (ev.target === dlg) closeDialog(dlg); });
}

/* 危险操作共用同一个确认弹层：标题和确认按钮按场景改写，不另加界面 */
let confirmAction: (() => void) | null = null;
function confirmDanger(title: string, button: string, trigger: HTMLElement | null, action: () => void) {
  confirmAction = action;
  $("resetTitle").textContent = title;
  $("btnResetConfirm").textContent = button;
  openDialog($<HTMLDialogElement>("dlgResetAll"), trigger, $("btnResetConfirm"));
}

/* ---------- 快捷指令 ---------- */
let groupDialogMode: "add" | "rename" | null = null;

function eolLabel(e: string) { return e === "\r\n" ? "\\r\\n" : e === "\n" ? "\\n" : e === "\r" ? "\\r" : "无"; }

async function runCommand(id: string) {
  const c = state.commands.find((x) => x.id === id);
  if (!c) return;
  if (!state.connected) { toast("warn", "串口未连接", ""); return; }
  if (c.kind === "action") {
    try {
      await invoke("set_signals", { dtr: false, rts: true });
      state.dtr = false; state.rts = true; syncSignals();
      pushSys("进入下载模式：拉低 DTR、脉冲 RTS（IO0 = 0，EN 复位）");
      window.setTimeout(() => {
        void invoke("set_signals", { dtr: null, rts: false }).then(() => {
          state.rts = false; syncSignals();
        }).catch(() => { /* 设备可能已重新枚举 */ });
      }, 120);
    } catch (e) {
      toast("err", "动作失败", String(e));
    }
    return;
  }
  const tail = enc.encode(c.eol);
  const body = c.kind === "hex" ? parseHex(c.content) : enc.encode(c.content);
  if (!body) { toast("err", "发送失败", "指令的 HEX 内容格式不正确"); return; }
  const all = new Uint8Array(body.length + tail.length);
  all.set(body, 0); all.set(tail, body.length);
  const drain = await waitTxDrain(() => state.connected);
  if (drain === "closed") return;
  if (drain === "stalled") { reportTxStalled(); return; }
  try {
    await invoke("write_data", { bytes: Array.from(all) });
    state.stats.tx += all.length;
    state.txWindow.push({ t: Date.now(), n: all.length });
    addEntry({ id: "", t: new Date(), kind: "tx", bytes: all });
    syncAll();
  } catch (e) {
    toast("err", "发送失败", String(e));
  }
}

function appendCmdRow(box: HTMLElement, c: CommandItem) {
  const row = document.createElement("div");
  row.className = "cmd-item";
  const meta = document.createElement("div");
  meta.className = "cmd-meta";
  const n = document.createElement("span"); n.className = "cmd-name"; n.textContent = c.name;
  const b = document.createElement("span"); b.className = "cmd-body od-truncate"; b.textContent = c.kind === "action" ? "（DTR / RTS 时序动作）" : c.content;
  const tags = document.createElement("span"); tags.className = "cmd-tags";
  [c.kind === "hex" ? "HEX" : c.kind === "action" ? "动作" : "文本", "结束符 " + eolLabel(c.eol)].forEach((tx) => {
    const t = document.createElement("span"); t.className = "tag"; t.textContent = tx; tags.appendChild(t);
  });
  meta.appendChild(n); meta.appendChild(b); meta.appendChild(tags);
  const acts = document.createElement("div");
  acts.className = "cmd-actions";
  const edit = document.createElement("button");
  edit.type = "button"; edit.className = "btn btn-ghost btn-icon btn-sm"; edit.dataset.edit = c.id;
  edit.setAttribute("aria-label", "编辑指令 " + c.name); edit.title = "编辑";
  edit.appendChild(icon("edit"));
  const del = document.createElement("button");
  del.type = "button"; del.className = "btn btn-ghost btn-icon btn-sm"; del.dataset.del = c.id;
  del.setAttribute("aria-label", "删除指令 " + c.name); del.title = "删除";
  del.appendChild(icon("trash"));
  const run = document.createElement("button");
  run.type = "button"; run.className = "btn btn-outline btn-xs"; run.dataset.run = c.id;
  run.disabled = !state.connected;
  run.title = state.connected ? "立即发送这条指令" : "串口未连接";
  run.textContent = "发送";
  acts.appendChild(run); acts.appendChild(edit); acts.appendChild(del);
  row.appendChild(meta); row.appendChild(acts);
  box.appendChild(row);
}

function cmdGroups() {
  const list = state.groups.slice();
  state.commands.forEach((c) => { if (!list.includes(c.group)) list.push(c.group); });
  return list;
}

function renderCmdGroups() {
  if (state.cmdGroup !== "全部" && !cmdGroups().includes(state.cmdGroup)) state.cmdGroup = "全部";
  const nav = $("cmdGroupNav");
  nav.textContent = "";
  ["全部"].concat(cmdGroups()).forEach((g) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "cmd-nav-item" + (g === state.cmdGroup ? " is-active" : "");
    b.dataset.group = g;
    const n = document.createElement("span");
    n.className = "od-truncate";
    n.textContent = g;
    const cnt = document.createElement("span");
    cnt.className = "cmd-nav-count";
    cnt.textContent = String(g === "全部" ? state.commands.length : state.commands.filter((c) => c.group === g).length);
    b.appendChild(n);
    b.appendChild(cnt);
    nav.appendChild(b);
  });
}

function setCmdGroup(g: string) {
  state.cmdGroup = g === "全部" || cmdGroups().includes(g) ? g : "全部";
  renderCmdGroups();
  renderCmdList();
}

function renderCmdList() {
  const box = $("cmdList");
  box.textContent = "";
  if (state.cmdGroup !== "全部" && !cmdGroups().includes(state.cmdGroup)) state.cmdGroup = "全部";
  const g = state.cmdGroup;
  const list = g === "全部" ? state.commands : state.commands.filter((c) => c.group === g);
  if (!state.commands.length) {
    const p = document.createElement("p");
    p.className = "helper";
    p.textContent = "还没有快捷指令。点击「新增指令」创建第一条。";
    box.appendChild(p);
    return;
  }
  if (!list.length) {
    const p = document.createElement("p");
    p.className = "helper";
    p.textContent = "该分组下还没有指令。";
    box.appendChild(p);
    return;
  }
  let lastGroup: string | null = null;
  const order = cmdGroups();
  const ordered = list.slice().sort((a, b) => a.group === b.group ? 0 : order.indexOf(a.group) - order.indexOf(b.group));
  ordered.forEach((c) => {
    if (c.group !== lastGroup) {
      lastGroup = c.group;
      const h = document.createElement("span");
      h.className = "cmd-group-title";
      h.textContent = c.group;
      box.appendChild(h);
    }
    appendCmdRow(box, c);
  });
}

function openGroupDialog(mode: "add" | "rename") {
  groupDialogMode = mode;
  $("groupErr").hidden = true;
  $("grTitle").textContent = mode === "add" ? "新建分组" : "重命名分组";
  $<HTMLInputElement>("groupNameInput").value = mode === "rename" ? state.cmdGroup : "";
  openDialog($<HTMLDialogElement>("dlgGroupRename"), $("btnGroupAdd"), $<HTMLInputElement>("groupNameInput"));
}

function saveGroupDialog() {
  const name = $<HTMLInputElement>("groupNameInput").value.trim();
  const err = $("groupErr");
  const fail = (m: string) => { err.hidden = false; err.textContent = m; };
  if (!name) return fail("请填写分组名称。");
  if (name.length > 12) return fail("分组名称请控制在 12 字以内。");
  if (groupDialogMode === "add") {
    if (name === "全部" || cmdGroups().includes(name)) return fail("该分组已存在。");
    state.groups.push(name);
    state.cmdGroup = name;
  } else {
    const old = state.cmdGroup;
    if (name !== old && (name === "全部" || cmdGroups().includes(name))) return fail("该分组已存在。");
    state.commands.forEach((c) => { if (c.group === old) c.group = name; });
    const gi = state.groups.indexOf(old);
    if (gi >= 0) state.groups[gi] = name;
    state.cmdGroup = name;
  }
  persist();
  const wasAdd = groupDialogMode === "add";
  groupDialogMode = null;
  closeDialog($<HTMLDialogElement>("dlgGroupRename"));
  renderCmdGroups();
  renderCmdList();
  toast("ok", wasAdd ? "分组已添加" : "分组已重命名", name);
}

function deleteCmdGroup() {
  const g = state.cmdGroup;
  if (g === "全部") return;
  const n = state.commands.filter((c) => c.group === g).length;
  const others = cmdGroups().filter((x) => x !== g && x !== "全部");
  const target = g === "未分组" ? (others[0] || "未分组") : "未分组";
  state.commands.forEach((c) => { if (c.group === g) c.group = target; });
  state.groups = state.groups.filter((x) => x !== g);
  state.cmdGroup = "全部";
  persist();
  renderCmdGroups();
  renderCmdList();
  toast("info", "分组已删除", n ? n + " 条指令移入「" + target + "」" : g);
}

function hideGroupMenu() {
  $("groupMenu").hidden = true;
}

function showCmdEditor(open: boolean) {
  $("cmdEditor").hidden = !open;
  $("cmdList").hidden = open;
}

function renderCmdGroupSelect(preferred?: string) {
  const sel = $<HTMLSelectElement>("cmdGroupSelect");
  const list = cmdGroups();
  if (!list.includes("未分组")) list.push("未分组");
  sel.textContent = "";
  list.forEach((g) => {
    const o = document.createElement("option");
    o.value = g;
    o.textContent = g;
    sel.appendChild(o);
  });
  sel.value = preferred && list.includes(preferred) ? preferred : list[0];
}

function openCmdEditor(id?: string | null) {
  state.editingCmdId = id || null;
  const c = id ? state.commands.find((x) => x.id === id) : null;
  $("cmdEditorTitle").textContent = c ? "编辑指令" : "新增指令";
  $<HTMLInputElement>("cmdName").value = c ? c.name : "";
  const filter = state.cmdGroup;
  renderCmdGroupSelect(c ? c.group : (filter !== "全部" ? filter : undefined));
  $<HTMLTextAreaElement>("cmdContent").value = c ? c.content : "";
  $<HTMLSelectElement>("cmdKind").value = c ? c.kind : "text";
  $<HTMLSelectElement>("cmdEol").value = c ? c.eol : "\r\n";
  $("cmdErr").hidden = true;
  showCmdEditor(true);
  $<HTMLInputElement>("cmdName").focus();
}

function saveCmd() {
  const name = $<HTMLInputElement>("cmdName").value.trim();
  const group = $<HTMLSelectElement>("cmdGroupSelect").value || "未分组";
  const kind = $<HTMLSelectElement>("cmdKind").value as CommandItem["kind"];
  const content = $<HTMLTextAreaElement>("cmdContent").value.trim();
  const eol = $<HTMLSelectElement>("cmdEol").value;
  const err = $("cmdErr");
  const fail = (m: string) => { err.hidden = false; err.textContent = m; };
  if (!name) return fail("请填写指令名称。");
  if (name.length > 8) return fail("指令名称请控制在 8 个字以内，便于在指令条上一眼读完。");
  if (kind !== "action" && !content) return fail("请填写指令内容。");
  if (kind === "hex" && !parseHex(content)) return fail("HEX 格式不正确：只允许 0-9 / A-F，字节数为偶数。");
  err.hidden = true;
  if (state.editingCmdId) {
    const c = state.commands.find((x) => x.id === state.editingCmdId);
    if (c) Object.assign(c, { name, group, kind, content, eol });
  } else {
    state.commands.push({ id: "c" + Date.now(), name, group, kind, content, eol });
  }
  state.editingCmdId = null;
  showCmdEditor(false);
  persist();
  renderCmdGroups();
  renderCmdList();
  toast("ok", "指令已保存", name);
}

async function exportCommands() {
  try {
    const path = await saveTextAs("opencom-commands.json", JSON.stringify({ schema: "opencom.commands/v1", groups: state.groups, commands: state.commands }, null, 2), "导出快捷指令", "JSON 文件", ["json"]);
    if (!path) return;
    toast("ok", "指令已导出", "opencom-commands.json（" + state.commands.length + " 条）");
  } catch (e) {
    toast("err", "导出失败", String(e));
  }
}

async function importCommands() {
  try {
    const picked = await pickOpenText("导入快捷指令", "JSON 文件", ["json"]);
    if (!picked) return;
    const data = JSON.parse(picked.text) as unknown;
    const obj = data && typeof data === "object" && !Array.isArray(data) ? data as { commands?: unknown; groups?: unknown } : null;
    const arr = Array.isArray(data) ? data : obj?.commands;
    if (!Array.isArray(arr)) throw new Error("bad");
    const clean: CommandItem[] = [];
    (arr as unknown[]).forEach((item, i) => {
      if (!item || typeof item !== "object") return;
      const c = item as Record<string, unknown>;
      if (typeof c.name !== "string" || c.content === undefined) return;
      const name = c.name.trim().slice(0, 8);
      if (!name) return;
      const kind: CommandItem["kind"] = c.kind === "hex" ? "hex" : c.kind === "action" ? "action" : "text";
      const content = String(c.content);
      if (kind === "hex" && !parseHex(content)) return;
      const rawGroup = String(c.group || "导入").trim() || "导入";
      const group = rawGroup === "全部" ? "导入" : rawGroup;
      const rawEol = typeof c.eol === "string" ? c.eol : "\r\n";
      const eol = rawEol === "crlf" ? "\r\n" : rawEol === "lf" ? "\n" : rawEol === "cr" ? "\r" : rawEol;
      clean.push({ id: "i" + Date.now() + "_" + i, name, group, kind, eol, content });
    });
    if (!clean.length) throw new Error("empty");
    if (obj && Array.isArray(obj.groups)) {
      obj.groups.forEach((g) => {
        if (typeof g !== "string") return;
        const name = g.trim();
        if (name && name !== "全部" && !state.groups.includes(name)) state.groups.push(name);
      });
    }
    clean.forEach((c) => { if (!state.groups.includes(c.group)) state.groups.push(c.group); });
    state.commands = state.commands.concat(clean);
    persist();
    renderCmdGroups();
    renderCmdList();
    toast("ok", "指令已导入", clean.length + " 条");
  } catch {
    toast("err", "导入失败", "文件不是有效的 OpenCom 指令 JSON，或 HEX 内容格式不正确。");
  }
}

/* ---------- 统一同步 ---------- */
function syncSignals() {
  ([["advDtr", state.dtr], ["advRts", state.rts]] as [string, boolean][]).forEach(([id, on]) => {
    const b = document.getElementById(id);
    if (!b) return;
    b.setAttribute("aria-checked", on ? "true" : "false");
    const v = b.parentElement?.querySelector(".sig-val");
    if (v) v.textContent = on ? "高电平" : "低电平";
  });
}

function syncStats() {
  const now = Date.now();
  state.rxWindow = state.rxWindow.filter((x) => now - x.t < 1000);
  state.txWindow = state.txWindow.filter((x) => now - x.t < 1000);
  const rxRate = state.rxWindow.reduce((a, b) => a + b.n, 0);
  const txRate = state.txWindow.reduce((a, b) => a + b.n, 0);
  $("statRx").textContent = fmtBytes(state.stats.rx);
  $("statTx").textContent = fmtBytes(state.stats.tx);
  $("statFrames").textContent = fmtNum(state.stats.frames);
  $("statRate").textContent = "↓ " + fmtBytes(rxRate) + "/s · ↑ " + fmtBytes(txRate) + "/s";
}

function syncState() {
  const pill = $("statePill");
  const txt = $("stateText");
  const bars = $("stateBars");
  let s = "idle", label = "未连接";
  if (state.connected) {
    const receiving = Date.now() - state.lastRxAt < 1400;
    s = receiving ? "rx" : "open";
    label = receiving ? "已连接 · 接收中" : "已连接 · 空闲";
  } else if (state.connError) {
    s = "error"; label = state.connError;
  }
  pill.dataset.state = s;
  txt.textContent = label;
  bars.hidden = s !== "rx";
  $("stateConfig").textContent = state.connected
    ? state.port + " · " + state.baud + " · " + paramText()
    : (state.port ? state.port + " · " + state.baud + " · " + paramText() : "未选择串口");
  $("paramSummary").textContent = paramText();
}

function syncDock() {
  const on = state.connected;
  ["sendInput", "btnSend", "btnLoop", "btnFileSend", "eolSelect", "loopInterval", "loopCount"].forEach((id) => {
    const el = document.getElementById(id) as HTMLInputElement | HTMLSelectElement | HTMLButtonElement | null;
    if (el) el.disabled = !on || (state.loop.on && (id === "loopInterval" || id === "loopCount"));
  });
  $$("#segSend .seg-btn").forEach((b) => { (b as HTMLButtonElement).disabled = !on; });
  $<HTMLSelectElement>("cksumSelect").disabled = !on || state.sendMode !== "hex";
  $$("[data-run]").forEach((b) => {
    const btn = b as HTMLButtonElement;
    btn.disabled = !on;
    btn.title = on ? "立即发送这条指令" : "串口未连接";
  });
  $("dock").classList.toggle("is-locked", !on);
  $<HTMLButtonElement>("btnFileAbort").disabled = !state.file.on;
  const fileOn = state.file.on;
  $<HTMLButtonElement>("btnFileSend").disabled = !on || fileOn;
  const pick = document.getElementById("btnPickFile") as HTMLButtonElement | null;
  if (pick) pick.disabled = fileOn;
  const sample = document.getElementById("btnSampleFile") as HTMLButtonElement | null;
  if (sample) sample.disabled = fileOn;
  const start = document.getElementById("btnFileStart") as HTMLButtonElement | null;
  if (start) start.disabled = !on || fileOn || !state.file.buf || !state.file.total;
}

function syncLog() {
  const b = $<HTMLButtonElement>("btnLogToggle");
  b.disabled = logOpening;
  b.setAttribute("aria-pressed", state.log.on ? "true" : "false");
  $("logText").textContent = state.log.on ? "实时保存 · 写入中" : logOpening ? "日志开启中…" : "实时保存 · 关";
  $("logFile").textContent = state.log.on ? fmtBytes(state.log.bytes) : "";
  $("logFile").hidden = !state.log.on;
  b.title = state.log.on ? "正在写入 " + state.log.name + "（点击关闭）" : "开启实时保存";
  const sw1 = document.getElementById("swLiveLog") as HTMLButtonElement | null;
  if (sw1) {
    sw1.disabled = logOpening;
    sw1.setAttribute("aria-checked", state.log.on ? "true" : "false");
  }
}

function syncAll() {
  syncState(); syncDock(); syncStats(); syncLog(); syncSignals(); renderLoop();
}

/* ---------- 设置应用 ---------- */
const MONO_DEFAULT = '"Cascadia Mono","Cascadia Code",Consolas,"SF Mono",Menlo,"DejaVu Sans Mono",monospace';

function applyLook() {
  const c = state.cfg;
  let theme = c.theme;
  if (theme === "system") theme = window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", theme);
  document.documentElement.setAttribute("data-density", c.density);
  document.documentElement.style.setProperty("--fs-data", c.dataSize + "px");
  document.documentElement.style.setProperty("--fs-ui", c.uiSize + "px");
  document.documentElement.style.setProperty("--lh-data", String(c.lineHeight));
  const family = c.monoFont.trim();
  const fontStack = family
    ? '"' + family.replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '", ' + MONO_DEFAULT
    : MONO_DEFAULT;
  document.documentElement.style.setProperty("--font-mono", fontStack);
}

function ensureSavedFontOption() {
  const name = state.cfg.monoFont;
  if (!name) return;
  const sel = $<HTMLSelectElement>("setMonoFont");
  if (Array.from(sel.options).some((o) => o.value === name)) return;
  const o = document.createElement("option");
  o.value = name;
  o.textContent = name;
  sel.appendChild(o);
}

function renderFontOptions(fonts: string[]) {
  const sel = $<HTMLSelectElement>("setMonoFont");
  const current = state.cfg.monoFont;
  sel.textContent = "";
  const def = document.createElement("option");
  def.value = "";
  def.textContent = "Cascadia Mono / Consolas";
  sel.appendChild(def);
  const names = fonts.slice();
  if (current && !names.includes(current)) names.unshift(current);
  for (const name of names) {
    const o = document.createElement("option");
    o.value = name;
    o.textContent = name;
    sel.appendChild(o);
  }
  sel.value = current;
}

let fontsLoaded = false;
let fontsLoading = false;
async function loadLocalFonts() {
  if (!isTauri || fontsLoaded || fontsLoading) return;
  fontsLoading = true;
  try {
    const fonts = await invoke<string[]>("list_fonts");
    renderFontOptions(fonts);
    fontsLoaded = true;
  } catch { /* 字体列表不可用时保留默认选项 */ }
  finally { fontsLoading = false; }
}

function applySettingsToUI() {
  const c = state.cfg;
  const setSw = (id: string, v: boolean) => { const el = document.getElementById(id); if (el) el.setAttribute("aria-checked", v ? "true" : "false"); };
  setSw("swAutoScan", c.autoScan);
  setSw("swAutoReconnect", c.autoReconnect);
  setSw("swOnlyUsable", c.onlyUsable);
  setSw("swDefAutoscroll", c.defAutoscroll);
  setSw("swDistinct", c.distinct);
  setSw("swShowFno", c.showFno);
  setSw("swShowDate", c.showDate);
  setSw("swCaseSensitive", c.caseSensitive);
  setSw("swHighlight", c.highlightOn);
  setSw("swRememberWindow", c.rememberWindow);
  const setVal = (id: string, v: string | number) => {
    const el = document.getElementById(id) as HTMLInputElement | HTMLSelectElement | null;
    if (el) el.value = String(v);
  };
  setVal("setDtrInit", c.dtrInit);
  setVal("setRtsInit", c.rtsInit);
  setVal("setDefView", c.defView);
  setVal("setDefEnc", c.defEnc);
  setVal("setMaxLines", c.maxLines);
  setVal("setDefSendMode", c.defSendMode);
  setVal("setDefEol", c.defEol);
  setVal("setLoopInterval", c.loopInterval);
  setVal("setLogDir", c.logDir || defaultLogDir);
  setVal("setLogName", c.logNameFmt);
  setVal("setTheme", c.theme);
  ensureSavedFontOption();
  setVal("setMonoFont", c.monoFont);
  setVal("setDensity", c.density);
  setVal("rngDataSize", c.dataSize);
  setVal("rngUiSize", c.uiSize);
  setVal("rngLineHeight", c.lineHeight);
  const unl = document.getElementById("swUnlimited") as HTMLInputElement | null;
  if (unl) unl.checked = c.unlimited;
  const ml = document.getElementById("setMaxLines") as HTMLInputElement | null;
  if (ml) ml.disabled = c.unlimited;
  $("valDataSize").textContent = c.dataSize + " px";
  $("valUiSize").textContent = c.uiSize + " px";
  $("valLineHeight").textContent = Number(c.lineHeight).toFixed(2);
  const setPressed = (id: string, on: boolean) => { const el = document.getElementById(id); if (el) el.setAttribute("aria-pressed", on ? "true" : "false"); };
  setPressed("btnTs", state.showTs);
  setPressed("btnScroll", state.stick);
  setPressed("btnOnlyHits", state.onlyHits);
  setPressed("btnMerge", state.merge);
  const mg = $<HTMLButtonElement>("btnMerge");
  mg.disabled = state.view === "hex";
  mg.title = state.view === "hex" ? "合并相同帧仅文本视图可用" : "合并连续相同帧";
  setPressed("btnPause", state.paused);
  $$(".type-chip").forEach((b) => {
    const on = state.typeFilter[(b as HTMLElement).dataset.type as "rx" | "tx" | "sys"];
    b.classList.toggle("is-on", on); b.setAttribute("aria-pressed", on ? "true" : "false");
  });
  const ck = $<HTMLSelectElement>("cksumSelect");
  ck.value = state.cksum;
  ck.disabled = !state.connected || state.sendMode !== "hex";
  $<HTMLSelectElement>("eolSelect").value = state.eol;
  $<HTMLInputElement>("loopInterval").value = String(state.loop.on ? state.loop.interval : c.loopInterval);
  $("dataPane").classList.toggle("pane-nots", !state.showTs);
  $("dataPane").classList.toggle("pane-nofno", !c.showFno);
  $("dataPane").classList.toggle("pane-date", c.showDate);
  $("dataPane").classList.toggle("pane-flat", !c.distinct);
  $("dataPane").classList.toggle("pane-hex", state.view === "hex");
  $$("#segView .seg-btn").forEach((b) => {
    const on = (b as HTMLElement).dataset.view === state.view;
    b.classList.toggle("is-active", on); b.setAttribute("aria-pressed", on ? "true" : "false");
  });
  $$("#segSend .seg-btn").forEach((b) => {
    const on = (b as HTMLElement).dataset.mode === state.sendMode;
    b.classList.toggle("is-active", on); b.setAttribute("aria-pressed", on ? "true" : "false");
  });
  $<HTMLTextAreaElement>("sendInput").placeholder = state.sendMode === "hex"
    ? "十六进制字节，例如 01 03 00 00 00 02 C4 0B"
    : "输入内容，Enter 发送 · Shift+Enter 换行";
  const only = document.getElementById("swOnlyUsable") as HTMLButtonElement | null;
  if (only) {
    only.disabled = true;
    only.title = "当前版本不检测端口占用，暂时无法只显示可用串口";
  }
  const lang = document.getElementById("setLang") as HTMLSelectElement | null;
  if (lang) {
    lang.disabled = true;
    lang.title = "当前仅支持中文界面";
  }
}

function renderHighlightRules() {
  const box = $("hlList");
  if (!box) return;
  box.textContent = "";
  const colors: [HighlightColor, string][] = [["err", "错误"], ["warn", "警告"], ["ok", "成功"]];
  state.cfg.highlightRules.forEach((rule) => {
    const row = document.createElement("div");
    row.className = "hl-row";
    row.dataset.id = rule.id;
    const chk = document.createElement("label");
    chk.className = "chk";
    const on = document.createElement("input");
    on.type = "checkbox";
    on.checked = rule.enabled;
    on.setAttribute("aria-label", "启用高亮规则");
    on.dataset.hlOn = "";
    chk.appendChild(on);
    const sel = document.createElement("select");
    sel.className = "ctl ctl-sm";
    sel.dataset.hlColor = "";
    sel.setAttribute("aria-label", "高亮颜色");
    colors.forEach(([value, label]) => {
      const o = document.createElement("option");
      o.value = value;
      o.textContent = label;
      sel.appendChild(o);
    });
    sel.value = rule.color;
    const keys = document.createElement("input");
    keys.className = "ctl ctl-sm hl-keys";
    keys.value = rule.keywords.join(", ");
    keys.placeholder = "关键词，逗号分隔";
    keys.dataset.hlKeys = "";
    keys.setAttribute("aria-label", "高亮关键词");
    const del = document.createElement("button");
    del.type = "button";
    del.className = "btn btn-ghost btn-icon btn-sm";
    del.dataset.hlDel = "";
    del.title = "删除规则";
    del.setAttribute("aria-label", "删除高亮规则");
    del.appendChild(icon("trash"));
    row.appendChild(chk); row.appendChild(sel); row.appendChild(keys); row.appendChild(del);
    box.appendChild(row);
  });
}
function commitHighlightRules() {
  rebuildHighlightRules();
  persist();
  renderAll();
}

function resetViewState() {
  cancelSearchTimer();
  state.showTs = true;
  state.onlyHits = false;
  state.merge = false;
  state.paused = false;
  state.query = "";
  state.triggerArmed = false;
  state.expandedGroups.clear();
  state.typeFilter = { rx: true, tx: true, sys: true };
  state.histIdx = state.sendHistory.length;
  state.stick = state.cfg.defAutoscroll;
  $<HTMLInputElement>("searchInput").value = "";
  syncTriggerArm();
  svgUse("btnPauseIcon")?.setAttribute("href", "#i-pause");
}

function resetAllSettings() {
  state.cfg = normalizeCfg(DEFAULTS);
  state.view = state.cfg.defView;
  state.encoding = state.cfg.defEnc;
  state.sendMode = state.cfg.defSendMode;
  state.eol = state.cfg.defEol;
  resetViewState();
  persist();
  applyLook();
  applySettingsToUI();
  renderHighlightRules();
  rebuildHighlightRules();
  renderPorts();
  trimEntries(true);
  renderAll();
  syncAll();
  toast("ok", "已恢复默认设置", "");
}

/* ---------- 外壳高度锁定 ---------- */
let lockedH = 0;
function lockAppHeight() {
  const h = Math.round(window.innerHeight || document.documentElement.clientHeight || 0);
  if (h > 0 && Math.abs(h - lockedH) >= 2) {
    lockedH = h;
    document.documentElement.style.setProperty("--app-h", h + "px");
  }
}

/* ---------- 窗口几何记忆 ---------- */
const appWindow = isTauri ? getCurrentWindow() : null;
const WIN_KEY = "opencom.window.v3";
type WinMonitor = { position: { x: number; y: number }; size: { width: number; height: number }; scaleFactor: number };
let winSaveTimer: number | null = null;

async function saveWindowGeometry() {
  if (!state.cfg.rememberWindow || !appWindow) return;
  try {
    /* 记内容区尺寸，和 Rust 恢复时用的 inner_size 对应；记外框尺寸会让窗口每次重启都大出一圈 */
    const size = await appWindow.innerSize();
    const pos = await appWindow.outerPosition();
    const w = Math.round(size.width);
    const h = Math.round(size.height);
    const x = Math.round(pos.x);
    const y = Math.round(pos.y);
    localStorage.setItem(WIN_KEY, JSON.stringify({ v: 3, w, h, x, y }));
    void invoke("save_window_geometry", { x, y, w, h, scale: window.devicePixelRatio || 1 }).catch(() => { /* 忽略 */ });
  } catch { /* 忽略窗口 API 不可用 */ }
}
function scheduleWindowSave() {
  if (winSaveTimer) window.clearTimeout(winSaveTimer);
  winSaveTimer = window.setTimeout(() => { void saveWindowGeometry(); }, 400);
}
async function restoreWindowGeometry() {
  if (!state.cfg.rememberWindow || !appWindow) return;
  let g: { v?: number; w: number; h: number; x: number; y: number } | null = null;
  try {
    const raw = localStorage.getItem(WIN_KEY);
    g = raw ? JSON.parse(raw) : null;
  } catch { return; }
  if (!g || g.v !== 3 || ![g.w, g.h, g.x, g.y].every(Number.isFinite)) return;
  try {
    const monitors = await availableMonitors() as WinMonitor[];
    if (!monitors.length) { await appWindow.center(); return; }
    const win = { x: g.x, y: g.y, w: g.w, h: g.h };
    const overlap = (m: WinMonitor) => {
      const l = Math.max(win.x, m.position.x);
      const t = Math.max(win.y, m.position.y);
      const r = Math.min(win.x + win.w, m.position.x + m.size.width);
      const b = Math.min(win.y + win.h, m.position.y + m.size.height);
      return Math.max(0, r - l) * Math.max(0, b - t);
    };
    let best = monitors[0];
    let bestArea = overlap(best);
    let total = bestArea;
    for (let i = 1; i < monitors.length; i++) {
      const a = overlap(monitors[i]);
      total += a;
      if (a > bestArea) { best = monitors[i]; bestArea = a; }
    }
    const offscreen = total < win.w * win.h * 0.6;
    const target = (offscreen ? (await primaryMonitor() as WinMonitor | null) || best : best);
    const minW = 960 * target.scaleFactor;
    const minH = 560 * target.scaleFactor;
    const maxW = Math.max(minW, target.size.width - 80);
    const maxH = Math.max(minH, target.size.height - 80);
    const w = Math.min(Math.max(win.w, minW), maxW);
    const h = Math.min(Math.max(win.h, minH), maxH);
    const x = offscreen
      ? target.position.x + Math.round((target.size.width - w) / 2)
      : Math.min(Math.max(win.x, target.position.x), target.position.x + target.size.width - w);
    const y = offscreen
      ? target.position.y + Math.round((target.size.height - h) / 2)
      : Math.min(Math.max(win.y, target.position.y), target.position.y + target.size.height - h);
    void invoke("save_window_geometry", {
      x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h),
      scale: window.devicePixelRatio || 1
    }).catch(() => { /* 忽略 */ });
    await appWindow.setSize(new PhysicalSize(Math.round(w), Math.round(h)));
    await appWindow.setPosition(new PhysicalPosition(Math.round(x), Math.round(y)));
  } catch { try { await appWindow.center(); } catch { /* 忽略 */ } }
}

/* 关掉「记住窗口大小与位置」时把两处记录都删掉，下次启动回到默认位置 */
function forgetWindowGeometry() {
  localStorage.removeItem(WIN_KEY);
  void invoke("clear_window_geometry").catch(() => { /* 忽略 */ });
}

/* ---------- 设置面板 ---------- */
function showSetPanel(key: string) {
  $$(".set-nav-btn").forEach((b) => {
    const on = (b as HTMLElement).dataset.set === key;
    b.classList.toggle("is-active", on);
    b.setAttribute("aria-current", on ? "true" : "false");
  });
  $$(".set-panel").forEach((p) => { (p as HTMLElement).hidden = (p as HTMLElement).dataset.panel !== key; });
  if (key === "look") void loadLocalFonts();
}

/* ---------- 初始化 ---------- */
function initEolSelects() {
  const map: Record<string, string> = { crlf: "\r\n", lf: "\n", cr: "\r" };
  ["eolSelect", "setDefEol", "cmdEol"].forEach((id) => {
    $$("option", $(id)).forEach((o) => {
      const opt = o as HTMLOptionElement;
      if (map[opt.value] !== undefined) opt.value = map[opt.value];
    });
  });
}

function bindEvents() {
  /* 连接栏 */
  $("btnRescan").addEventListener("click", () => { void rescan(true); });
  $<HTMLSelectElement>("portSelect").addEventListener("change", (e) => {
    state.port = (e.target as HTMLSelectElement).value;
    if (!state.connected) state.connError = "";
    markDirty(); syncAll();
  });
  $<HTMLSelectElement>("baudSelect").addEventListener("change", (e) => {
    const v = (e.target as HTMLSelectElement).value;
    $("customBaudField").hidden = v !== "custom";
    state.baud = v === "custom" ? (parseInt($<HTMLInputElement>("baudCustom").value, 10) || 921600) : parseInt(v, 10);
    markDirty(); syncAll();
  });
  $<HTMLInputElement>("baudCustom").addEventListener("change", (e) => {
    const n = clamp(parseInt((e.target as HTMLInputElement).value, 10) || 115200, 1, 4000000);
    (e.target as HTMLInputElement).value = String(n);
    state.baud = n; markDirty(); syncAll();
  });
  $("btnOpen").addEventListener("click", () => { void openPort(); });
  $("btnFailRetry").addEventListener("click", () => { closeDialog($<HTMLDialogElement>("dlgOpenFail")); void openPort(); });
  $("btnFailRescan").addEventListener("click", () => { closeDialog($<HTMLDialogElement>("dlgOpenFail")); void rescan(true); });
  $("btnReopen").addEventListener("click", () => {
    if (state.stopBits === 1.5) { toast("err", "参数不支持", "当前串口后端不支持 1.5 停止位，请选择 1 或 2。"); return; }
    if (state.parity === "mark" || state.parity === "space") { toast("err", "参数不支持", "当前串口后端不支持 Mark / Space 校验。"); return; }
    /* 和掉线重连一样：换参数期间实时日志不中断 */
    const resumeLog = state.log.on;
    void (async () => {
      try { await invoke("close_serial"); } catch { /* 已断开 */ }
      setConnected(false);
      pushSys("按新参数重新打开串口");
      window.setTimeout(() => {
        if (!state.port) return;
        void openPort().then(() => {
          if (resumeLog && state.connected) void startLog();
        });
      }, 220);
    })();
  });
  $("btnAdvanced").addEventListener("click", (e) => {
    syncSignals();
    openDialog($<HTMLDialogElement>("dlgAdvanced"), e.currentTarget as HTMLElement, $<HTMLSelectElement>("advData"));
  });

  /* 高级参数 */
  ([["advData", "dataBits"], ["advStop", "stopBits"], ["advParity", "parity"], ["advFlow", "flow"]] as [string, "dataBits" | "stopBits" | "parity" | "flow"][]).forEach(([id, key]) => {
    $<HTMLSelectElement>(id).addEventListener("change", (e) => {
      const v = (e.target as HTMLSelectElement).value;
      if (key === "dataBits") state.dataBits = parseInt(v, 10);
      else if (key === "stopBits") state.stopBits = parseFloat(v);
      else state[key] = v;
      markDirty(); syncAll();
    });
  });
  async function toggleSignal(which: "dtr" | "rts") {
    if (!state.connected) { toast("warn", "串口未连接", ""); return; }
    const next = !state[which];
    try {
      await invoke("set_signals", {
        dtr: which === "dtr" ? next : null,
        rts: which === "rts" ? next : null
      });
      state[which] = next;
      syncSignals();
      pushSys((which === "dtr" ? "DTR" : "RTS") + " 置为" + (next ? "高电平" : "低电平"));
    } catch (e) {
      toast("err", "信号线设置失败", String(e));
    }
  }
  $("advDtr").addEventListener("click", () => { void toggleSignal("dtr"); });
  $("advRts").addEventListener("click", () => { void toggleSignal("rts"); });

  /* 显示工具条 */
  $$("#segView .seg-btn").forEach((b) => b.addEventListener("click", () => {
    state.view = (b as HTMLElement).dataset.view as ViewMode;
    applySettingsToUI(); renderAll();
    if (state.log.on) pushSys("显示方式切换为 " + (state.view === "hex" ? "HEX" : "文本") + "，后续日志按新方式写入");
  }));
  $("btnTs").addEventListener("click", () => { state.showTs = !state.showTs; applySettingsToUI(); });
  $("btnScroll").addEventListener("click", () => {
    state.stick = !state.stick;
    if (state.stick) {
      state.unseenBelow = 0;
      if (state.cfg.unlimited) renderAll();
      const p = $("dataPane"); p.scrollTop = p.scrollHeight;
    }
    applySettingsToUI(); renderJump();
  });
  $("btnPause").addEventListener("click", () => setPaused(!state.paused));
  $("btnMerge").addEventListener("click", toggleMerge);
  $<HTMLInputElement>("searchInput").addEventListener("input", (e) => {
    const value = (e.target as HTMLInputElement).value;
    if (!value.trim()) state.triggerArmed = false;
    cancelSearchTimer();
    searchTimer = window.setTimeout(() => {
      searchTimer = null;
      const next = value.trim();
      if (next === state.query) return;
      state.query = next;
      if (!next) state.triggerArmed = false;
      syncTriggerArm();
      if (!state.onlyHits && !state.merge && !state.cfg.unlimited) { updateHighlights(); updateHits(); }
      else renderAll();
    }, 120);
  });
  $("btnOnlyHits").addEventListener("click", () => {
    state.onlyHits = !state.onlyHits;
    applySettingsToUI();
    if (state.query) renderAll();
  });
  $("btnTriggerArm").addEventListener("click", () => {
    if (!state.query) { $<HTMLInputElement>("searchInput").focus(); return; }
    state.triggerArmed = !state.triggerArmed;
    syncTriggerArm();
  });
  $$(".type-chip").forEach((b) => b.addEventListener("click", () => {
    const k = (b as HTMLElement).dataset.type as "rx" | "tx" | "sys";
    state.typeFilter[k] = !state.typeFilter[k];
    applySettingsToUI(); renderAll();
  }));
  $("dataList").addEventListener("click", (e) => {
    const g = (e.target as Element).closest(".entry-merged") as HTMLElement | null;
    if (!g || !state.merge) return;
    const id = g.dataset.group;
    if (!id) return;
    if (state.expandedGroups.has(id)) state.expandedGroups.delete(id); else state.expandedGroups.add(id);
    renderAll();
  });
  $("btnJump").addEventListener("click", () => {
    state.stick = true; state.unseenBelow = 0;
    if (state.cfg.unlimited) renderAll();
    const p = $("dataPane"); p.scrollTop = p.scrollHeight;
    applySettingsToUI(); renderJump(); p.focus();
  });
  $("dataPane").addEventListener("scroll", () => {
    const p = $("dataPane");
    const atBottom = p.scrollHeight - p.scrollTop - p.clientHeight < 24;
    if (atBottom !== state.stick) {
      state.stick = atBottom;
      if (atBottom) {
        state.unseenBelow = 0;
        if (state.cfg.unlimited && winEnd < state.entries.length) renderAll();
      }
      $("btnScroll").setAttribute("aria-pressed", atBottom ? "true" : "false");
      renderJump();
    }
    if (state.cfg.unlimited && !state.stick && !state.paused && p.scrollTop < PAGE_PREFETCH_PX) pageUp(p);
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && viewStale) { viewStale = false; renderAll(); }
  });
  $("btnCopy").addEventListener("click", () => {
    void (async () => {
      if (exporting) return;
      exporting = true;
      try {
        const { text, count } = buildViewText();
        const ok = await copyText(text);
        if (ok) toast("ok", "已复制", fmtNum(count) + " 行");
        else toast("err", "复制失败", "请改用「保存为文本」");
      } finally { exporting = false; }
    })();
  });
  $("btnSaveView").addEventListener("click", () => {
    void (async () => {
      if (exporting) return;
      exporting = true;
      try {
        const name = (state.port || "COMx") + "_" + fileStamp(new Date()) + ".txt";
        const path = await invoke<string | null>("pick_save_file", { title: "保存显示内容", defaultName: name, filterName: "文本文件", extensions: ["txt"] });
        if (!path) return;
        await saveViewStream(path);
        pushSys("显示内容已保存为 " + name);
        toast("ok", "已保存", name);
      } catch (e) {
        toast("err", "保存失败", String(e));
      } finally { exporting = false; }
    })();
  });
  $("btnClear").addEventListener("click", (e) => {
    /* 日常调试里频繁清屏不受影响，长时间记录不会因为误点丢掉 */
    if (clearNeedsConfirm()) {
      confirmDanger("清空显示区（" + fmtNum(state.entries.length) + " 行）", "清空", e.currentTarget as HTMLElement, clearDisplay);
      return;
    }
    clearDisplay();
  });

  /* 发送 */
  $$("#segSend .seg-btn").forEach((b) => b.addEventListener("click", () => {
    state.sendMode = (b as HTMLElement).dataset.mode as SendMode;
    sendError(""); applySettingsToUI();
  }));
  $<HTMLSelectElement>("eolSelect").addEventListener("change", (e) => { state.eol = (e.target as HTMLSelectElement).value; });
  $<HTMLSelectElement>("cksumSelect").addEventListener("change", (e) => { state.cksum = (e.target as HTMLSelectElement).value; });
  $("btnSend").addEventListener("click", () => { void doSend(false); });
  const sendInput = $<HTMLTextAreaElement>("sendInput");
  sendInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void doSend(false); return; }
    const el = e.target as HTMLTextAreaElement;
    if (e.key === "ArrowUp" && el.selectionStart === 0) { e.preventDefault(); recallHistory(-1); }
    else if (e.key === "ArrowDown" && el.selectionStart === el.value.length) { e.preventDefault(); recallHistory(1); }
  });
  sendInput.addEventListener("input", autoGrowSend);
  sendInput.addEventListener("blur", () => {
    const v = sendInput.value;
    if (!v.trim()) { sendError(""); return; }
    const p = currentPayload();
    sendError(p.err || "");
  });
  $("btnLoop").addEventListener("click", () => { state.loop.on ? stopLoop("手动停止") : startLoop(); });
  $<HTMLInputElement>("loopInterval").addEventListener("change", (e) => {
    const n = clamp(parseInt((e.target as HTMLInputElement).value, 10) || 1000, 20, 600000);
    (e.target as HTMLInputElement).value = String(n);
    state.cfg.loopInterval = n; persist();
  });
  $("btnCmdManage").addEventListener("click", (e) => {
    hideGroupMenu();
    state.editingCmdId = null;
    showCmdEditor(false);
    renderCmdGroups();
    renderCmdList();
    openDialog($<HTMLDialogElement>("dlgCmd"), e.currentTarget as HTMLElement, $("btnCmdAdd"));
  });
  $("btnFileSend").addEventListener("click", (e) => {
    if (state.file.on) return;
    $("fileErr").hidden = true;
    openDialog($<HTMLDialogElement>("dlgFile"), e.currentTarget as HTMLElement, $("btnPickFile"));
  });

  /* 文件发送弹层 */
  $("btnPickFile").addEventListener("click", () => {
    if (state.file.on) return;
    void (async () => {
      $("fileErr").hidden = true;
      try {
        const path = await invoke<string | null>("pick_open_file", { title: "选择要发送的文件", filterName: "所有文件", extensions: [] });
        if (!path) return;
        const bytes = await invoke<number[]>("read_file_bytes", { path });
        const name = path.split(/[\\/]/).pop() || path;
        state.file.buf = new Uint8Array(bytes);
        state.file.name = name;
        state.file.total = state.file.buf.length;
        $("fileInfo").textContent = name + " · " + fmtBytes(state.file.total);
        $<HTMLButtonElement>("btnFileStart").disabled = !state.file.total;
      } catch (e) {
        $("fileErr").hidden = false;
        $("fileErr").textContent = String(e);
      }
    })();
  });
  $("btnSampleFile").addEventListener("click", () => {
    if (state.file.on) return;
    const n = 1280;
    const buf = new Uint8Array(n);
    for (let i = 0; i < n; i++) buf[i] = (i * 37 + (i >> 3) * 11) & 0xFF;
    state.file.buf = buf; state.file.name = "demo-firmware.bin"; state.file.total = n;
    $("fileInfo").textContent = "demo-firmware.bin · " + fmtBytes(n) + "（示例片段，非真实固件）";
    $("fileErr").hidden = true;
    $<HTMLButtonElement>("btnFileStart").disabled = false;
  });
  $("btnFileStart").addEventListener("click", startFileSend);
  $("btnFileAbort").addEventListener("click", () => stopFile("手动中止"));

  /* 状态栏 */
  $("btnResetStats").addEventListener("click", () => {
    state.stats = { rx: 0, tx: 0, frames: 0 };
    state.rxWindow = []; state.txWindow = [];
    syncStats();
    pushSys("统计数据已清零");
    toast("info", "统计已清零", "");
  });
  $("btnLogToggle").addEventListener("click", () => {
    resumeLogAfterReconnect = false;
    if (state.log.on) stopLog(); else void startLog();
  });

  async function openLogDir() {
    const dir = effectiveLogDir();
    if (!dir) { toast("warn", "未设置日志目录", ""); return; }
    try { await invoke("open_path", { path: dir }); }
    catch (e) { toast("err", "无法打开目录", String(e)); }
  }
  $("btnSetOpenDir").addEventListener("click", () => { void openLogDir(); });

  /* 指令管理 */
  $("btnCmdAdd").addEventListener("click", () => openCmdEditor(null));
  $("cmdGroupNav").addEventListener("click", (e) => {
    const it = (e.target as Element).closest(".cmd-nav-item") as HTMLElement | null;
    if (it) { hideGroupMenu(); setCmdGroup(it.dataset.group as string); }
  });
  $("btnGroupAdd").addEventListener("click", () => openGroupDialog("add"));
  $("btnGroupSave").addEventListener("click", saveGroupDialog);
  $("cmdGroupNav").addEventListener("contextmenu", (e) => {
    const it = (e.target as Element).closest(".cmd-nav-item") as HTMLElement | null;
    if (!it) return;
    e.preventDefault();
    if (it.dataset.group === "全部") return;
    setCmdGroup(it.dataset.group as string);
    const m = $("groupMenu");
    m.hidden = false;
    m.style.left = Math.min(e.clientX, window.innerWidth - 160) + "px";
    m.style.top = Math.min(e.clientY, window.innerHeight - 80) + "px";
  });
  $("groupMenuRename").addEventListener("click", () => { hideGroupMenu(); openGroupDialog("rename"); });
  $("groupMenuDel").addEventListener("click", () => {
    hideGroupMenu();
    const group = state.cmdGroup;
    const n = state.commands.filter((c) => c.group === group).length;
    const others = cmdGroups().filter((x) => x !== group && x !== "全部");
    const target = group === "未分组" ? (others[0] || "未分组") : "未分组";
    $("groupDelHint").textContent = n
      ? "分组「" + group + "」里有 " + n + " 条指令，删除后它们会移入「" + target + "」。"
      : "确定删除空分组「" + group + "」吗？";
    openDialog($<HTMLDialogElement>("dlgGroupDel"), $("btnGroupAdd"), $("btnGroupDelConfirm"));
  });
  $("btnGroupDelConfirm").addEventListener("click", () => {
    closeDialog($<HTMLDialogElement>("dlgGroupDel"));
    deleteCmdGroup();
  });
  document.addEventListener("click", (e) => {
    const t = e.target as Element;
    if (!t.closest("#groupMenu") && !t.closest(".cmd-nav-item")) hideGroupMenu();
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") hideGroupMenu(); });
  $("cmdList").addEventListener("click", (e) => {
    const t = e.target as Element;
    const rn = t.closest("[data-run]") as HTMLButtonElement | null;
    const ed = t.closest("[data-edit]") as HTMLElement | null;
    const dl = t.closest("[data-del]") as HTMLElement | null;
    if (rn) { if (!rn.disabled) void runCommand(rn.dataset.run as string); return; }
    if (ed) { openCmdEditor(ed.dataset.edit); return; }
    if (dl) {
      const id = dl.dataset.del;
      const c = state.commands.find((x) => x.id === id);
      state.commands = state.commands.filter((x) => x.id !== id);
      persist(); renderCmdGroups(); renderCmdList();
      toast("info", "指令已删除", c ? c.name : "");
      const next = $("cmdList").querySelector("[data-edit]") as HTMLElement | null;
      (next || $("btnCmdAdd")).focus();
    }
  });
  $("btnCmdSave").addEventListener("click", saveCmd);
  $("btnCmdCancelEdit").addEventListener("click", () => {
    state.editingCmdId = null;
    showCmdEditor(false);
    $("btnCmdAdd").focus();
  });
  $("btnCmdExport").addEventListener("click", () => { void exportCommands(); });
  $("btnCmdExport2").addEventListener("click", () => { void exportCommands(); });
  $("btnCmdImport").addEventListener("click", () => { void importCommands(); });
  $("btnCmdImport2").addEventListener("click", () => { void importCommands(); });
  $("btnCmdClear").addEventListener("click", (e) => {
    if (!state.commands.length) { toast("info", "没有可清空的指令", ""); return; }
    /* 指令库是用户自己攒的内容，整库清空前确认一次 */
    const n = state.commands.length;
    confirmDanger("清空快捷指令（" + n + " 条）", "清空", e.currentTarget as HTMLElement, () => {
      state.commands = [];
      persist(); renderCmdGroups(); renderCmdList();
      toast("warn", "快捷指令已清空", n + " 条");
    });
  });

  /* 设置 */
  $("btnSettings").addEventListener("click", (e) => {
    applySettingsToUI();
    syncLog();
    openDialog($<HTMLDialogElement>("dlgSettings"), e.currentTarget as HTMLElement, $("setNavConn"));
  });
  $$(".set-nav-btn").forEach((b) => b.addEventListener("click", () => showSetPanel((b as HTMLElement).dataset.set as string)));
  const bindSw = (id: string, key: keyof Cfg, after?: () => void) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener("click", () => {
      const next = el.getAttribute("aria-checked") !== "true";
      (state.cfg as unknown as Record<string, unknown>)[key] = next;
      el.setAttribute("aria-checked", next ? "true" : "false");
      persist();
      if (after) after();
    });
  };
  bindSw("swAutoScan", "autoScan");
  bindSw("swAutoReconnect", "autoReconnect");
  bindSw("swOnlyUsable", "onlyUsable", () => { renderPorts(); });
  bindSw("swDefAutoscroll", "defAutoscroll", () => {
    state.stick = state.cfg.defAutoscroll;
    if (state.stick) { const p = $("dataPane"); p.scrollTop = p.scrollHeight; state.unseenBelow = 0; }
    applySettingsToUI(); renderJump();
  });
  bindSw("swDistinct", "distinct", applySettingsToUI);
  bindSw("swShowFno", "showFno", applySettingsToUI);
  bindSw("swShowDate", "showDate", () => { applySettingsToUI(); renderAll(); });
  bindSw("swCaseSensitive", "caseSensitive", () => {
    applySettingsToUI();
    if (!state.onlyHits && !state.merge && !state.cfg.unlimited) { updateHighlights(); updateHits(); }
    else renderAll();
  });
  bindSw("swRememberWindow", "rememberWindow", () => {
    if (state.cfg.rememberWindow) scheduleWindowSave();
    else forgetWindowGeometry();
  });
  const bindVal = (id: string, key: keyof Cfg, after?: () => void, num = false) => {
    const el = document.getElementById(id) as HTMLInputElement | HTMLSelectElement | null;
    if (!el) return;
    el.addEventListener("change", () => {
      (state.cfg as unknown as Record<string, unknown>)[key] = num ? Number(el.value) : el.value;
      persist();
      if (after) after();
    });
  };
  bindVal("setDtrInit", "dtrInit");
  bindVal("setRtsInit", "rtsInit");
  bindVal("setDefView", "defView", () => { state.view = state.cfg.defView; applySettingsToUI(); renderAll(); });
  bindVal("setDefEnc", "defEnc", () => { state.encoding = state.cfg.defEnc; applySettingsToUI(); renderAll(); });
  bindVal("setDefSendMode", "defSendMode", () => { state.sendMode = state.cfg.defSendMode; applySettingsToUI(); });
  bindVal("setDefEol", "defEol", () => { state.eol = state.cfg.defEol; applySettingsToUI(); });
  bindVal("setLoopInterval", "loopInterval", () => {
    state.cfg.loopInterval = clamp(parseInt($<HTMLInputElement>("setLoopInterval").value, 10) || 1000, 20, 600000);
    persist();
    if (!state.loop.on) $<HTMLInputElement>("loopInterval").value = String(state.cfg.loopInterval);
  }, true);
  bindVal("setMaxLines", "maxLines", () => {
    state.cfg.maxLines = clamp(parseInt($<HTMLInputElement>("setMaxLines").value, 10) || 10000, 50, 200000);
    $<HTMLInputElement>("setMaxLines").value = String(state.cfg.maxLines);
    persist(); trimEntries(true); renderAll();
  }, true);
  $<HTMLInputElement>("swUnlimited").addEventListener("change", (e) => {
    state.cfg.unlimited = (e.target as HTMLInputElement).checked;
    $<HTMLInputElement>("setMaxLines").disabled = state.cfg.unlimited;
    persist(); trimEntries(true); renderAll();
  });
  $("btnHlAdd").addEventListener("click", () => {
    state.cfg.highlightRules.push({ id: "hl" + Date.now(), color: "warn", enabled: true, keywords: [] });
    renderHighlightRules();
    commitHighlightRules();
    const inputs = $$<HTMLInputElement>("#hlList [data-hl-keys]");
    inputs[inputs.length - 1]?.focus();
  });
  $("swHighlight").addEventListener("click", () => {
    state.cfg.highlightOn = !state.cfg.highlightOn;
    $("swHighlight").setAttribute("aria-checked", state.cfg.highlightOn ? "true" : "false");
    persist();
    rebuildHighlightRules();
    renderAll();
  });
  $("hlList").addEventListener("change", (e) => {
    const target = e.target as HTMLElement;
    const row = target.closest(".hl-row") as HTMLElement | null;
    const rule = row ? state.cfg.highlightRules.find((r) => r.id === row.dataset.id) : null;
    if (!rule) return;
    if (target.hasAttribute("data-hl-on")) {
      rule.enabled = (target as HTMLInputElement).checked;
    } else if (target.hasAttribute("data-hl-color")) {
      rule.color = (target as HTMLSelectElement).value as HighlightColor;
    } else if (target.hasAttribute("data-hl-keys")) {
      const seen = new Set<string>();
      const words: string[] = [];
      for (const part of (target as HTMLInputElement).value.split(/[,，]/)) {
        const w = part.trim();
        if (w && !seen.has(w.toLowerCase())) { seen.add(w.toLowerCase()); words.push(w); }
      }
      rule.keywords = words;
      (target as HTMLInputElement).value = words.join(", ");
    } else { return; }
    commitHighlightRules();
  });
  $("hlList").addEventListener("click", (e) => {
    const btn = (e.target as Element).closest("[data-hl-del]") as HTMLElement | null;
    const row = btn ? btn.closest(".hl-row") as HTMLElement | null : null;
    const id = row?.dataset.id;
    if (!id) return;
    state.cfg.highlightRules = state.cfg.highlightRules.filter((r) => r.id !== id);
    renderHighlightRules();
    commitHighlightRules();
  });
  bindVal("setLogDir", "logDir", syncLog);
  bindVal("setLogName", "logNameFmt");
  $("swLiveLog").addEventListener("click", () => {
    resumeLogAfterReconnect = false;
    if (state.log.on) stopLog(); else void startLog();
  });
  bindVal("setTheme", "theme", applyLook);
  bindVal("setMonoFont", "monoFont", applyLook);
  bindVal("setDensity", "density", applyLook);
  const bindRange = (id: string, key: "dataSize" | "uiSize" | "lineHeight", label: string, fmt: (v: number) => string) => {
    const el = $<HTMLInputElement>(id);
    el.addEventListener("input", () => {
      state.cfg[key] = Number(el.value);
      $(label).textContent = fmt(state.cfg[key]);
      applyLook();
    });
    el.addEventListener("change", persist);
  };
  bindRange("rngLineHeight", "lineHeight", "valLineHeight", (v) => Number(v).toFixed(2));
  bindRange("rngDataSize", "dataSize", "valDataSize", (v) => v + " px");
  bindRange("rngUiSize", "uiSize", "valUiSize", (v) => v + " px");
  $("btnResetAll").addEventListener("click", (e) => {
    confirmDanger("恢复默认设置", "恢复默认", e.currentTarget as HTMLElement, resetAllSettings);
  });
  $("btnResetConfirm").addEventListener("click", () => {
    const action = confirmAction;
    confirmAction = null;
    closeDialog($<HTMLDialogElement>("dlgResetAll"));
    if (action) action();
  });
  $("btnCfgExport").addEventListener("click", () => {
    void (async () => {
      try {
        const path = await saveTextAs("opencom-settings.json", JSON.stringify({ schema: "opencom.settings/v1", cfg: state.cfg }, null, 2), "导出配置", "JSON 文件", ["json"]);
        if (!path) return;
        toast("ok", "配置已导出", "opencom-settings.json");
      } catch (e) {
        toast("err", "导出失败", String(e));
      }
    })();
  });
  $("btnCfgImport").addEventListener("click", () => {
    void (async () => {
      try {
        const picked = await pickOpenText("导入配置", "JSON 文件", ["json"]);
        if (!picked) return;
        const parsed = JSON.parse(picked.text.replace(/^\uFEFF/, "")) as unknown;
        const obj = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as { cfg?: unknown } : null;
        if (!obj || !obj.cfg || typeof obj.cfg !== "object" || Array.isArray(obj.cfg)) throw new Error("bad");
        state.cfg = normalizeCfg(obj.cfg);
        state.view = state.cfg.defView; state.encoding = state.cfg.defEnc;
        state.sendMode = state.cfg.defSendMode; state.eol = state.cfg.defEol;
        resetViewState();
        renderHighlightRules();
        rebuildHighlightRules();
        if (!state.cfg.rememberWindow) forgetWindowGeometry();
        persist(); applyLook(); applySettingsToUI(); renderPorts(); trimEntries(true); renderAll(); syncAll();
        toast("ok", "配置已导入", "");
      } catch {
        toast("err", "导入失败", "文件不是有效的 OpenCom 配置 JSON。");
      }
    })();
  });

  /* 弹层关闭按钮 */
  $$("[data-close]").forEach((b) => b.addEventListener("click", () => {
    const id = (b as HTMLElement).dataset.close;
    if (id) closeDialog(document.getElementById(id) as HTMLDialogElement | null);
  }));
  ["dlgAdvanced", "dlgSettings", "dlgFile", "dlgCmd", "dlgGroupRename", "dlgGroupDel", "dlgResetAll", "dlgOpenFail"].forEach((id) => {
    bindDialog(document.getElementById(id) as HTMLDialogElement | null);
  });

  /* 键盘：Ctrl/Cmd+K 聚焦搜索，Esc 清空搜索 */
  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      const s = $<HTMLInputElement>("searchInput");
      s.focus(); s.select();
    }
    if (e.key === "Escape" && document.activeElement === $("searchInput")) {
      const input = $<HTMLInputElement>("searchInput");
      if (state.query || input.value) {
        cancelSearchTimer();
        input.value = ""; state.query = "";
        state.triggerArmed = false;
        syncTriggerArm();
        if (!state.onlyHits && !state.merge && !state.cfg.unlimited) { updateHighlights(); updateHits(); }
        else renderAll();
      }
    }
  });

  document.addEventListener("copy", (e) => {
    const text = selectionCopyText();
    if (text === null) return;
    e.preventDefault();
    e.clipboardData?.setData("text/plain", text);
  });
}

async function init() {
  let restoreTask: Promise<void> | null = null;
  lockAppHeight();
  window.addEventListener("resize", lockAppHeight);
  window.addEventListener("orientationchange", lockAppHeight);
  if (defaultsMigrated) persist();
  state.showTs = true;
  state.view = state.cfg.defView;
  state.encoding = state.cfg.defEnc;
  state.sendMode = state.cfg.defSendMode;
  state.eol = state.cfg.defEol;
  state.stick = state.cfg.defAutoscroll;
  state.loop.interval = state.cfg.loopInterval;

  initEolSelects();
  applyLook();
  applySettingsToUI();
  await resolveLogDir();
  if (!state.cfg.rememberWindow) forgetWindowGeometry();
  if (isTauri) {
    /* 版本号跟着安装包走，发版时不用再改页面 */
    void getVersion().then((v) => {
      if (typeof v === "string") $("aboutVer").textContent = "串口调试工具 V" + v;
    }).catch(() => { /* 读不到版本号时保留页面里的文字 */ });
  }
  let nativeGeometry = false;
  if (appWindow) {
    try { nativeGeometry = await invoke<boolean>("window_geometry_loaded"); } catch { nativeGeometry = false; }
    void appWindow.onResized(() => scheduleWindowSave()).catch(() => { /* 忽略 */ });
    void appWindow.onMoved(() => scheduleWindowSave()).catch(() => { /* 忽略 */ });
    if (!nativeGeometry) restoreTask = restoreWindowGeometry();
  }
  renderHighlightRules();
  rebuildHighlightRules();
  renderCmdGroups();
  renderCmdList();
  renderPorts();
  syncAll();
  bindEvents();
  syncTriggerArm();

  void initSerialEvents();
  window.setInterval(() => { syncState(); syncStats(); if (state.log.on) syncLog(); }, 500);

  if (window.matchMedia) {
    const mq = window.matchMedia("(prefers-color-scheme: light)");
    const onChange = () => { if (state.cfg.theme === "system") applyLook(); };
    if (mq.addEventListener) mq.addEventListener("change", onChange);
  }

  if (appWindow) {
    if (!nativeGeometry && restoreTask) {
      await Promise.race([
        restoreTask,
        new Promise<void>((r) => window.setTimeout(r, 800))
      ]);
    }
    try { await invoke("show_main_window"); } catch {
      try { await appWindow.show(); } catch { /* 忽略 */ }
    }
    /* 原生侧修正过位置（比如换了显示器）时，把修正后的结果记下来 */
    void saveWindowGeometry();
    if (!nativeGeometry) {
      window.setTimeout(() => { void saveWindowGeometry(); }, 1200);
    }
  }

  if (isTauri && state.cfg.autoScan) void rescan(false);
  else { state.scanned = false; renderPorts(); }
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => { void init(); });
else void init();
