import fs from "node:fs";
import path from "node:path";
import process from "node:process";

const REPO_URL = "https://github.com/bnckmnlt/reonucleus";
const rawArg = process.argv[2]?.trim();
const outPath = process.argv[3]?.trim();

if (!rawArg) {
  console.error("Usage: node scripts/extract-release-notes.mjs <tag-or-version> [output-file]");
  process.exit(1);
}

const version = rawArg.replace(/^v/, "");
const tag = `v${version}`;
const changelogPath = path.join(process.cwd(), "CHANGELOG.md");

if (!fs.existsSync(changelogPath)) {
  console.error(`Missing ${changelogPath}`);
  process.exit(1);
}

const changelog = fs.readFileSync(changelogPath, "utf8").replace(/\r\n/g, "\n");
const headingRe = /^## \[([^\]]+)\](?:\s*-\s*[^\n]+)?$/gm;
const matches = Array.from(changelog.matchAll(headingRe));
const idx = matches.findIndex((m) => m[1] === version);

if (idx === -1) {
  console.error(`CHANGELOG.md does not contain a '## [${version}]' section for ${tag}`);
  process.exit(1);
}

const current = matches[idx];
const start = current.index + current[0].length;
const nextMatch = matches[idx + 1];
const rawSection = changelog.slice(start, nextMatch ? nextMatch.index : changelog.length);

// Stop before bottom Keep-a-Changelog link reference definitions (`[x.y.z]: https://...`)
const refLinkMatch = rawSection.match(/^\n*\[[^\]]+\]:\s*https?:\/\//m);
const body = (refLinkMatch ? rawSection.slice(0, refLinkMatch.index) : rawSection).trim();

if (!body) {
  console.error(`CHANGELOG.md section '## [${version}]' is empty`);
  process.exit(1);
}

const prevVersion = nextMatch ? nextMatch[1] : null;
const compareLine = prevVersion
  ? `**Full Changelog**: ${REPO_URL}/compare/v${prevVersion}...${tag}`
  : `**Release Tag**: ${REPO_URL}/releases/tag/${tag}`;

const notes = [
  body,
  "",
  "---",
  "",
  "### Assets & Quick Install",
  "",
  "| Platform | Portable Binary | Quick Start |",
  "| --- | --- | --- |",
  "| **Linux (`x86_64`)** | `reonucleus-linux-x64` | `chmod +x reonucleus-linux-x64 && mv reonucleus-linux-x64 ~/.local/bin/reonucleus` |",
  "| **Windows 10/11 (`x86_64`)** | `reonucleus-windows-x64.exe` | Double-click to run (uses built-in WebView2, zero prerequisites) |",
  "",
  "> **Updating**: On **v0.3.5+**, open **Settings (`Alt+,`) → About → Check for Updates** (or enable **Automatic updates**) to verify SHA-256 digests and update in place without closing active shells. Users on **v0.3.4 or earlier** should download this release once to enable the built-in self-updater.",
  "",
  compareLine,
  "",
].join("\n");

if (outPath) {
  fs.writeFileSync(path.resolve(process.cwd(), outPath), notes, "utf8");
} else {
  process.stdout.write(notes);
}
