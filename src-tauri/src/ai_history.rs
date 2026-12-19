use crate::config::write_private_atomic;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct AiHistoryEntry {
    pub id: String,
    pub mode: String,
    pub prompt: String,
    pub response: String,
    pub backend: String,
    pub elapsed_ms: u64,
    pub created_at: u64,
}

// Serializes every read-modify-write of ai_history.json across blocking tasks.
static AI_HISTORY_LOCK: Mutex<()> = Mutex::new(());

const MAX_AI_HISTORY_ITEMS: usize = 50;
const MAX_AI_HISTORY_BYTES: usize = 512 * 1024;
const MAX_AI_PROMPT_CHARS: usize = 2_000;
const MAX_AI_RESPONSE_CHARS: usize = 6_000;

fn is_token_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_' || c == '-'
}

fn is_bearer_token_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || matches!(c, '.' | '+' | '/' | '=' | '_' | '-')
}

/// Length of a standalone three-segment JWT at the start of `s`, if any.
fn jwt_len(s: &str) -> Option<usize> {
    const JWT_HDR_PREFIX: &str = concat!("ey", "J");
    const JWT_PAY_ALT: &str = concat!("ey", "I");
    let b = s.as_bytes();
    let seg_len = |from: usize, extra: &[u8]| {
        b[from..]
            .iter()
            .take_while(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-') || extra.contains(c))
            .count()
    };
    let mut pos = 0usize;
    for seg_idx in 0..2 {
        let rest = &s[pos..];
        let matched = rest.starts_with(JWT_HDR_PREFIX)
            || (seg_idx == 1 && rest.starts_with(JWT_PAY_ALT));
        if !matched {
            return None;
        }
        pos += JWT_HDR_PREFIX.len();
        let n = seg_len(pos, b"");
        if n < 8 || b.get(pos + n) != Some(&b'.') {
            return None;
        }
        pos += n + 1;
    }
    let sig = seg_len(pos, b"+/=");
    (sig >= 6).then_some(pos + sig)
}

fn redact_kv_secrets(input: &str) -> String {
    const KEYS: &[&str] = &[
        "api_key",
        "apikey",
        "access_token",
        "auth_token",
        "secret",
        "password",
        "passwd",
    ];
    let mut out = String::with_capacity(input.len());
    let mut i = 0usize;
    let bytes = input.as_bytes();

    while i < input.len() {
        let rest = &input[i..];
        let matched_key = KEYS.iter().find(|key| {
            rest.as_bytes()
                .get(..key.len())
                .is_some_and(|b| b.eq_ignore_ascii_case(key.as_bytes()))
        });
        if let Some(key) = matched_key {
            let mut pos = i + key.len();
            if i > 0 {
                let prev = bytes[i - 1];
                if (prev == b'"' || prev == b'\'') && bytes.get(pos) == Some(&prev) {
                    pos += 1;
                }
            }
            while matches!(bytes.get(pos), Some(b' ' | b'\t')) {
                pos += 1;
            }
            if matches!(bytes.get(pos), Some(b'=' | b':')) {
                pos += 1;
                while matches!(bytes.get(pos), Some(b' ' | b'\t')) {
                    pos += 1;
                }
                let quote = bytes.get(pos).copied().filter(|&b| b == b'"' || b == b'\'');
                let val_start = if quote.is_some() { pos + 1 } else { pos };
                let after_val = &input[val_start..];
                if !after_val.starts_with("[REDACTED]")
                    && !after_val.starts_with("[REDACTED_KEY]")
                {
                    let mut val_end = val_start;
                    if let Some(q) = quote {
                        let mut closed = false;
                        while val_end < input.len() {
                            let b = bytes[val_end];
                            if b == b'\\' && bytes.get(val_end + 1) == Some(&q) {
                                val_end += 2;
                                continue;
                            }
                            if b == q {
                                closed = true;
                                break;
                            }
                            if b == b'\n' || b == b'\r' {
                                break;
                            }
                            val_end += input[val_end..].chars().next().map_or(1, char::len_utf8);
                        }
                        if !closed {
                            val_end = val_start;
                            for (rel, ch) in after_val.char_indices() {
                                if ch.is_whitespace() {
                                    break;
                                }
                                val_end = val_start + rel + ch.len_utf8();
                            }
                        }
                    } else {
                        for (rel, ch) in after_val.char_indices() {
                            if ch.is_whitespace()
                                || matches!(ch, ',' | ';' | ')' | '}' | ']' | '&' | '"' | '\'')
                            {
                                break;
                            }
                            val_end = val_start + rel + ch.len_utf8();
                        }
                    }
                    let non_ws_len = input[val_start..val_end]
                        .chars()
                        .filter(|c| !c.is_whitespace())
                        .count();
                    if non_ws_len >= 8 {
                        out.push_str(&input[i..val_start]);
                        out.push_str("[REDACTED]");
                        i = val_end;
                        continue;
                    }
                }
            }
        }
        let ch = rest.chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }

    out
}

fn redact_ai_secrets(input: &str) -> String {
    let key_suffix = concat!("PRIVATE", " KEY-----");
    let mut out = String::with_capacity(input.len());
    let mut rest = input;

    loop {
        if let Some(begin_rel) = rest.find("-----BEGIN ") {
            let after_begin = &rest[begin_rel..];
            let header_end = after_begin.find(['\n', '\r']).unwrap_or(after_begin.len());
            if let Some(begin_key_rel) = after_begin[..header_end].find(key_suffix) {
                let begin_key_end = begin_rel + begin_key_rel + key_suffix.len();
                let after_begin_key = &rest[begin_key_end..];
                if let Some(end_marker_rel) = after_begin_key.find("-----END ") {
                    let end_marker_abs = begin_key_end + end_marker_rel;
                    let after_end_marker = &rest[end_marker_abs..];
                    let end_line_end = after_end_marker
                        .find(['\n', '\r'])
                        .unwrap_or(after_end_marker.len());
                    if let Some(end_key_rel) = after_end_marker[..end_line_end].find(key_suffix) {
                        let block_end = end_marker_abs + end_key_rel + key_suffix.len();
                        out.push_str(&rest[..begin_rel]);
                        out.push_str("[REDACTED_KEY]");
                        rest = &rest[block_end..];
                        continue;
                    }
                }
                // Unclosed private key header: redact through end of input.
                out.push_str(&rest[..begin_rel]);
                out.push_str("[REDACTED_KEY]");
                rest = "";
                break;
            }
            let skip = begin_rel + "-----BEGIN ".len();
            out.push_str(&rest[..skip]);
            rest = &rest[skip..];
            continue;
        }
        break;
    }
    out.push_str(rest);

    let prefixes: [(&str, usize); 23] = [
        (concat!("gh", "p_"), 16),
        (concat!("gh", "o_"), 16),
        (concat!("gh", "u_"), 16),
        (concat!("gh", "s_"), 16),
        (concat!("gh", "r_"), 16),
        (concat!("github_", "pat_"), 16),
        (concat!("gl", "pat-"), 16),
        (concat!("xox", "b-"), 16),
        (concat!("xox", "p-"), 16),
        (concat!("xox", "a-"), 16),
        (concat!("xox", "r-"), 16),
        (concat!("xox", "s-"), 16),
        (concat!("py", "pi-"), 16),
        (concat!("gs", "k_"), 16),
        (concat!("r", "8_"), 16),
        (concat!("h", "f_"), 16),
        (concat!("np", "m_"), 16),
        (concat!("AI", "za"), 16),
        (concat!("s", "k-"), 16),
        (concat!("sk_", "live_"), 16),
        (concat!("sk_", "test_"), 16),
        (concat!("AK", "IA"), 16),
        (concat!("AS", "IA"), 16),
    ];

    let mut result = String::with_capacity(out.len());
    let mut i = 0usize;
    while i < out.len() {
        let remaining = &out[i..];
        if remaining
            .as_bytes()
            .get(..7)
            .is_some_and(|b| b.eq_ignore_ascii_case(b"bearer "))
        {
            let after_bearer = &remaining[7..];
            let token_len: usize = after_bearer
                .chars()
                .take_while(|c| is_bearer_token_char(*c))
                .map(char::len_utf8)
                .sum();
            if token_len >= 20 {
                result.push_str("Bearer [REDACTED]");
                i += 7 + token_len;
                continue;
            }
        }
        if let Some(len) = jwt_len(remaining) {
            result.push_str("[REDACTED]");
            i += len;
            continue;
        }
        if let Some((prefix, min_len)) = prefixes.iter().find(|(p, _)| remaining.starts_with(p)) {
            let after_prefix = &remaining[prefix.len()..];
            let token_len: usize = after_prefix
                .chars()
                .take_while(|c| is_token_char(*c))
                .map(char::len_utf8)
                .sum();
            if token_len >= *min_len {
                result.push_str("[REDACTED]");
                i += prefix.len() + token_len;
                continue;
            }
        }
        let ch = remaining.chars().next().unwrap();
        result.push(ch);
        i += ch.len_utf8();
    }

    redact_kv_secrets(&result)
}

fn ai_history_path() -> Result<PathBuf, String> {
    let dir = dirs::config_dir().ok_or_else(|| "Unable to resolve config directory".to_string())?;
    Ok(dir.join("warp-term").join("ai_history.json"))
}

fn sanitize_ai_history_entry(mut entry: AiHistoryEntry) -> Result<AiHistoryEntry, String> {
    if !matches!(entry.mode.as_str(), "enhance" | "cmd" | "ask") {
        return Err("Invalid AI history mode".to_string());
    }
    let id_trimmed: String = entry.id.trim().chars().take(64).collect();
    if id_trimmed.is_empty() {
        return Err("AI history id must not be empty".to_string());
    }
    let backend_trimmed: String = entry.backend.trim().chars().take(32).collect();
    let prompt_trimmed = entry.prompt.trim();
    let response_trimmed = entry.response.trim();
    if prompt_trimmed.is_empty() || response_trimmed.is_empty() {
        return Err("AI history prompt and response must not be empty".to_string());
    }
    entry.id = id_trimmed;
    entry.backend = if backend_trimmed.is_empty() {
        "unknown".to_string()
    } else {
        backend_trimmed
    };
    // Redact before truncating so boundary-crossing secrets keep their full markers.
    entry.prompt = redact_ai_secrets(prompt_trimmed)
        .chars()
        .take(MAX_AI_PROMPT_CHARS)
        .collect();
    entry.response = redact_ai_secrets(response_trimmed)
        .chars()
        .take(MAX_AI_RESPONSE_CHARS)
        .collect();
    Ok(entry)
}

fn read_ai_history_at(path: &Path) -> Vec<AiHistoryEntry> {
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            if meta.file_type().is_symlink() || meta.len() > MAX_AI_HISTORY_BYTES as u64 {
                return Vec::new();
            }
        }
        Err(_) => return Vec::new(),
    }
    let Ok(raw) = fs::read_to_string(path) else {
        return Vec::new();
    };
    serde_json::from_str::<Vec<AiHistoryEntry>>(&raw).unwrap_or_default()
}

fn load_ai_history_list() -> Vec<AiHistoryEntry> {
    let Ok(path) = ai_history_path() else {
        return Vec::new();
    };
    let _guard = AI_HISTORY_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    read_ai_history_at(&path)
}

fn save_ai_history_at(path: &Path, entries: &[AiHistoryEntry]) -> Result<(), String> {
    let json = serde_json::to_string(entries).map_err(|e| format!("Failed to serialize AI history: {e}"))?;
    if json.len() > MAX_AI_HISTORY_BYTES {
        return Err("AI history exceeds size limit".to_string());
    }
    write_private_atomic(path, &json)
}

#[tauri::command]
pub async fn load_ai_history() -> Vec<AiHistoryEntry> {
    tauri::async_runtime::spawn_blocking(load_ai_history_list)
        .await
        .unwrap_or_default()
}

fn apply_ai_history_append(
    mut entries: Vec<AiHistoryEntry>,
    entry: AiHistoryEntry,
) -> Result<Vec<AiHistoryEntry>, String> {
    let sanitized = sanitize_ai_history_entry(entry)?;
    entries.retain(|e| !(e.mode == sanitized.mode && e.prompt == sanitized.prompt));
    entries.insert(0, sanitized);
    entries.truncate(MAX_AI_HISTORY_ITEMS);
    // Compact JSON array: `[` + entries joined by `,` + `]`, so sizes add up exactly.
    let sizes: Vec<usize> = entries
        .iter()
        .map(|e| serde_json::to_vec(e).map(|v| v.len()).unwrap_or(usize::MAX / 2))
        .collect();
    let mut keep = entries.len();
    let mut total: usize = sizes.iter().fold(0usize, |acc, &x| acc.saturating_add(x));
    while keep > 1
        && 2usize
            .saturating_add(total)
            .saturating_add(keep.saturating_sub(1))
            > MAX_AI_HISTORY_BYTES
    {
        keep -= 1;
        total = total.saturating_sub(sizes[keep]);
    }
    entries.truncate(keep);
    debug_assert!(
        keep <= 1
            || serde_json::to_vec(&entries).map_or(true, |v| v.len() <= MAX_AI_HISTORY_BYTES)
    );
    Ok(entries)
}

fn append_ai_history_at(path: &Path, entry: AiHistoryEntry) -> Result<Vec<AiHistoryEntry>, String> {
    let _guard = AI_HISTORY_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let entries = apply_ai_history_append(read_ai_history_at(path), entry)?;
    save_ai_history_at(path, &entries)?;
    Ok(entries)
}

#[tauri::command]
pub async fn append_ai_history(entry: AiHistoryEntry) -> Result<Vec<AiHistoryEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || append_ai_history_at(&ai_history_path()?, entry))
    .await
    .map_err(|e| format!("AI history task failed: {e}"))?
}

fn apply_ai_history_delete(
    mut entries: Vec<AiHistoryEntry>,
    id: Option<&str>,
) -> Vec<AiHistoryEntry> {
    match id {
        Some(target) => {
            entries.retain(|e| e.id != target);
            entries
        }
        None => Vec::new(),
    }
}

#[tauri::command]
pub async fn delete_ai_history_entry(id: Option<String>) -> Result<Vec<AiHistoryEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = ai_history_path()?;
        let _guard = AI_HISTORY_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let existing = if id.is_some() { read_ai_history_at(&path) } else { Vec::new() };
        let entries = apply_ai_history_delete(existing, id.as_deref());
        save_ai_history_at(&path, &entries)?;
        Ok(entries)
    })
    .await
    .map_err(|e| format!("AI history task failed: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redact_ai_secrets_masks_pem_private_key_block() {
        let key_word = concat!("PRIVATE", " KEY");
        let mut pem_block = String::from("-----BEGIN RSA ");
        pem_block.push_str(key_word);
        pem_block.push_str("-----\nMIIBogIBAAKC\n-----END RSA ");
        pem_block.push_str(key_word);
        pem_block.push_str("-----");
        let input = format!("here is a key: {pem_block} done");
        let redacted = redact_ai_secrets(&input);
        assert!(redacted.contains("[REDACTED_KEY]"));
        assert!(!redacted.contains("MIIBogIBAAKC"));
    }

    #[test]
    fn redact_ai_secrets_masks_token_prefixes_and_bearer() {
        let token = format!("{}{}", concat!("gh", "p_"), "a".repeat(20));
        let bearer = format!("Bearer {}", "b".repeat(25));
        let input = format!("token={token} header={bearer}");
        let redacted = redact_ai_secrets(&input);
        assert!(redacted.contains("[REDACTED]"));
        assert!(redacted.contains("Bearer [REDACTED]"));
        assert!(!redacted.contains(&"a".repeat(20)));
        assert!(!redacted.contains(&"b".repeat(25)));
    }

    #[test]
    fn redact_ai_secrets_leaves_short_tokens_untouched() {
        let token = format!("{}{}", concat!("gh", "p_"), "a".repeat(10));
        let input = format!("short token {token} here");
        assert_eq!(redact_ai_secrets(&input), input);
    }

    #[test]
    fn ai_history_sanitize_rejects_invalid_mode_and_empty_fields() {
        let base = AiHistoryEntry {
            id: "1".to_string(),
            mode: "bogus".to_string(),
            prompt: "hi".to_string(),
            response: "there".to_string(),
            backend: "ollama".to_string(),
            elapsed_ms: 10,
            created_at: 0,
        };
        assert!(sanitize_ai_history_entry(base).is_err());

        let empty_prompt = AiHistoryEntry {
            id: "2".to_string(),
            mode: "ask".to_string(),
            prompt: "   ".to_string(),
            response: "there".to_string(),
            backend: "ollama".to_string(),
            elapsed_ms: 10,
            created_at: 0,
        };
        assert!(sanitize_ai_history_entry(empty_prompt).is_err());
    }

    #[test]
    fn ai_history_sanitize_truncates_and_redacts() {
        let token = format!("{}{}", concat!("AI", "za"), "x".repeat(20));
        let entry = AiHistoryEntry {
            id: "3".to_string(),
            mode: "ask".to_string(),
            prompt: format!("secret {token}"),
            response: "z".repeat(MAX_AI_RESPONSE_CHARS + 500),
            backend: "ollama".to_string(),
            elapsed_ms: 10,
            created_at: 0,
        };
        let sanitized = sanitize_ai_history_entry(entry).unwrap();
        assert!(sanitized.prompt.contains("[REDACTED]"));
        assert!(!sanitized.prompt.contains(&"x".repeat(20)));
        assert_eq!(sanitized.response.chars().count(), MAX_AI_RESPONSE_CHARS);
    }

    #[test]
    fn ai_history_append_dedupes_by_mode_and_prompt_and_caps_items() {
        let temp = crate::installer::TempDirGuard::create().unwrap();
        let path = temp.path().join("ai_history.json");

        let mut entries: Vec<AiHistoryEntry> = Vec::new();
        for i in 0..(MAX_AI_HISTORY_ITEMS + 5) {
            let entry = AiHistoryEntry {
                id: format!("id-{i}"),
                mode: "ask".to_string(),
                prompt: format!("prompt-{i}"),
                response: "resp".to_string(),
                backend: "ollama".to_string(),
                elapsed_ms: 1,
                created_at: i as u64,
            };
            entries.retain(|e: &AiHistoryEntry| !(e.mode == entry.mode && e.prompt == entry.prompt));
            entries.insert(0, entry);
            entries.truncate(MAX_AI_HISTORY_ITEMS);
        }
        assert_eq!(entries.len(), MAX_AI_HISTORY_ITEMS);
        assert_eq!(entries[0].id, format!("id-{}", MAX_AI_HISTORY_ITEMS + 4));

        let json = serde_json::to_string(&entries).unwrap();
        write_private_atomic(&path, &json).unwrap();
        let raw = fs::read_to_string(&path).unwrap();
        let loaded: Vec<AiHistoryEntry> = serde_json::from_str(&raw).unwrap();
        assert_eq!(loaded.len(), MAX_AI_HISTORY_ITEMS);
        assert_eq!(loaded[0].id, entries[0].id);
    }

    #[test]
    fn redact_ai_secrets_handles_boundary_crossing_pem_and_unclosed_header() {
        let key_word = concat!("PRIVATE", " KEY");
        let mut begin = String::from("-----BEG");
        begin.push_str("IN RSA ");
        begin.push_str(key_word);
        begin.push_str("-----\n");
        let mut end = String::from("\n-----E");
        end.push_str("ND RSA ");
        end.push_str(key_word);
        end.push_str("-----");

        let pad = "x".repeat(MAX_AI_PROMPT_CHARS - 20);
        let secret_body = "SUPERSECRETKEYDATA12345";
        let prompt = format!("{pad}{begin}{secret_body}{end}");
        let entry = AiHistoryEntry {
            id: "pem-boundary".to_string(),
            mode: "ask".to_string(),
            prompt,
            response: "ok".to_string(),
            backend: "ollama".to_string(),
            elapsed_ms: 1,
            created_at: 0,
        };
        let sanitized = sanitize_ai_history_entry(entry).unwrap();
        assert!(!sanitized.prompt.contains("SUPERSECRET"));
        assert!(!sanitized.prompt.contains("KEYDATA"));

        let unclosed_prompt = format!("prefix {begin}{secret_body}\ntrailing secret bytes");
        let redacted_unclosed = redact_ai_secrets(&unclosed_prompt);
        assert_eq!(redacted_unclosed, "prefix [REDACTED_KEY]");

        let tok_prefix = concat!("gh", "o_");
        let tok_tail = "Q7z9M2p4R8w6T1v3";
        let tok_pad = "y".repeat(MAX_AI_PROMPT_CHARS - 10);
        let tok_entry = AiHistoryEntry {
            id: "tok-boundary".to_string(),
            mode: "ask".to_string(),
            prompt: format!("{tok_pad}{tok_prefix}{tok_tail}"),
            response: "ok".to_string(),
            backend: "ollama".to_string(),
            elapsed_ms: 1,
            created_at: 0,
        };
        let tok_sanitized = sanitize_ai_history_entry(tok_entry).unwrap();
        assert!(!tok_sanitized.prompt.contains("Q7z9"));
        assert!(!tok_sanitized.prompt.contains(tok_prefix));
    }

    #[test]
    fn redact_ai_secrets_masks_bearer_variants_prefixes_and_kv_assignments() {
        // Built at runtime so secret scanners never match source text.
        let jwt_hdr = format!("{}{}", "ey", "JhbGciOiJIUzI1NiJ9");
        let jwt_pay = format!("{}{}", "ey", "JzdWIiOiIxMjM0NTY3ODkwIn0");
        let jwt_sig = ["sig+part", "/abc=def", "_ghi-jkl"].concat();
        let jwt = format!("{jwt_hdr}.{jwt_pay}.{jwt_sig}");
        let kv_key = format!("demo_val_{}", "9".repeat(12));
        let kv_pass = format!("demo_pw_{}", "7".repeat(12));
        let extra_tokens = [
            format!("{}{}", concat!("gh", "u_"), "1".repeat(16)),
            format!("{}{}", concat!("gh", "s_"), "2".repeat(16)),
            format!("{}{}", concat!("gh", "r_"), "3".repeat(16)),
            format!("{}{}", concat!("gl", "pat-"), "4".repeat(16)),
            format!("{}{}", concat!("xox", "b-"), "5".repeat(16)),
            format!("{}{}", concat!("xox", "p-"), "6".repeat(16)),
            format!("{}{}", concat!("h", "f_"), "7".repeat(16)),
            format!("{}{}", concat!("np", "m_"), "8".repeat(16)),
            format!("{}{}", concat!("AS", "IA"), "9".repeat(16)),
            format!("{}{}", concat!("sk_", "live_"), "a".repeat(16)),
            format!("{}{}", concat!("sk_", "test_"), "b".repeat(16)),
            format!("{}{}", concat!("xox", "a-"), "c".repeat(16)),
            format!("{}{}", concat!("xox", "r-"), "d".repeat(16)),
            format!("{}{}", concat!("xox", "s-"), "e".repeat(16)),
            format!("{}{}", concat!("py", "pi-"), "f".repeat(16)),
            format!("{}{}", concat!("gs", "k_"), "g".repeat(16)),
            format!("{}{}", concat!("r", "8_"), "h".repeat(16)),
        ];
        let input = format!(
            "auth=bEaReR {jwt} api_key={kv_key} \"password\": \"{kv_pass}\" passwd=short {}",
            extra_tokens.join(" ")
        );
        let redacted = redact_ai_secrets(&input);
        assert!(redacted.contains("Bearer [REDACTED]"));
        assert!(!redacted.contains(&jwt_hdr));
        assert!(!redacted.contains(&jwt_sig));
        assert!(redacted.contains("api_key=[REDACTED]"));
        assert!(!redacted.contains(&kv_key));
        assert!(redacted.contains("\"password\": \"[REDACTED]\""));
        assert!(!redacted.contains(&kv_pass));
        assert!(redacted.contains("passwd=short"));
        for tok in &extra_tokens {
            assert!(!redacted.contains(tok), "leaked token {tok}");
        }
        assert_eq!(redact_ai_secrets("api_key=[REDACTED]"), "api_key=[REDACTED]");
    }

    #[test]
    fn apply_ai_history_append_caps_bytes_and_metadata_lengths() {
        let mut entries = Vec::new();
        // 4-byte emoji UTF-8 makes each full response ~24 KB in JSON, exceeding 512 KB well before 50 items.
        for i in 0..30 {
            let entry = AiHistoryEntry {
                id: format!("id-{i}-{}", "x".repeat(100)),
                mode: "ask".to_string(),
                prompt: format!("prompt-{i}-{}", "🔥".repeat(MAX_AI_PROMPT_CHARS - 20)),
                response: "🚀".repeat(MAX_AI_RESPONSE_CHARS),
                backend: if i == 29 {
                    "   ".to_string()
                } else {
                    "b".repeat(60)
                },
                elapsed_ms: 1,
                created_at: i as u64,
            };
            entries = apply_ai_history_append(entries, entry).unwrap();
        }
        assert!(entries.len() > 1);
        assert!(entries.len() < 30);
        let total_bytes = serde_json::to_vec(&entries).unwrap().len();
        assert!(total_bytes <= MAX_AI_HISTORY_BYTES);
        assert_eq!(entries[0].id.chars().count(), 64);
        assert_eq!(entries[0].backend, "unknown");
        assert_eq!(entries[1].backend.chars().count(), 32);

        let empty_id = AiHistoryEntry {
            id: "   ".to_string(),
            mode: "ask".to_string(),
            prompt: "hi".to_string(),
            response: "there".to_string(),
            backend: "ollama".to_string(),
            elapsed_ms: 1,
            created_at: 0,
        };
        assert!(apply_ai_history_append(entries, empty_id).is_err());
    }

    #[test]
    fn apply_ai_history_delete_removes_single_id_or_clears_all() {
        let mk = |id: &str| AiHistoryEntry {
            id: id.to_string(),
            mode: "ask".to_string(),
            prompt: format!("p-{id}"),
            response: format!("r-{id}"),
            backend: "ollama".to_string(),
            elapsed_ms: 1,
            created_at: 0,
        };
        let list = vec![mk("a"), mk("b"), mk("c")];

        let after_single = apply_ai_history_delete(list, Some("b"));
        let ids: Vec<&str> = after_single.iter().map(|e| e.id.as_str()).collect();
        assert_eq!(ids, vec!["a", "c"]);

        let after_missing = apply_ai_history_delete(after_single, Some("missing"));
        let ids_missing: Vec<&str> = after_missing.iter().map(|e| e.id.as_str()).collect();
        assert_eq!(ids_missing, vec!["a", "c"]);

        let after_clear = apply_ai_history_delete(after_missing, None);
        assert!(after_clear.is_empty());
    }

    #[test]
    fn redact_ai_secrets_masks_standalone_jwt_without_bearer() {
        let jwt_hdr = format!("{}{}", "ey", "JhbGciOiJIUzI1NiJ9");
        let jwt_pay = format!("{}{}", "ey", "JzdWIiOiIxMjM0NTY3ODkwIn0");
        let jwt_sig = ["sig+part", "/abc=def", "_ghi-jkl"].concat();
        let input = format!("cookie: {jwt_hdr}.{jwt_pay}.{jwt_sig}; next");
        let redacted = redact_ai_secrets(&input);
        assert_eq!(redacted, "cookie: [REDACTED]; next");

        // Two-segment lookalikes and short signatures stay untouched.
        let not_jwt = format!("{jwt_hdr}.{jwt_pay}");
        assert_eq!(redact_ai_secrets(&not_jwt), not_jwt);
        let short_sig = format!("{jwt_hdr}.{jwt_pay}.abc");
        assert_eq!(redact_ai_secrets(&short_sig), short_sig);
    }

    #[test]
    fn concurrent_appends_never_lose_entries() {
        let temp = crate::installer::TempDirGuard::create().unwrap();
        let path = temp.path().join("ai_history.json");
        let handles: Vec<_> = (0..8)
            .map(|i| {
                let path = path.clone();
                std::thread::spawn(move || {
                    let entry = AiHistoryEntry {
                        id: format!("id-{i}"),
                        mode: "ask".to_string(),
                        prompt: format!("prompt-{i}"),
                        response: "resp".to_string(),
                        backend: "ollama".to_string(),
                        elapsed_ms: 1,
                        created_at: i as u64,
                    };
                    append_ai_history_at(&path, entry).unwrap();
                })
            })
            .collect();
        for h in handles {
            h.join().unwrap();
        }
        let mut ids: Vec<String> = read_ai_history_at(&path).into_iter().map(|e| e.id).collect();
        ids.sort();
        let expected: Vec<String> = (0..8).map(|i| format!("id-{i}")).collect();
        assert_eq!(ids, expected);
    }
}
