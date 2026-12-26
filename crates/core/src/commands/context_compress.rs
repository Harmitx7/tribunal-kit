use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;

#[derive(Serialize, Deserialize, Debug)]
pub struct CompressResult {
    pub success: bool,
    pub original_bytes: usize,
    pub compressed_bytes: usize,
    pub compression_ratio: f64,
    pub compressed_content: String,
}

/// Strip redundant comments, whitespace, and empty lines to compress agent context windows.
///
/// NOTE (extension parity): Native Rust strips `//` comments (preserving `// VERIFY`) for 21
/// C-style/code extensions (`ts`, `tsx`, `js`, `jsx`, `mjs`, `cjs`, `rs`, `json`, `go`, `cs`,
/// `java`, `cpp`, `c`, `h`, `hpp`, `swift`, `kt`, `vue`, `svelte`, `scala`, `dart`), whereas the
/// JS fallback in `src/commands/native.js` matches `/\.(?:js|ts|rs|json)$/i`. Output uses compact
/// JSON (`serde_json::to_string`) to match JS `JSON.stringify`.
pub fn compress_context(file_path: &str, max_lines: Option<usize>) -> Result<String> {
    let verified_path = crate::commands::security::contain_cli_path(file_path)?;
    compress_context_verified(&verified_path, file_path, max_lines)
}

#[cfg(test)]
pub fn compress_context_in_root(
    root: &Path,
    file_path: &str,
    max_lines: Option<usize>,
) -> Result<String> {
    let verified_path = crate::commands::security::contain_path_in_root(root, file_path)?;
    compress_context_verified(&verified_path, file_path, max_lines)
}

fn compress_context_verified(
    path: &Path,
    display_path: &str,
    max_lines: Option<usize>,
) -> Result<String> {
    let raw_content = fs::read_to_string(path)
        .with_context(|| format!("Failed to read file for compression: {display_path}"))?;

    let original_bytes = raw_content.len();
    let is_code = path.extension().is_some_and(|ext| {
        let e = ext.to_string_lossy().to_ascii_lowercase();
        matches!(
            e.as_str(),
            "ts" | "tsx"
                | "js"
                | "jsx"
                | "mjs"
                | "cjs"
                | "rs"
                | "json"
                | "go"
                | "cs"
                | "java"
                | "cpp"
                | "c"
                | "h"
                | "hpp"
                | "swift"
                | "kt"
                | "vue"
                | "svelte"
                | "scala"
                | "dart"
        )
    });

    let mut lines: Vec<String> = Vec::new();

    for line in raw_content.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }

        // Strip single line comments for code contexts
        if is_code && trimmed.starts_with("//") && !trimmed.contains("// VERIFY") {
            continue;
        }

        lines.push(line.to_string());
    }

    if let Some(limit) = max_lines {
        if lines.len() > limit {
            let omitted = lines.len() - limit;
            lines.truncate(limit);
            lines.push(format!(
                "// ... [Truncated {omitted} lines for agent context optimization]"
            ));
        }
    }

    let compressed_content = lines.join("\n");
    let compressed_bytes = compressed_content.len();
    let compression_ratio = if original_bytes == 0 {
        1.0
    } else {
        1.0 - (compressed_bytes as f64 / original_bytes as f64)
    };

    let result = CompressResult {
        success: true,
        original_bytes,
        compressed_bytes,
        compression_ratio,
        compressed_content,
    };

    Ok(serde_json::to_string(&result)?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::File;
    use std::io::Write;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn test_compress_context() {
        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let temp_dir = std::env::temp_dir().join(format!(
            "tribunal-context-compress-dir-{}-{}",
            std::process::id(),
            unique
        ));
        fs::create_dir_all(&temp_dir).unwrap();
        let file_path = temp_dir.join("sample.js");
        let mut file = File::create(&file_path).unwrap();
        writeln!(file, "// Comment to strip").unwrap();
        writeln!(file, "function hello() {{").unwrap();
        writeln!(file, "  // VERIFY: keep this comment").unwrap();
        writeln!(file, "  return 'world';").unwrap();
        writeln!(file, "}}").unwrap();

        drop(file);
        let res_str = compress_context_in_root(&temp_dir, "sample.js", None).unwrap();
        assert!(
            !res_str.contains('\n'),
            "Output must be compact single-line JSON"
        );
        let res: CompressResult = serde_json::from_str(&res_str).unwrap();

        assert!(res.success);
        assert!(res.compressed_bytes < res.original_bytes);
        assert!(res.compressed_content.contains("VERIFY"));
        assert!(!res.compressed_content.contains("// Comment to strip"));
        let _ = std::fs::remove_dir_all(temp_dir);
    }

    #[test]
    fn test_compress_context_max_lines() {
        let temp_dir = std::env::temp_dir().join(format!(
            "tribunal-compress-maxlines-dir-{}",
            std::process::id()
        ));
        fs::create_dir_all(&temp_dir).unwrap();
        let file_path = temp_dir.join("lines.txt");
        let mut file = File::create(&file_path).unwrap();
        for i in 1..=20 {
            writeln!(file, "Line {i}").unwrap();
        }
        drop(file);

        let res_str = compress_context_in_root(&temp_dir, "lines.txt", Some(5)).unwrap();
        let res: CompressResult = serde_json::from_str(&res_str).unwrap();

        assert!(res.success);
        assert!(res.compressed_content.contains("Truncated 15 lines"));
        let _ = std::fs::remove_dir_all(temp_dir);
    }

    #[test]
    fn test_compress_context_empty_file() {
        let temp_dir = std::env::temp_dir().join(format!(
            "tribunal-compress-empty-dir-{}",
            std::process::id()
        ));
        fs::create_dir_all(&temp_dir).unwrap();
        let file_path = temp_dir.join("empty.txt");
        let _file = File::create(&file_path).unwrap();

        let res_str = compress_context_in_root(&temp_dir, "empty.txt", None).unwrap();
        let res: CompressResult = serde_json::from_str(&res_str).unwrap();

        assert!(res.success);
        assert_eq!(res.original_bytes, 0);
        assert_eq!(res.compression_ratio, 1.0);
        let _ = std::fs::remove_dir_all(temp_dir);
    }

    #[test]
    fn test_compress_context_tsx() {
        let temp_dir =
            std::env::temp_dir().join(format!("tribunal-compress-tsx-dir-{}", std::process::id()));
        fs::create_dir_all(&temp_dir).unwrap();
        let file_path = temp_dir.join("comp.tsx");
        let mut file = File::create(&file_path).unwrap();
        writeln!(file, "// Strip tsx comment").unwrap();
        writeln!(file, "export const Component = () => <div>Hello</div>;").unwrap();
        drop(file);

        let res_str = compress_context_in_root(&temp_dir, "comp.tsx", None).unwrap();
        let res: CompressResult = serde_json::from_str(&res_str).unwrap();

        assert!(res.success);
        assert!(!res.compressed_content.contains("// Strip tsx comment"));
        assert!(res.compressed_content.contains("Component"));
        let _ = std::fs::remove_dir_all(temp_dir);
    }

    #[test]
    fn test_compress_context_case_insensitive_extension() {
        let temp_dir = std::env::temp_dir().join(format!(
            "tribunal-compress-upper-dir-{}",
            std::process::id()
        ));
        fs::create_dir_all(&temp_dir).unwrap();
        let file_path = temp_dir.join("upper.TS");
        let mut file = File::create(&file_path).unwrap();
        writeln!(file, "// Comment in uppercase extension").unwrap();
        writeln!(file, "const x: number = 42;").unwrap();
        drop(file);

        let res_str = compress_context_in_root(&temp_dir, "upper.TS", None).unwrap();
        let res: CompressResult = serde_json::from_str(&res_str).unwrap();

        assert!(res.success);
        assert!(!res
            .compressed_content
            .contains("// Comment in uppercase extension"));
        assert!(res.compressed_content.contains("const x: number = 42;"));
        let _ = std::fs::remove_dir_all(temp_dir);
    }

    #[test]
    fn test_compress_context_rejects_outside_and_traversal() {
        let temp_dir =
            std::env::temp_dir().join(format!("tribunal-compress-sec-{}", std::process::id()));
        fs::create_dir_all(&temp_dir).unwrap();
        let file_path = temp_dir.join("secret.js");
        fs::write(&file_path, "const secret = 1;").unwrap();

        let err_out = compress_context(file_path.to_str().unwrap(), None)
            .expect_err("Outside workspace file must be rejected");
        assert!(err_out.to_string().contains("Path security violation"));

        let err_trav = compress_context_in_root(&temp_dir, "../../etc/passwd", None)
            .expect_err("Traversal must be rejected");
        assert!(err_trav.to_string().contains("Path security violation"));

        let _ = std::fs::remove_dir_all(temp_dir);
    }
}
