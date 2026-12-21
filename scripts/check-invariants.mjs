import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";

const root = process.cwd();
const errors = [];

function readText(relPath) {
  return fs.readFileSync(path.join(root, relPath), "utf8");
}

// 1. Manifest version parity (+ tag parity in CI)
const pkg = JSON.parse(readText("package.json"));
const tauriConf = JSON.parse(readText("src-tauri/tauri.conf.json"));
const cargoToml = readText("src-tauri/Cargo.toml");
const cargoMatch = cargoToml.match(/^\s*version\s*=\s*"([^"]+)"/m);

const pkgVer = typeof pkg.version === "string" ? pkg.version.trim() : "";
const tauriVer = typeof tauriConf.version === "string" ? tauriConf.version.trim() : "";
const cargoVer = cargoMatch ? cargoMatch[1].trim() : "";

if (!pkgVer || !tauriVer || !cargoVer || !(pkgVer === tauriVer && tauriVer === cargoVer)) {
  errors.push(
    `Version mismatch: package.json=${pkgVer || "<missing>"}, tauri.conf.json=${tauriVer || "<missing>"}, Cargo.toml=${cargoVer || "<missing>"}`
  );
}

const ghRef = process.env.GITHUB_REF ?? "";
if (ghRef.startsWith("refs/tags/v")) {
  const tagVer = ghRef.slice("refs/tags/v".length);
  if (tagVer !== pkgVer) {
    errors.push(`Git tag ${ghRef} does not match manifest version ${pkgVer}`);
  }
}

// 2. Wayland startup visibility invariant
for (const win of tauriConf?.app?.windows ?? []) {
  if (win && win.visible === false) {
    errors.push(
      `src-tauri/tauri.conf.json sets window "${win.label ?? "main"}" visible=false (stalls requestAnimationFrame on Wayland)`
    );
  }
}

// 3. CSS motion invariant
const stylesCss = readText("src/styles.css");
if (/\btransition\s*:\s*all\b|\btransition-all\b/.test(stylesCss)) {
  errors.push("src/styles.css uses 'transition: all' or 'transition-all'; transition explicit properties only");
}

// 4. Windows PowerShell 5.1 command safety (no '&&' in powershell.exe invocations)
for (const rel of ["src-tauri/src/installer.rs", "src-tauri/src/tools.rs"]) {
  const src = readText(rel);
  const psBlocks = src.matchAll(/Command::new\("powershell\.exe"\)[\s\S]{0,600}?;/g);
  for (const m of psBlocks) {
    if (m[0].includes("&&")) {
      errors.push(`${rel} passes '&&' inside a powershell.exe invocation (unsupported in Windows PowerShell 5.1)`);
    }
  }
}

// 5. Non-test Rust top-level helper reference check
const rustDir = path.join(root, "src-tauri/src");
const rustFiles = fs
  .readdirSync(rustDir)
  .filter((f) => f.endsWith(".rs"))
  .sort();

const nonTestSources = new Map();
for (const file of rustFiles) {
  const full = fs.readFileSync(path.join(rustDir, file), "utf8");
  const nonTest = full.split(/\n#\[cfg\(test\)\]\s*\n\s*mod\s+tests\b/)[0];
  nonTestSources.set(file, nonTest);
}
const allNonTest = Array.from(nonTestSources.values()).join("\n");

const topFnRe = /^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*[<(]/;
for (const [file, nonTest] of nonTestSources.entries()) {
  const lines = nonTest.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const match = lines[i].match(topFnRe);
    if (!match) continue;
    const fnName = match[1];
    if (fnName === "main") continue;

    // Inspect up to 2 preceding non-empty attribute lines
    let gated = false;
    let seen = 0;
    for (let j = i - 1; j >= 0 && seen < 2; j -= 1) {
      const prev = lines[j].trim();
      if (!prev || prev.startsWith("//")) continue;
      seen += 1;
      if (prev.startsWith("#[tauri::command]") || prev.startsWith("#[cfg(")) {
        gated = true;
        break;
      }
      if (!prev.startsWith("#[")) break;
    }
    if (gated) continue;

    const occurrences = allNonTest.match(new RegExp(`\\b${fnName}\\b`, "g")) ?? [];
    if (occurrences.length < 2) {
      errors.push(
        `src-tauri/src/${file}:${i + 1} defines ungated fn '${fnName}' with no non-test caller (gate with #[cfg(test)] or #[cfg(any(unix, test))])`
      );
    }
  }
}

// 6. CSS backdrop-filter scoping (prevent WebKitGTK CPU blur on .app-shell or solid surfaces)
const cssNoComments = stylesCss.replace(/\/\*[\s\S]*?\*\//g, "");
for (const m of cssNoComments.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
  const selectorRaw = m[1].trim();
  const body = m[2];
  if (!/\bbackdrop-filter\s*:/.test(body)) continue;
  const selectors = selectorRaw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  for (const sel of selectors) {
    if (!sel.startsWith(':root[data-surface="glass"]') || sel.includes(".app-shell")) {
      errors.push(
        `src/styles.css applies backdrop-filter on "${sel}" (scope strictly under :root[data-surface="glass"] and never on .app-shell)`
      );
    }
  }
}

// 7. Personal-path and secret-token leak scan across non-ignored repo files (including tests)
const leakPatterns = [
  /\/home\/(?!user\b|dev\b)[a-zA-Z0-9._-]+\//,
  /\/Users\/(?!user\b|dev\b)[a-zA-Z0-9._-]+\//,
  /C:\\Users\\(?!dev\b|user\b)[a-zA-Z0-9._-]+\\/,
  /\/mnt\/data\//,
  /[a-zA-Z0-9._%+-]+@gmail\./i,
  new RegExp(["ey", "J[A-Za-z0-9_-]{8,}\\.ey", "[JI][A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_+/=-]{6,}"].join("")),
  /(?:api_key|apikey|access_token|auth_token|secret|password|passwd)\s*[:=]\s*["'](?!\[REDACTED)[A-Za-z0-9_+/=.-]{12,}["']/i,
  new RegExp(["gh", "[pousr]_[A-Za-z0-9]{16,}"].join("")),
  new RegExp(["github_", "pat_[A-Za-z0-9_]{20,}"].join("")),
  new RegExp(["gl", "pat-[A-Za-z0-9_-]{16,}"].join("")),
  new RegExp(["xox", "[baprs]-[A-Za-z0-9-]{16,}"].join("")),
  new RegExp(["h", "f_[A-Za-z0-9]{16,}"].join("")),
  new RegExp(["np", "m_[A-Za-z0-9]{16,}"].join("")),
  new RegExp(["py", "pi-[A-Za-z0-9_-]{16,}"].join("")),
  new RegExp(["gs", "k_[A-Za-z0-9]{16,}"].join("")),
  new RegExp(["r", "8_[A-Za-z0-9]{16,}"].join("")),
  new RegExp(["AK", "IA[0-9A-Z]{16}"].join("")),
  new RegExp(["AS", "IA[0-9A-Z]{16}"].join("")),
  /BEGIN [A-Z ]*PRIVATE KEY/,
  new RegExp(["AI", "za[0-9A-Za-z_-]{20,}"].join("")),
  new RegExp(["\\bs", "k_(?:live|test)_[A-Za-z0-9]{16,}"].join("")),
  /\bsk-[A-Za-z0-9_-]{20,}/,
];
const binaryExts = new Set([".png", ".ico", ".jpg", ".jpeg", ".webp", ".woff", ".woff2", ".exe"]);
let repoFiles = [];
try {
  repoFiles = execFileSync("git", ["ls-files", "-co", "--exclude-standard"], {
    cwd: root,
    encoding: "utf8",
  })
    .split("\n")
    .map((f) => f.trim())
    .filter(Boolean);
} catch {
  repoFiles = [];
}
for (const rel of repoFiles) {
  if (rel === "scripts/check-invariants.mjs") continue;
  if (binaryExts.has(path.extname(rel).toLowerCase())) continue;
  const abs = path.join(root, rel);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) continue;
  const content = fs.readFileSync(abs, "utf8");
  for (const pat of leakPatterns) {
    if (pat.test(content)) {
      errors.push(`${rel} matched repo-safety leak pattern ${pat}`);
      break;
    }
  }
}

// 8. Ban external Unix kill/pkill/killall subprocesses (prevents procps-ng -1xxxxx -> -1 logout bug)
const bannedKillRe = /\bCommand::new\(\s*"(?:\/usr\/bin\/|\/bin\/)?(?:kill|pkill|killall)"\s*\)/;
for (const [file, nonTest] of nonTestSources.entries()) {
  if (bannedKillRe.test(nonTest)) {
    errors.push(
      `src-tauri/src/${file} spawns external kill/pkill/killall (use guarded POSIX killpg instead)`
    );
  }
}

// 9. Off-thread async #[tauri::command] invariant (prevent disk fsync / process spawn on main UI thread)
const syncCommandAllowlist = new Set([
  "pty_write", // Pure ~100ns in-memory bounded try_send (zero I/O; preserves FIFO IPC dispatch order)
  "set_display_refresh_rate", // Atomic store for PTY burst coalescing cadence (zero I/O)
  "force_quit_app",
  "pty_resize",
  "get_home_dir",
  "get_tool_install_state",
  "cancel_tool_install",
  "install_tools",
  "get_app_update_state",
  "install_app_update",
  "relaunch_app",
]);
const tauriCmdRe = /#\[tauri::command\]\s*(?:#\[[^\]]+\]\s*)*(?:pub(?:\([^)]*\))?\s+)?(async\s+)?fn\s+([a-zA-Z_][a-zA-Z0-9_]*)/g;
for (const [file, nonTest] of nonTestSources.entries()) {
  for (const m of nonTest.matchAll(tauriCmdRe)) {
    const isAsync = Boolean(m[1]);
    const fnName = m[2];
    if (!isAsync && !syncCommandAllowlist.has(fnName)) {
      errors.push(
        `src-tauri/src/${file} defines synchronous #[tauri::command] '${fnName}' (make it 'pub async fn' using tauri::async_runtime::spawn_blocking)`
      );
    }
  }
}

// 10. xterm canvas animation / will-change ban & exact @xterm version pin
if (pkg.dependencies?.["@xterm/xterm"] !== "5.5.0") {
  errors.push(
    `package.json must pin "@xterm/xterm" to exact "5.5.0" (got ${JSON.stringify(pkg.dependencies?.["@xterm/xterm"])})`
  );
}
if (pkg.dependencies?.["@xterm/addon-canvas"] !== "0.7.0") {
  errors.push(
    `package.json must pin "@xterm/addon-canvas" to exact "0.7.0" (got ${JSON.stringify(pkg.dependencies?.["@xterm/addon-canvas"])})`
  );
}
for (const m of cssNoComments.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
  const selectorRaw = m[1].trim();
  const body = m[2];
  if (!/\banimation(?:-name)?\s*:|\bwill-change\s*:/.test(body)) continue;
  const selectors = selectorRaw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  for (const sel of selectors) {
    if (/\.xterm-[a-z-]+-layer\b/.test(sel) || /\.terminal-xterm-host\b[^,{]*\bcanvas\b/.test(sel)) {
      errors.push(
        `src/styles.css applies animation or will-change on "${sel}" (triggers continuous CPU readbacks under WEBKIT_DISABLE_DMABUF_RENDERER=1)`
      );
    }
  }
}

// 11. SECURITY.md capability parity
const defaultCap = JSON.parse(readText("src-tauri/capabilities/default.json"));
const securityMd = readText("SECURITY.md");
for (const perm of defaultCap.permissions ?? []) {
  if (typeof perm !== "string") continue;
  const parts = perm.split(":");
  const token = parts.length > 2 ? parts[parts.length - 1] : perm;
  if (!securityMd.includes(token)) {
    errors.push(
      `SECURITY.md is missing capability token "${token}" from src-tauri/capabilities/default.json ("${perm}")`
    );
  }
}
if (securityMd.includes("is-maximized")) {
  errors.push(`SECURITY.md lists stale capability "is-maximized"`);
}

if (errors.length > 0) {
  for (const err of errors) {
    console.error(`Invariant violation: ${err}`);
  }
  process.exit(1);
}

console.log(`Invariants OK (v${pkgVer})`);
