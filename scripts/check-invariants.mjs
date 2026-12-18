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

if (errors.length > 0) {
  for (const err of errors) {
    console.error(`Invariant violation: ${err}`);
  }
  process.exit(1);
}

console.log(`Invariants OK (v${pkgVer})`);
