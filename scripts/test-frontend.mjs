import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

async function loadModules() {
  const result = await build({
    stdin: {
      contents: [
        'export * as unicode15 from "./src/unicode15.ts";',
        'export * as shortcuts from "./src/shortcuts.ts";',
        'export * as treeUtils from "./src/treeUtils.ts";',
        'export * as themes from "./src/themes.ts";',
      ].join("\n"),
      resolveDir: rootDir,
      loader: "ts",
    },
    bundle: true,
    write: false,
    format: "esm",
    platform: "node",
    target: "node20",
  });
  const code = result.outputFiles[0].text;
  const encoded = Buffer.from(code, "utf8").toString("base64");
  return import(`data:text/javascript;base64,${encoded}`);
}

function decodeProps(props) {
  return {
    width: (props >> 1) & 3,
    join: (props & 1) === 1,
  };
}

function traceCluster(provider, codepoints) {
  let prev = 0;
  return codepoints.map((cp) => {
    const props = provider.charProperties(cp, prev);
    prev = props;
    return decodeProps(props);
  });
}

function assertSortedNonOverlapping(ranges, label) {
  assert.ok(ranges.length > 0, `${label} must not be empty`);
  let prevEnd = -1;
  for (const [start, end] of ranges) {
    assert.ok(
      Number.isInteger(start) && Number.isInteger(end),
      `${label} bounds must be integers: [${start}, ${end}]`
    );
    assert.ok(start <= end, `${label} range inverted: [${start}, ${end}]`);
    assert.ok(
      start > prevEnd,
      `${label} range out of order or overlapping: prevEnd=${prevEnd}, next=[${start}, ${end}]`
    );
    prevEnd = end;
  }
}

async function runTests(cases) {
  let passed = 0;
  const failures = [];
  for (const [name, fn] of cases) {
    try {
      await fn();
      passed += 1;
    } catch (err) {
      failures.push({ name, err });
    }
  }
  if (failures.length > 0) {
    for (const { name, err } of failures) {
      console.error(`FAIL ${name}: ${err instanceof Error ? err.message : String(err)}`);
    }
    console.error(`Frontend tests: ${passed} passed, ${failures.length} failed`);
    process.exit(1);
  }
  console.log(`Frontend tests OK (${passed} passed, 0 failed)`);
}

const { unicode15, shortcuts, treeUtils, themes } = await loadModules();
const { THEME_PRESETS, resolveXtermTheme } = themes;
const { COMBINING_RANGES, WIDE_RANGES, UNICODE_15_PROVIDER } = unicode15;
const {
  DEFAULT_SHORTCUTS,
  MAX_SHORTCUTS_IMPORT_BYTES,
  SHORTCUT_ACTION_IDS,
  buildShortcutsExportJson,
  normalizeShortcutCombo,
  parseShortcutsImportJson,
} = shortcuts;
const {
  MAX_RESTORED_PANES,
  accumulateWheelLines,
  computeRefreshTimings,
  createSession,
  diffRowRangeByHash,
  hashBufferRowData,
  parseSavedSessions,
  sanitizeSessionLabel,
  scanSyncOutputState,
} = treeUtils;

function makeConfig(shortcutOverrides = {}) {
  return {
    surface_style: "glass",
    opacity: 0.86,
    preset: "obsidian_glass",
    font_size: 14,
    font_family: "default",
    padding: 14,
    cursor_style: "bar",
    ai_backend: "ollama",
    ollama_model: "qwen3:1.7b",
    shell: null,
    ambient_gradient: true,
    gradient_intensity: 0.45,
    window_radius: 12,
    accent_override: null,
    onboarding_completed: true,
    shortcuts: shortcutOverrides,
    tui_mouse_selection: true,
    auto_update: false,
  };
}

await runTests([
  [
    "unicode15: COMBINING_RANGES and WIDE_RANGES are sorted and non-overlapping",
    () => {
      assert.equal(UNICODE_15_PROVIDER.version, "15");
      assertSortedNonOverlapping(COMBINING_RANGES, "COMBINING_RANGES");
      assertSortedNonOverlapping(WIDE_RANGES, "WIDE_RANGES");
    },
  ],
  [
    "unicode15: paperclip width is 2 so '  📎 1' occupies 6 columns",
    () => {
      assert.equal(UNICODE_15_PROVIDER.wcwidth(0x1f4ce), 2);
      const badge = "  \u{1F4CE} 1";
      const totalWidth = Array.from(badge).reduce(
        (sum, ch) => sum + UNICODE_15_PROVIDER.wcwidth(ch.codePointAt(0)),
        0
      );
      assert.equal(totalWidth, 6);
    },
  ],
  [
    "unicode15: box-drawing, bullet, braille, and Nerd Font PUA remain width 1",
    () => {
      assert.equal(UNICODE_15_PROVIDER.wcwidth(0x2500), 1); // ─
      assert.equal(UNICODE_15_PROVIDER.wcwidth(0x25cf), 1); // ●
      assert.equal(UNICODE_15_PROVIDER.wcwidth(0x280b), 1); // ⠋
      assert.equal(UNICODE_15_PROVIDER.wcwidth(0xe0b0), 1); // Nerd Font powerline
      assert.equal(UNICODE_15_PROVIDER.wcwidth(0x00), 0);
      assert.equal(UNICODE_15_PROVIDER.wcwidth(0x1f), 0);
      assert.equal(UNICODE_15_PROVIDER.wcwidth(0x7f), 0);
      assert.equal(UNICODE_15_PROVIDER.wcwidth(0x9f), 0);
      assert.equal(UNICODE_15_PROVIDER.wcwidth(0x0301), 0);
      assert.equal(UNICODE_15_PROVIDER.wcwidth(0x41), 1);
    },
  ],
  [
    "unicode15: VS16 widens warning and framed picture emojis to 2 joined cells",
    () => {
      assert.deepEqual(traceCluster(UNICODE_15_PROVIDER, [0x26a0, 0xfe0f]), [
        { width: 1, join: false },
        { width: 2, join: true },
      ]);
      assert.deepEqual(traceCluster(UNICODE_15_PROVIDER, [0x1f5bc, 0xfe0f]), [
        { width: 1, join: false },
        { width: 2, join: true },
      ]);
    },
  ],
  [
    "unicode15: ZWJ, skin tone, and flag pairs join into 2-cell clusters",
    () => {
      // 👨‍💻 (man technologist)
      assert.deepEqual(traceCluster(UNICODE_15_PROVIDER, [0x1f468, 0x200d, 0x1f4bb]), [
        { width: 2, join: false },
        { width: 2, join: true },
        { width: 2, join: true },
      ]);
      // 👍🏽 (thumbs up medium skin tone)
      assert.deepEqual(traceCluster(UNICODE_15_PROVIDER, [0x1f44d, 0x1f3fd]), [
        { width: 2, join: false },
        { width: 2, join: true },
      ]);
      // 🇺🇸 followed by 3rd regional indicator 🇬 starts a new 2-cell flag
      assert.deepEqual(traceCluster(UNICODE_15_PROVIDER, [0x1f1fa, 0x1f1f8, 0x1f1ec]), [
        { width: 2, join: false },
        { width: 2, join: true },
        { width: 2, join: false },
      ]);
    },
  ],
  [
    "unicode15: lone VS16 and ZWJ without preceding glyph stay width 0 unjoined",
    () => {
      assert.deepEqual(decodeProps(UNICODE_15_PROVIDER.charProperties(0xfe0f, 0)), {
        width: 0,
        join: false,
      });
      assert.deepEqual(decodeProps(UNICODE_15_PROVIDER.charProperties(0x200d, 0)), {
        width: 0,
        join: false,
      });
    },
  ],
  [
    "shortcuts: normalizeShortcutCombo canonicalizes modifier order and accepts F1..F12",
    () => {
      assert.equal(
        normalizeShortcutCombo("new_tab", "meta+shift+alt+ctrl+t"),
        "Ctrl+Alt+Shift+Meta+T"
      );
      assert.equal(normalizeShortcutCombo("settings", "alt + ,"), "Alt+,");
      assert.equal(normalizeShortcutCombo("history", "f1"), "F1");
      assert.equal(normalizeShortcutCombo("history", "F12"), "F12");
      assert.equal(normalizeShortcutCombo("history", "shift+f5"), "Shift+F5");
      assert.equal(normalizeShortcutCombo("history", "ctrl+o"), "Ctrl+O");
    },
  ],
  [
    "shortcuts: normalizeShortcutCombo rejects bare, Shift-only, reserved, and invalid combos",
    () => {
      assert.equal(normalizeShortcutCombo("new_tab", "T"), null);
      assert.equal(normalizeShortcutCombo("new_tab", "Enter"), null);
      assert.equal(normalizeShortcutCombo("new_tab", "Shift+T"), null);
      assert.equal(normalizeShortcutCombo("new_tab", "F0"), null);
      assert.equal(normalizeShortcutCombo("new_tab", "F13"), null);
      assert.equal(normalizeShortcutCombo("new_tab", "Ctrl+Alt+Shift+Q"), null);
      assert.equal(normalizeShortcutCombo("new_tab", "shift+alt+ctrl+q"), null);
      assert.equal(normalizeShortcutCombo("sessions", "Ctrl+O"), null);
      assert.equal(normalizeShortcutCombo("sessions", "ctrl+o"), null);
      assert.equal(normalizeShortcutCombo("unknown_action", "Ctrl+T"), null);
      assert.equal(normalizeShortcutCombo("new_tab", "Ctrl+Ctrl+T"), null);
      assert.equal(normalizeShortcutCombo("new_tab", "Ctrl+T+A"), null);
      assert.equal(normalizeShortcutCombo("new_tab", ""), null);
      assert.equal(normalizeShortcutCombo("new_tab", `Ctrl+${"A".repeat(30)}`), null);
      assert.equal(normalizeShortcutCombo("new_tab", "Ctrl+\u00e9"), null);
    },
  ],
  [
    "shortcuts: export and import round-trip yields sparse overrides",
    () => {
      const defaultExport = buildShortcutsExportJson(makeConfig(), "0.3.7");
      const defaultDoc = JSON.parse(defaultExport);
      assert.equal(defaultDoc.schema, "reonucleus.shortcuts");
      assert.equal(defaultDoc.version, 1);
      assert.equal(defaultDoc.app_version, "0.3.7");
      assert.equal(typeof defaultDoc.exported_at, "string");
      assert.equal(Object.keys(defaultDoc.shortcuts).length, SHORTCUT_ACTION_IDS.length);

      assert.deepEqual(parseShortcutsImportJson(defaultExport), {
        overrides: {},
        importedCount: SHORTCUT_ACTION_IDS.length,
        skippedCount: 0,
      });

      const customExport = buildShortcutsExportJson(
        makeConfig({
          new_tab: "Ctrl+Shift+T",
          settings: "F10",
          split_pane: DEFAULT_SHORTCUTS.split_pane.toLowerCase(),
        }),
        "0.3.7"
      );
      assert.deepEqual(parseShortcutsImportJson(customExport), {
        overrides: {
          new_tab: "Ctrl+Shift+T",
          settings: "F10",
        },
        importedCount: SHORTCUT_ACTION_IDS.length,
        skippedCount: 0,
      });
    },
  ],
  [
    "shortcuts: parseShortcutsImportJson skips invalid entries and strips prototype keys",
    () => {
      const payload =
        '{"schema":"reonucleus.shortcuts","version":1,"shortcuts":{' +
        '"__proto__":{"polluted":true},' +
        '"constructor":{"prototype":{"polluted":true}},' +
        '"prototype":{"polluted":true},' +
        '"new_tab":"shift+ctrl+t",' +
        '"split_pane":"alt+n",' +
        '"sessions":"Ctrl+O",' +
        '"history":42,' +
        '"bogus":"Ctrl+K"' +
        "}}";
      const res = parseShortcutsImportJson(payload);
      assert.deepEqual(res, {
        overrides: { new_tab: "Ctrl+Shift+T" },
        importedCount: 2,
        skippedCount: 3,
      });
      assert.equal(Object.hasOwn(res.overrides, "__proto__"), false);
      assert.equal(Object.hasOwn(res.overrides, "constructor"), false);
      assert.equal(Object.hasOwn(res.overrides, "prototype"), false);
      assert.equal({}.polluted, undefined);

      // Flat map without schema wrapper is also supported
      assert.deepEqual(parseShortcutsImportJson('{"ai_bar":"Ctrl+Alt+A"}'), {
        overrides: { ai_bar: "Ctrl+Alt+A" },
        importedCount: 1,
        skippedCount: 0,
      });
    },
  ],
  [
    "shortcuts: parseShortcutsImportJson enforces 64 KB cap and validates schema",
    () => {
      assert.throws(
        () => parseShortcutsImportJson(" ".repeat(MAX_SHORTCUTS_IMPORT_BYTES + 1)),
        /64 KB/
      );
      // Fewer than 65,536 JS chars, but > 65,536 UTF-8 bytes
      assert.throws(
        () => parseShortcutsImportJson("\u00e9".repeat(MAX_SHORTCUTS_IMPORT_BYTES / 2 + 1)),
        /64 KB/
      );
      assert.throws(() => parseShortcutsImportJson("{not json"), /Invalid JSON/);
      assert.throws(() => parseShortcutsImportJson("[]"), /JSON object/);
      assert.throws(
        () => parseShortcutsImportJson('{"schema":"other","version":1,"shortcuts":{}}'),
        /Unsupported shortcuts file schema/
      );
      assert.throws(
        () => parseShortcutsImportJson('{"schema":"reonucleus.shortcuts","version":2,"shortcuts":{}}'),
        /Unsupported shortcuts file schema/
      );
      assert.throws(
        () => parseShortcutsImportJson('{"schema":"reonucleus.shortcuts","version":1}'),
        /missing shortcuts map/
      );
      assert.throws(
        () => parseShortcutsImportJson('{"schema":"reonucleus.shortcuts","version":1,"shortcuts":{"sessions":"Ctrl+O"}}'),
        /No valid Reonucleus shortcuts/
      );
    },
  ],
  [
    "shortcuts: normalizeShortcutCombo rejects prototype keys and maps Rust aliases",
    () => {
      assert.equal(normalizeShortcutCombo("new_tab", "Ctrl+constructor"), null);
      assert.equal(normalizeShortcutCombo("new_tab", "constructor+Ctrl+T"), null);
      assert.equal(normalizeShortcutCombo("new_tab", "Ctrl+__proto__"), null);
      assert.equal(normalizeShortcutCombo("new_tab", "Cmd + Return"), "Meta+Enter");
      assert.equal(normalizeShortcutCombo("new_tab", "Option+Up"), "Alt+ArrowUp");
    },
  ],
  [
    "unicode15: copyright/registered VS16 widen to 2 and ZWJ+VS15 does not widen",
    () => {
      assert.deepEqual(traceCluster(UNICODE_15_PROVIDER, [0x00a9, 0xfe0f]), [
        { width: 1, join: false },
        { width: 2, join: true },
      ]);
      assert.deepEqual(traceCluster(UNICODE_15_PROVIDER, [0x00ae, 0xfe0f]), [
        { width: 1, join: false },
        { width: 2, join: true },
      ]);
      assert.deepEqual(traceCluster(UNICODE_15_PROVIDER, [0x1f468, 0x200d, 0xfe0e]), [
        { width: 2, join: false },
        { width: 2, join: true },
        { width: 2, join: true },
      ]);
      assert.deepEqual(traceCluster(UNICODE_15_PROVIDER, [0x0061, 0x200d, 0xfe0e]), [
        { width: 1, join: false },
        { width: 1, join: true },
        { width: 1, join: true },
      ]);
    },
  ],
  [
    "shortcuts: shared cross-language fixture cases match Rust normalization",
    () => {
      const fixturePath = path.join(rootDir, "scripts/fixtures/shortcuts-cases.json");
      const fixture = JSON.parse(fs.readFileSync(fixturePath, "utf8"));
      for (const entry of fixture.valid) {
        assert.equal(
          normalizeShortcutCombo(entry.action, entry.input),
          entry.expected,
          `valid fixture failed: ${entry.action} <- ${entry.input}`
        );
      }
      for (const entry of fixture.invalid) {
        assert.equal(
          normalizeShortcutCombo(entry.action, entry.input),
          null,
          `invalid fixture unexpectedly accepted (${entry.reason}): ${entry.action} <- ${entry.input}`
        );
      }
    },
  ],
  [
    "syncOutput: scanSyncOutputState detects DEC Mode 2026 markers across all chunk split boundaries",
    () => {
      const startMarker = "\x1b[?2026h";
      const endMarker = "\x1b[?2026l";
      for (let split = 1; split < startMarker.length; split += 1) {
        const s1 = scanSyncOutputState("", "pre" + startMarker.slice(0, split), false);
        assert.equal(s1.inSync, false);
        const s2 = scanSyncOutputState(s1.nextTail, startMarker.slice(split) + "body", s1.inSync);
        assert.equal(s2.inSync, true, `failed start split at ${split}`);
        // Subsequent plain chunks do not re-trigger or lose state
        const s3 = scanSyncOutputState(s2.nextTail, "more-output", s2.inSync);
        assert.equal(s3.inSync, true);
      }
      for (let split = 1; split < endMarker.length; split += 1) {
        const e1 = scanSyncOutputState("", "frame" + endMarker.slice(0, split), true);
        assert.equal(e1.inSync, true);
        const e2 = scanSyncOutputState(e1.nextTail, endMarker.slice(split) + "post", e1.inSync);
        assert.equal(e2.inSync, false, `failed end split at ${split}`);
      }
    },
  ],
  [
    "refreshRate: computeRefreshTimings adapts Mode 2026 hold window to native display Hz",
    () => {
      assert.equal(computeRefreshTimings(60).syncMaxHoldMs, 33);
      assert.equal(computeRefreshTimings(120).syncMaxHoldMs, 17);
      assert.equal(computeRefreshTimings(144).syncMaxHoldMs, 14);
      assert.equal(computeRefreshTimings(240).syncMaxHoldMs, 12);
      assert.equal(computeRefreshTimings(NaN).hz, 60);
    },
  ],
  [
    "smoothScroll: accumulateWheelLines preserves sub-line trackpad deltas and resets on reversal",
    () => {
      // Small trackpad ticks accumulate smoothly without jumping 1 full line per 8px tick
      const t1 = accumulateWheelLines(0, 8, 0, 20);
      assert.equal(t1.lines, 0);
      assert.equal(t1.remainderPx, 8);
      const t2 = accumulateWheelLines(t1.remainderPx, 8, 0, 20);
      assert.equal(t2.lines, 0);
      assert.equal(t2.remainderPx, 16);
      const t3 = accumulateWheelLines(t2.remainderPx, 8, 0, 20);
      assert.equal(t3.lines, 1);
      assert.equal(t3.remainderPx, 4);
      // Reversing direction clears positive remainder immediately
      const rev = accumulateWheelLines(t3.remainderPx, -20, 0, 20);
      assert.equal(rev.lines, -1);
      assert.equal(rev.remainderPx, 0);
      // Line mode clamps to +-6
      assert.equal(accumulateWheelLines(0, 12, 1, 20).lines, 6);
    },
  ],
  [
    "canvasDiff: hashBufferRowData and diffRowRangeByHash skip unchanged TUI rows and split spans",
    () => {
      const makeRow = (chars, fg = 0x00ffffff, bg = 0) => {
        const data = new Uint32Array(chars.length * 3);
        for (let i = 0; i < chars.length; i += 1) {
          data[i * 3] = (1 << 22) | chars.charCodeAt(i);
          data[i * 3 + 1] = fg;
          data[i * 3 + 2] = bg;
        }
        return { _data: data };
      };

      const rows = [
        makeRow("● Orchestrating step 0041 · ctx 42k/1M"),
        makeRow("  Static markdown line 1              "),
        makeRow("  Static markdown line 2              "),
        makeRow("  Static markdown line 3              "),
        makeRow("> Prompt input ready                  "),
      ];
      const cols = 38;
      const prevHashes = new Int32Array(rows.length);

      // Initial render: all 5 rows are dirty -> single [0, 4] span
      const initialSpans = diffRowRangeByHash(rows, cols, 0, 4, prevHashes);
      assert.deepEqual(initialSpans, [[0, 4]]);

      // Identical TUI redraw frame: 0 dirty spans!
      const repeatSpans = diffRowRangeByHash(rows, cols, 0, 4, prevHashes);
      assert.deepEqual(repeatSpans, []);

      // Spinner updates row 0 and footer updates row 4 while rows 1..3 stay unchanged -> 2 surgical 1-row spans!
      rows[0] = makeRow("⠙ Orchestrating step 0042 · ctx 42k/1M");
      rows[4] = makeRow("> Typing...                           ");
      const spinnerSpans = diffRowRangeByHash(rows, cols, 0, 4, prevHashes);
      assert.deepEqual(spinnerSpans, [
        [0, 0],
        [4, 4],
      ]);

      // Combined grapheme or extended underline attribute changes invalidate the row hash
      const combA = { _data: rows[1]._data, _combined: { 2: "📎" } };
      const combB = { _data: rows[1]._data, _combined: { 2: "🚀" } };
      assert.notEqual(
        hashBufferRowData(combA, cols),
        hashBufferRowData(combB, cols)
      );

      // OSC 8 hyperlink urlId changes invalidate the row hash even when ext flags match
      const linkA = { _data: rows[1]._data, _extendedAttrs: { 1: { ext: 0, urlId: 1 } } };
      const linkB = { _data: rows[1]._data, _extendedAttrs: { 1: { ext: 0, urlId: 2 } } };
      assert.notEqual(
        hashBufferRowData(linkA, cols),
        hashBufferRowData(linkB, cols)
      );
    },
  ],
  [
    "themes: resolveXtermTheme supplies opaque #RRGGBB base swatch across all presets for 4.5:1 contrast",
    () => {
      const presetIds = Object.keys(THEME_PRESETS);
      assert.ok(presetIds.length >= 8);
      for (const id of presetIds) {
        const resolved = resolveXtermTheme(id);
        assert.match(resolved.background, /^#[0-9a-fA-F]{6}$/);
        assert.equal(resolved.background, THEME_PRESETS[id].swatches[0]);
      }
    },
  ],
  [
    "xtermContract: pinned @xterm/xterm BufferLine and @xterm/addon-canvas TextRenderLayer contracts hold",
    async () => {
      globalThis.self = globalThis;
      const xtermMod = await import("@xterm/xterm");
      const Terminal = xtermMod.Terminal ?? xtermMod.default?.Terminal;
      const canvasMod = await import("@xterm/addon-canvas");
      const CanvasAddon = canvasMod.CanvasAddon ?? canvasMod.default?.CanvasAddon;

      const term = new Terminal({ rows: 4, cols: 20, allowProposedApi: true });
      try {
        await new Promise((resolve) =>
          term.write("Hello \x1b[31mWorld\x1b[0m\r\nRow2", resolve)
        );
        const line0 = term._core._bufferService.buffer.lines.get(0);
        const line1 = term._core._bufferService.buffer.lines.get(1);
        assert.ok(line0._data instanceof Uint32Array);
        assert.equal(line0._data.length, 20 * 3);
        assert.equal("_combined" in line0, true);
        assert.equal("_extendedAttrs" in line0, true);
        assert.notEqual(
          hashBufferRowData(line0, 20),
          hashBufferRowData(line1, 20)
        );
        const prev = new Int32Array(2);
        assert.deepEqual(
          diffRowRangeByHash([line0, line1], 20, 0, 1, prev),
          [[0, 1]]
        );
        assert.deepEqual(
          diffRowRangeByHash([line0, line1], 20, 0, 1, prev),
          []
        );
      } finally {
        term.dispose();
      }

      const addon = new CanvasAddon();
      assert.equal(typeof addon.activate, "function");
      assert.equal(typeof addon.clearTextureAtlas, "function");

      const addonSrc = fs.readFileSync(
        path.join(rootDir, "node_modules/@xterm/addon-canvas/lib/addon-canvas.js"),
        "utf8"
      );
      for (const token of [
        "_renderLayers",
        "handleGridChanged",
        "handleSelectionChanged",
        "_drawForeground",
        "_forEachCell",
        "_drawChars",
        "_clipRow",
        "_bufferService",
        "_decorationService",
        "clearTextureAtlas",
        "_setTransparency",
      ]) {
        assert.ok(
          addonSrc.includes(token),
          `@xterm/addon-canvas bundle missing expected adapter token "${token}"`
        );
      }
    },
  ],
  [
    "sessions: sanitizeSessionLabel and parseSavedSessions strip control chars, clamp lengths, validate IDs, and cap restored panes",
    () => {
      assert.equal(
        sanitizeSessionLabel("  My\x07\x1b\nTab\x7f\u009fName  ", 48),
        "My Tab Name"
      );
      assert.equal(
        sanitizeSessionLabel("Dev \u202e\u2066API\u2069 Shell", 48),
        "Dev API Shell"
      );

      const rocket = sanitizeSessionLabel("🚀".repeat(30), 10);
      assert.equal(Array.from(rocket).length, 10);
      assert.equal(rocket.isWellFormed(), true);

      assert.equal(createSession("\x07  \n").name, "main");

      // Strips control chars from session name & tab title, and skips tabs with unsafe pane IDs
      const sanitized = parseSavedSessions(
        JSON.stringify({
          activeSessionId: "sess-1",
          sessions: [
            {
              id: "sess-1",
              name: "  Work\x07\x1bSpace\n",
              activeTabId: "tab-ok",
              tabs: [
                {
                  id: "tab-bad-space",
                  title: "Bad1",
                  activePaneId: "pane with space",
                  root: { type: "leaf", paneId: "pane with space" },
                },
                {
                  id: "tab-bad-nul",
                  title: "Bad2",
                  activePaneId: "pane\x00",
                  root: { type: "leaf", paneId: "pane\x00" },
                },
                {
                  id: "tab-ok",
                  title: "\x1bShell\x07\nOne\x7f",
                  activePaneId: "pane-1",
                  root: { type: "leaf", paneId: "pane-1" },
                },
              ],
            },
          ],
        })
      );
      assert.ok(sanitized);
      assert.equal(sanitized.sessions.length, 1);
      assert.equal(sanitized.sessions[0].name, "Work Space");
      assert.equal(sanitized.sessions[0].tabs.length, 1);
      assert.equal(sanitized.sessions[0].tabs[0].title, "Shell One");

      // Clamps out-of-range split ratios and skips tabs that reuse an existing paneId
      const ratioAndDup = parseSavedSessions(
        JSON.stringify({
          activeSessionId: "sess-r",
          sessions: [
            {
              id: "sess-r",
              name: "Splits",
              activeTabId: "tab-r1",
              tabs: [
                {
                  id: "tab-r1",
                  title: "SplitTab",
                  activePaneId: "pane-a",
                  root: {
                    type: "split",
                    id: "split-r1",
                    direction: "horizontal",
                    ratio: 9.5,
                    first: { type: "leaf", paneId: "pane-a" },
                    second: { type: "leaf", paneId: "pane-b" },
                  },
                },
                {
                  id: "tab-dup-pane",
                  title: "DupPane",
                  activePaneId: "pane-a",
                  root: { type: "leaf", paneId: "pane-a" },
                },
              ],
            },
          ],
        })
      );
      assert.ok(ratioAndDup);
      assert.equal(ratioAndDup.sessions[0].tabs.length, 1);
      assert.equal(ratioAndDup.sessions[0].tabs[0].root.ratio, 0.9);

      // Rejects unsafe session IDs
      assert.equal(
        parseSavedSessions(
          JSON.stringify({
            activeSessionId: "sess with space",
            sessions: [
              {
                id: "sess with space",
                name: "Bad",
                activeTabId: "tab-1",
                tabs: [
                  {
                    id: "tab-1",
                    title: "Tab",
                    activePaneId: "pane-1",
                    root: { type: "leaf", paneId: "pane-1" },
                  },
                ],
              },
            ],
          })
        ),
        null
      );

      // Rejects split trees deeper than 16 levels
      let deepNode = { type: "leaf", paneId: "pane-deep-leaf" };
      for (let i = 0; i < 17; i += 1) {
        deepNode = {
          type: "split",
          id: `split-${i}`,
          direction: "horizontal",
          ratio: 0.5,
          first: deepNode,
          second: { type: "leaf", paneId: `pane-side-${i}` },
        };
      }
      assert.equal(
        parseSavedSessions(
          JSON.stringify({
            activeSessionId: "sess-deep",
            sessions: [
              {
                id: "sess-deep",
                name: "Deep",
                activeTabId: "tab-deep",
                tabs: [
                  {
                    id: "tab-deep",
                    title: "DeepTab",
                    activePaneId: "pane-deep-leaf",
                    root: deepNode,
                  },
                ],
              },
            ],
          })
        ),
        null
      );

      // Caps total restored leaf panes across tabs/sessions at MAX_RESTORED_PANES (48)
      assert.equal(MAX_RESTORED_PANES, 48);
      const makeTab = (idx) => ({
        id: `tab-${idx}`,
        title: `Tab ${idx}`,
        activePaneId: `pane-${idx}`,
        root: { type: "leaf", paneId: `pane-${idx}` },
      });
      const capped = parseSavedSessions(
        JSON.stringify({
          activeSessionId: "sess-a",
          sessions: [
            {
              id: "sess-a",
              name: "Session A",
              activeTabId: "tab-0",
              tabs: Array.from({ length: 30 }, (_, i) => makeTab(i)),
            },
            {
              id: "sess-b",
              name: "Session B",
              activeTabId: "tab-30",
              tabs: Array.from({ length: 30 }, (_, i) => makeTab(30 + i)),
            },
          ],
        })
      );
      assert.ok(capped);
      const countLeaves = (node) =>
        node.type === "leaf"
          ? 1
          : countLeaves(node.first) + countLeaves(node.second);
      const restoredPaneIds = capped.sessions.flatMap((s) =>
        s.tabs.map((t) => t.activePaneId)
      );
      const totalLeaves = capped.sessions.reduce(
        (sum, s) => sum + s.tabs.reduce((ts, t) => ts + countLeaves(t.root), 0),
        0
      );
      assert.equal(totalLeaves, MAX_RESTORED_PANES);
      assert.equal(restoredPaneIds.length, 48);
      assert.equal(restoredPaneIds[0], "pane-0");
      assert.equal(restoredPaneIds[47], "pane-47");
    },
  ],
]);
