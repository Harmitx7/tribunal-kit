use anyhow::{anyhow, Result};
use std::path::{Component, Path, PathBuf};

/// Strips Windows verbatim extended-length prefixes (\\?\ and \\?\UNC\, as well as forward-slash variants)
pub fn strip_verbatim_prefix(path: &Path) -> PathBuf {
    let s = path.to_string_lossy();
    if let Some(stripped) = s.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{stripped}"))
    } else if let Some(stripped) = s.strip_prefix(r"\\?\unc\") {
        PathBuf::from(format!(r"\\{stripped}"))
    } else if let Some(stripped) = s.strip_prefix("//?/UNC/") {
        PathBuf::from(format!("//{stripped}"))
    } else if let Some(stripped) = s.strip_prefix("//?/unc/") {
        PathBuf::from(format!("//{stripped}"))
    } else if let Some(stripped) = s.strip_prefix(r"\\?\") {
        PathBuf::from(stripped)
    } else if let Some(stripped) = s.strip_prefix("//?/") {
        PathBuf::from(stripped)
    } else {
        path.to_path_buf()
    }
}

fn normalize_lexical_components(path: &Path, target: &Path, root: &Path) -> Result<PathBuf> {
    let mut normalized = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::Prefix(p) => normalized.push(p.as_os_str()),
            Component::RootDir => normalized.push(std::path::MAIN_SEPARATOR.to_string()),
            Component::CurDir => {}
            Component::ParentDir => {
                if let Ok(meta) = std::fs::symlink_metadata(&normalized) {
                    if meta.file_type().is_symlink() {
                        normalized = strip_verbatim_prefix(&normalized.canonicalize().map_err(|e| {
                            anyhow!(
                                "Path security violation: Cannot resolve symlink component before '..' in target '{target:?}': {e}"
                            )
                        })?);
                    }
                }
                if !normalized.pop() {
                    return Err(anyhow!(
                        "Path security violation: Path traversal detected. Target '{target:?}' escapes root '{root:?}'"
                    ));
                }
            }
            Component::Normal(c) => normalized.push(c),
        }
    }
    Ok(normalized)
}

fn is_contained_canonical(canonical_root: &Path, candidate: &Path) -> bool {
    #[cfg(windows)]
    {
        let root_str = canonical_root
            .to_string_lossy()
            .to_lowercase()
            .replace('/', "\\");
        let root_trimmed = root_str.trim_end_matches('\\');
        let root_prefix = format!("{root_trimmed}\\");
        let cand_str = candidate
            .to_string_lossy()
            .to_lowercase()
            .replace('/', "\\");
        let cand_trimmed = cand_str.trim_end_matches('\\');
        cand_trimmed == root_trimmed || cand_str.starts_with(&root_prefix)
    }
    #[cfg(not(windows))]
    {
        candidate.starts_with(canonical_root)
    }
}

fn is_equal_canonical(a: &Path, b: &Path) -> bool {
    #[cfg(windows)]
    {
        let a_str = a
            .to_string_lossy()
            .to_lowercase()
            .replace('/', "\\");
        let b_str = b
            .to_string_lossy()
            .to_lowercase()
            .replace('/', "\\");
        a_str.trim_end_matches('\\') == b_str.trim_end_matches('\\')
    }
    #[cfg(not(windows))]
    {
        a == b
    }
}

fn canonicalize_strict_ancestor(normalized: &Path) -> Result<PathBuf> {
    let mut curr = normalized.to_path_buf();
    let mut tail: Vec<std::ffi::OsString> = Vec::new();
    loop {
        match std::fs::symlink_metadata(&curr) {
            Ok(meta) => {
                let is_symlink = meta.file_type().is_symlink();
                let canon = curr.canonicalize().map_err(|e| {
                    if is_symlink {
                        anyhow!(
                            "Path security violation: Dangling or escaping symlink '{curr:?}' ({e})"
                        )
                    } else {
                        anyhow!(
                            "Path security violation: Canonicalization failed for '{curr:?}' ({e})"
                        )
                    }
                })?;
                let mut resolved = strip_verbatim_prefix(&canon);
                for seg in tail.into_iter().rev() {
                    resolved.push(seg);
                }
                return Ok(resolved);
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                let name = curr.file_name().map(|s| s.to_os_string());
                match (name, curr.parent()) {
                    (Some(n), Some(parent)) if !parent.as_os_str().is_empty() => {
                        tail.push(n);
                        curr = parent.to_path_buf();
                    }
                    _ => {
                        return Err(anyhow!(
                            "Path security violation: No verifiable existing ancestor for '{normalized:?}'"
                        ));
                    }
                }
            }
            Err(e) => {
                return Err(anyhow!(
                    "Path security violation: Filesystem verification failed for '{curr:?}' ({e})"
                ));
            }
        }
    }
}

fn assert_no_windows_reserved_device(path: &Path) -> Result<()> {
    #[cfg(windows)]
    {
        for comp in path.components() {
            if let Component::Normal(os_str) = comp {
                let s = os_str.to_string_lossy();
                let stem = s.split('.').next().unwrap_or("");
                let upper = stem.to_ascii_uppercase();
                if matches!(
                    upper.as_str(),
                    "CON"
                        | "PRN"
                        | "AUX"
                        | "NUL"
                        | "COM1"
                        | "COM2"
                        | "COM3"
                        | "COM4"
                        | "COM5"
                        | "COM6"
                        | "COM7"
                        | "COM8"
                        | "COM9"
                        | "LPT1"
                        | "LPT2"
                        | "LPT3"
                        | "LPT4"
                        | "LPT5"
                        | "LPT6"
                        | "LPT7"
                        | "LPT8"
                        | "LPT9"
                ) {
                    return Err(anyhow!(
                        "Security Violation: Disallowed Windows reserved device name in path '{path:?}'"
                    ));
                }
            }
        }
    }
    #[cfg(not(windows))]
    let _ = path;
    Ok(())
}

/// Ensures an existing target path (if present) is not a symlink or junction.
pub fn assert_no_symlink(path: &Path) -> Result<()> {
    match std::fs::symlink_metadata(path) {
        Ok(meta) => {
            if meta.file_type().is_symlink() {
                return Err(anyhow!(
                    "Path security violation: Symlink rejected at '{path:?}'"
                ));
            }
            Ok(())
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(anyhow!(
            "Path security violation: Failed to verify symlink status for '{path:?}' ({e})"
        )),
    }
}

/// Asserts that target path is strictly contained within the authorized root directory.
/// Defeats parent traversal ('..'), absolute path escapes, and symlink/ancestor breakout.
pub fn assert_within_root(root: &Path, target: &Path) -> Result<PathBuf> {
    if root.as_os_str().is_empty() {
        return Err(anyhow!(
            "Security Violation: Invalid root directory specified."
        ));
    }
    let root_str = root.to_string_lossy();
    let target_str = target.to_string_lossy();
    if root_str.contains('\0') || target_str.contains('\0') {
        return Err(anyhow!("Security Violation: Null byte detected in path."));
    }
    assert_no_windows_reserved_device(target)?;

    let raw_root = strip_verbatim_prefix(root);
    let abs_root = if raw_root.is_absolute() {
        raw_root
    } else {
        std::env::current_dir()
            .map_err(|e| {
                anyhow!("Path security violation: Failed to determine working directory ({e})")
            })?
            .join(raw_root)
    };
    let norm_root = normalize_lexical_components(&abs_root, target, root)?;
    let canonical_root = canonicalize_strict_ancestor(&norm_root)?;

    let raw_target = strip_verbatim_prefix(target);
    let full_target = if raw_target.is_absolute() {
        raw_target
    } else {
        canonical_root.join(raw_target)
    };

    let normalized = normalize_lexical_components(&full_target, target, root)?;
    if !is_contained_canonical(&canonical_root, &normalized) {
        return Err(anyhow!(
            "Path security violation: Path traversal detected. Target '{target:?}' escapes root '{root:?}'"
        ));
    }

    let canonical_target = canonicalize_strict_ancestor(&normalized)?;
    if !is_contained_canonical(&canonical_root, &canonical_target) {
        return Err(anyhow!(
            "Path security violation: Symlink or ancestor target '{canonical_target:?}' escapes root '{canonical_root:?}'"
        ));
    }

    Ok(canonical_target)
}

/// Resolves and canonicalizes the active workspace root via `find_repo_root()`
/// (falling back to current working directory).
pub fn resolve_workspace_root() -> Result<PathBuf> {
    let root = match crate::commands::sdd::find_repo_root() {
        Ok(r) => r,
        Err(_) => std::env::current_dir().map_err(|e| {
            anyhow!("Path security violation: Failed to determine working directory ({e})")
        })?,
    };
    let raw = strip_verbatim_prefix(&root);
    let canon = raw.canonicalize().map_err(|e| {
        anyhow!("Path security violation: Failed to resolve workspace root '{raw:?}' ({e})")
    })?;
    Ok(strip_verbatim_prefix(&canon))
}

/// Verifies that no component strictly below `canonical_root` along `target` is a symlink/junction.
pub fn assert_no_symlink_descendants(canonical_root: &Path, target: &Path) -> Result<()> {
    let raw_target = strip_verbatim_prefix(target);
    let full_target = if raw_target.is_absolute() {
        raw_target
    } else {
        canonical_root.join(raw_target)
    };
    let mut curr = normalize_lexical_components(&full_target, target, canonical_root)?;
    if !is_contained_canonical(canonical_root, &curr) {
        return Err(anyhow!(
            "Path security violation: Path traversal detected. Target '{target:?}' escapes root '{canonical_root:?}'"
        ));
    }

    loop {
        match std::fs::symlink_metadata(&curr) {
            Ok(meta) => {
                if meta.file_type().is_symlink() {
                    return Err(anyhow!(
                        "Path security violation: Symlink rejected at '{curr:?}'"
                    ));
                }
                if is_equal_canonical(&curr, canonical_root) {
                    return Ok(());
                }
                if let Ok(canon) = curr.canonicalize() {
                    if is_equal_canonical(&strip_verbatim_prefix(&canon), canonical_root) {
                        return Ok(());
                    }
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                if is_equal_canonical(&curr, canonical_root) {
                    return Ok(());
                }
            }
            Err(e) => {
                return Err(anyhow!(
                    "Path security violation: Failed to verify symlink status for '{curr:?}' ({e})"
                ));
            }
        }
        if !curr.pop() {
            return Err(anyhow!(
                "Path security violation: Target '{target:?}' is not anchored inside '{canonical_root:?}'"
            ));
        }
    }
}

/// Canonicalizes `root`, verifies `target_raw` is strictly contained within `root`,
/// rejects empty paths, null bytes, Windows reserved devices, `..` escapes, and symlinks.
pub fn contain_path_in_root(root: &Path, target_raw: &str) -> Result<PathBuf> {
    if target_raw.trim().is_empty() {
        return Err(anyhow!(
            "Security Violation: Path argument cannot be empty."
        ));
    }
    if target_raw.contains('\0') {
        return Err(anyhow!("Security Violation: Null byte detected in path."));
    }
    let raw_root = strip_verbatim_prefix(root);
    let abs_root = if raw_root.is_absolute() {
        raw_root
    } else {
        std::env::current_dir()
            .map_err(|e| {
                anyhow!("Path security violation: Failed to determine working directory ({e})")
            })?
            .join(raw_root)
    };
    let norm_root = normalize_lexical_components(&abs_root, root, root)?;
    let canonical_root = canonicalize_strict_ancestor(&norm_root)?;

    let target_path = Path::new(target_raw);
    let canonical_target = assert_within_root(&canonical_root, target_path)?;
    assert_no_symlink_descendants(&canonical_root, target_path)?;
    assert_no_symlink(&canonical_target)?;
    Ok(canonical_target)
}

/// Contains a CLI-supplied path argument inside the active workspace root
/// (resolving relative paths from current working directory before containment).
pub fn contain_cli_path(target_raw: &str) -> Result<PathBuf> {
    if target_raw.trim().is_empty() {
        return Err(anyhow!(
            "Security Violation: Path argument cannot be empty."
        ));
    }
    if target_raw.contains('\0') {
        return Err(anyhow!("Security Violation: Null byte detected in path."));
    }
    let raw_path = Path::new(target_raw);
    assert_no_windows_reserved_device(raw_path)?;

    let workspace_root = resolve_workspace_root()?;
    let candidate = if raw_path.is_relative() {
        let cwd = std::env::current_dir().map_err(|e| {
            anyhow!("Path security violation: Failed to determine working directory ({e})")
        })?;
        let cwd_canon = strip_verbatim_prefix(&cwd.canonicalize().map_err(|e| {
            anyhow!("Path security violation: Failed to resolve working directory ({e})")
        })?);
        cwd_canon.join(strip_verbatim_prefix(raw_path))
    } else {
        strip_verbatim_prefix(raw_path)
    };

    let canonical_target = assert_within_root(&workspace_root, &candidate)?;
    assert_no_symlink_descendants(&workspace_root, &candidate)?;
    assert_no_symlink(&canonical_target)?;
    Ok(canonical_target)
}

/// Sanitizes a skill or artifact name for safe single-component filename creation.
pub fn sanitize_filename_stem(name: &str) -> Result<String> {
    if name.contains('\0') {
        return Err(anyhow!("Security Violation: Null byte detected in filename."));
    }
    let sanitized: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.' {
                c
            } else {
                '_'
            }
        })
        .collect();
    if sanitized.is_empty() || sanitized == "." || sanitized == ".." || sanitized.contains("..") {
        return Err(anyhow!(
            "Security Violation: Invalid filename stem derived from '{name}'"
        ));
    }
    assert_no_windows_reserved_device(Path::new(&sanitized))?;
    Ok(sanitized)
}

/// Validates that a git revision identifier does not contain option injection prefixes or shell metacharacters
pub fn validate_git_revision(rev: &str, param_name: &str) -> Result<()> {
    if rev.is_empty() {
        return Err(anyhow!(
            "Security Violation: Missing required git revision for {param_name}"
        ));
    }
    if rev.starts_with('-') {
        return Err(anyhow!(
            "Security Violation: Invalid {param_name} git revision '{rev}': cannot start with hyphen (option injection)"
        ));
    }
    if rev.contains(|c: char| {
        c.is_whitespace()
            || c == '\0'
            || c == '\r'
            || c == '\n'
            || c == ';'
            || c == '&'
            || c == '|'
            || c == '$'
            || c == '`'
            || c == '<'
            || c == '>'
    }) {
        return Err(anyhow!(
            "Security Violation: Invalid {param_name} git revision '{rev}': disallowed metacharacters"
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_assert_within_root_valid() {
        let temp_dir = std::env::temp_dir().join("tribunal_sec_test_root");
        let _ = std::fs::create_dir_all(&temp_dir);
        let result = assert_within_root(&temp_dir, Path::new("sub/file.txt"));
        assert!(result.is_ok());
        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_assert_within_root_relative_target_in_non_cwd_root() {
        let temp_dir = std::env::temp_dir().join("tribunal_sec_test_relative_root");
        let sub_dir = temp_dir.join("nested");
        let _ = std::fs::create_dir_all(&sub_dir);
        let target_file = sub_dir.join("data.txt");
        let _ = std::fs::write(&target_file, "payload");

        // Target is relative to temp_dir, which is distinct from CWD
        let result = assert_within_root(&temp_dir, Path::new("nested/data.txt"));
        assert!(result.is_ok());
        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_assert_within_root_reject_parent_traversal() {
        let temp_dir = std::env::temp_dir().join("tribunal_sec_test_traversal");
        let _ = std::fs::create_dir_all(&temp_dir);
        let result = assert_within_root(&temp_dir, Path::new("../../etc/passwd"));
        assert!(result.is_err());
        let err_msg = result.unwrap_err().to_string();
        assert!(err_msg.contains("Path security violation"));
        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_assert_within_root_reject_null_byte() {
        let temp_dir = std::env::temp_dir().join("tribunal_sec_test_null");
        let result = assert_within_root(&temp_dir, Path::new("foo\0bar"));
        assert!(result.is_err());
        assert!(result.unwrap_err().to_string().contains("Null byte"));
    }

    #[test]
    fn test_assert_within_root_reject_unverifiable_nonexistent_ancestor() {
        let temp_dir = std::env::temp_dir().join("tribunal_sec_test_sibling");
        let outside_dir = std::env::temp_dir().join("tribunal_sec_test_sibling-evil");
        let _ = std::fs::create_dir_all(&temp_dir);
        let result = assert_within_root(&temp_dir, &outside_dir.join("nested/file.txt"));
        assert!(result.is_err());
        assert!(result
            .unwrap_err()
            .to_string()
            .contains("Path security violation"));
        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_validate_git_revision_valid() {
        assert!(validate_git_revision("HEAD", "BASE").is_ok());
        assert!(validate_git_revision("main", "HEAD").is_ok());
        assert!(validate_git_revision("v1.0.0", "TAG").is_ok());
        assert!(validate_git_revision("a1b2c3d4e5", "SHA").is_ok());
    }

    #[test]
    fn test_validate_git_revision_reject_option_injection() {
        assert!(validate_git_revision("-o/tmp/evil", "BASE").is_err());
        assert!(validate_git_revision("--help", "HEAD").is_err());
        assert!(validate_git_revision("-v", "REV").is_err());
    }

    #[test]
    fn test_validate_git_revision_reject_metacharacters() {
        assert!(validate_git_revision("HEAD; rm -rf /", "BASE").is_err());
        assert!(validate_git_revision("HEAD && evil", "BASE").is_err());
        assert!(validate_git_revision("HEAD\0null", "BASE").is_err());
    }

    #[test]
    fn test_strip_verbatim_prefix() {
        assert_eq!(
            strip_verbatim_prefix(Path::new(r"\\?\C:\project\file.txt")),
            PathBuf::from(r"C:\project\file.txt")
        );
        assert_eq!(
            strip_verbatim_prefix(Path::new("//?/C:/project/file.txt")),
            PathBuf::from("C:/project/file.txt")
        );
        assert_eq!(
            strip_verbatim_prefix(Path::new(r"\\?\UNC\server\share\file.txt")),
            PathBuf::from(r"\\server\share\file.txt")
        );
        assert_eq!(
            strip_verbatim_prefix(Path::new("//?/UNC/server/share/file.txt")),
            PathBuf::from("//server/share/file.txt")
        );
        assert_eq!(
            strip_verbatim_prefix(Path::new("/normal/unix/path")),
            PathBuf::from("/normal/unix/path")
        );
        assert_eq!(
            strip_verbatim_prefix(Path::new(r"C:\normal\win\path")),
            PathBuf::from(r"C:\normal\win\path")
        );
    }

    #[test]
    fn test_contain_path_in_root_and_sanitize() {
        let temp_dir = std::env::temp_dir().join(format!(
            "tribunal_sec_contain_{}",
            std::process::id()
        ));
        let sub_dir = temp_dir.join("nested");
        let _ = std::fs::create_dir_all(&sub_dir);
        let file_path = sub_dir.join("data.txt");
        let _ = std::fs::write(&file_path, "ok");

        assert!(contain_path_in_root(&temp_dir, "nested/data.txt").is_ok());
        assert!(contain_path_in_root(&temp_dir, "").is_err());
        assert!(contain_path_in_root(&temp_dir, "   ").is_err());
        assert!(contain_path_in_root(&temp_dir, "../escape.txt").is_err());
        assert!(contain_path_in_root(&temp_dir, "nested/\0bad").is_err());
        assert!(contain_path_in_root(&temp_dir, "CON").is_err());

        // Symlink rejection check (when OS privileges permit symlink creation)
        let sym_dir = temp_dir.join("sym_nested");
        #[cfg(unix)]
        let sym_res = std::os::unix::fs::symlink(&sub_dir, &sym_dir);
        #[cfg(windows)]
        let sym_res = std::os::windows::fs::symlink_dir(&sub_dir, &sym_dir);
        if sym_res.is_ok() {
            let err = contain_path_in_root(&temp_dir, "sym_nested/data.txt")
                .expect_err("intra-root symlink must be rejected");
            assert!(err.to_string().contains("Symlink rejected"));
        }

        assert_eq!(sanitize_filename_stem("react-specialist").unwrap(), "react-specialist");
        assert_eq!(sanitize_filename_stem("a/b:c<script>").unwrap(), "a_b_c_script_");
        assert!(sanitize_filename_stem("..").is_err());
        assert!(sanitize_filename_stem("a..b").is_err());
        assert!(sanitize_filename_stem("CON").is_err());
        assert!(sanitize_filename_stem("").is_err());

        let _ = std::fs::remove_dir_all(&temp_dir);
    }
}
