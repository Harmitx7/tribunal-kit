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
        let a_str = a.to_string_lossy().to_lowercase().replace('/', "\\");
        let b_str = b.to_string_lossy().to_lowercase().replace('/', "\\");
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

/// Whether resolving `target` on disk could show it to be below `canonical_root` under another
/// name. Network paths only qualify when the root is on the same share, so an untrusted path can
/// never make this process contact a remote host.
#[cfg(windows)]
fn may_alias_root(canonical_root: &Path, target: &Path) -> bool {
    use std::path::Prefix;
    fn prefix_of(path: &Path) -> Option<Prefix<'_>> {
        match path.components().next() {
            Some(Component::Prefix(prefix)) => Some(prefix.kind()),
            _ => None,
        }
    }
    match (prefix_of(target), prefix_of(canonical_root)) {
        (Some(Prefix::Disk(_)), _) => true,
        (Some(Prefix::UNC(server, share)), Some(Prefix::UNC(root_server, root_share))) => {
            server.eq_ignore_ascii_case(root_server) && share.eq_ignore_ascii_case(root_share)
        }
        _ => false,
    }
}

#[cfg(not(windows))]
fn may_alias_root(_canonical_root: &Path, _target: &Path) -> bool {
    true
}

/// Re-spells an absolute, normalized `target` from `canonical_root` when one of its ancestors is
/// that same directory under another name (macOS `/var` -> `/private/var`, a Windows 8.3 name, or
/// a linked parent). Returns `None` when no ancestor is the root.
///
/// The ancestor nearest the filesystem root wins, so links below the authorized root stay in the
/// returned path and remain visible to the symlink checks.
fn anchor_alias_to_root(canonical_root: &Path, target: &Path) -> Option<PathBuf> {
    if !may_alias_root(canonical_root, target) {
        return None;
    }
    let mut ancestor = PathBuf::new();
    let mut components = target.components();
    while let Some(comp) = components.next() {
        ancestor.push(comp.as_os_str());
        if matches!(comp, Component::Prefix(_)) {
            continue;
        }
        // An ancestor that cannot be resolved cannot be proven to be the root.
        let is_root = canonicalize_strict_ancestor(&ancestor)
            .is_ok_and(|resolved| is_equal_canonical(&resolved, canonical_root));
        if is_root {
            let mut anchored = canonical_root.to_path_buf();
            anchored.extend(components);
            return Some(anchored);
        }
    }
    None
}

/// Resolves `target` lexically and returns it spelled from `canonical_root`, or fails when it is
/// not below that root. Links below the root are not followed here.
fn resolve_below_root(canonical_root: &Path, target: &Path, root: &Path) -> Result<PathBuf> {
    let raw_target = strip_verbatim_prefix(target);
    let is_absolute = raw_target.is_absolute();
    let full_target = if is_absolute {
        raw_target
    } else {
        canonical_root.join(raw_target)
    };
    let normalized = normalize_lexical_components(&full_target, target, root)?;
    if is_contained_canonical(canonical_root, &normalized) {
        return Ok(normalized);
    }
    let anchored = if is_absolute {
        anchor_alias_to_root(canonical_root, &normalized)
    } else {
        None
    };
    anchored.ok_or_else(|| {
        anyhow!(
            "Path security violation: Path traversal detected. Target '{target:?}' escapes root '{root:?}'"
        )
    })
}

/// Rejects Windows device names on every platform, with or without an extension, so a project
/// stays usable on all of them. Same policy as src/utils/path_containment.js.
fn assert_no_windows_reserved_device(path: &Path) -> Result<()> {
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
    Ok(())
}

/// Checks a target as supplied, before it reaches the filesystem. Outside Windows, a directory
/// above the root may legitimately be called e.g. `aux`, so absolute targets are left to the
/// below-root check in `assert_within_root`.
fn assert_supplied_target_has_no_reserved_device(target: &Path) -> Result<()> {
    if cfg!(windows) || target.is_relative() {
        assert_no_windows_reserved_device(target)?;
    }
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
    assert_supplied_target_has_no_reserved_device(target)?;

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

    let normalized = resolve_below_root(&canonical_root, target, root)?;
    let below_root: PathBuf = normalized
        .components()
        .skip(canonical_root.components().count())
        .collect();
    assert_no_windows_reserved_device(&below_root)?;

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
    let mut curr = resolve_below_root(canonical_root, target, canonical_root)?;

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
    assert_supplied_target_has_no_reserved_device(raw_path)?;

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
        return Err(anyhow!(
            "Security Violation: Null byte detected in filename."
        ));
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

/// Test-only helpers for isolated directories and directory links.
#[cfg(test)]
pub(crate) mod test_support {
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicU64, Ordering};

    static NEXT_ID: AtomicU64 = AtomicU64::new(0);

    /// A unique temporary directory that is removed on drop, including when a test panics.
    pub struct TestDir {
        path: PathBuf,
    }

    impl TestDir {
        pub fn new(label: &str) -> Self {
            let nanos = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let path = std::env::temp_dir().join(format!(
                "tk_{label}_{}_{}_{nanos}",
                std::process::id(),
                NEXT_ID.fetch_add(1, Ordering::Relaxed)
            ));
            std::fs::create_dir_all(&path).unwrap();
            Self { path }
        }

        /// The directory as spelled by the operating system's temp path.
        pub fn path(&self) -> &Path {
            &self.path
        }

        /// The directory with every link and short name resolved.
        pub fn canonical(&self) -> PathBuf {
            super::strip_verbatim_prefix(&self.path.canonicalize().unwrap())
        }
    }

    impl Drop for TestDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.path);
        }
    }

    /// Creates a directory link. Windows uses a junction, which needs no special privilege.
    pub fn link_dir(target: &Path, link: &Path) {
        #[cfg(unix)]
        std::os::unix::fs::symlink(target, link).unwrap();
        #[cfg(windows)]
        {
            let out = std::process::Command::new("cmd")
                .args(["/C", "mklink", "/J"])
                // mklink reads a forward slash as a switch; `components` yields backslashes.
                .arg(link.components().collect::<PathBuf>())
                .arg(target.components().collect::<PathBuf>())
                .output()
                .unwrap();
            assert!(out.status.success(), "mklink /J failed: {out:?}");
        }
        assert!(std::fs::symlink_metadata(link)
            .unwrap()
            .file_type()
            .is_symlink());
    }
}

#[cfg(test)]
mod tests {
    use super::test_support::{link_dir, TestDir};
    use super::*;

    #[test]
    fn test_assert_within_root_valid() {
        let temp_dir = TestDir::new("sec_root");
        let result = assert_within_root(temp_dir.path(), Path::new("sub/file.txt"));
        assert!(result.is_ok());
    }

    #[test]
    fn test_assert_within_root_relative_target_in_non_cwd_root() {
        let temp_dir = TestDir::new("sec_relative_root");
        let sub_dir = temp_dir.path().join("nested");
        let _ = std::fs::create_dir_all(&sub_dir);
        let target_file = sub_dir.join("data.txt");
        let _ = std::fs::write(&target_file, "payload");

        // Target is relative to temp_dir, which is distinct from CWD
        let result = assert_within_root(temp_dir.path(), Path::new("nested/data.txt"));
        assert!(result.is_ok());
    }

    #[test]
    fn test_assert_within_root_reject_parent_traversal() {
        let temp_dir = TestDir::new("sec_traversal");
        let result = assert_within_root(temp_dir.path(), Path::new("../../etc/passwd"));
        assert!(result.is_err());
        let err_msg = result.unwrap_err().to_string();
        assert!(err_msg.contains("Path security violation"));
    }

    #[test]
    fn test_assert_within_root_reject_null_byte() {
        let temp_dir = TestDir::new("sec_null");
        let result = assert_within_root(temp_dir.path(), Path::new("foo\0bar"));
        assert!(result.is_err());
        assert!(result.unwrap_err().to_string().contains("Null byte"));
    }

    #[test]
    fn test_assert_within_root_reject_unverifiable_nonexistent_ancestor() {
        let temp_dir = TestDir::new("sec_sibling");
        let root = temp_dir.path().join("project");
        let outside_dir = temp_dir.path().join("project-evil");
        std::fs::create_dir_all(&root).unwrap();
        let result = assert_within_root(&root, &outside_dir.join("nested/file.txt"));
        assert!(result.is_err());
        assert!(result
            .unwrap_err()
            .to_string()
            .contains("Path security violation"));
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
        let temp_dir =
            std::env::temp_dir().join(format!("tribunal_sec_contain_{}", std::process::id()));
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

        assert_eq!(
            sanitize_filename_stem("react-specialist").unwrap(),
            "react-specialist"
        );
        assert_eq!(
            sanitize_filename_stem("a/b:c<script>").unwrap(),
            "a_b_c_script_"
        );
        assert!(sanitize_filename_stem("..").is_err());
        assert!(sanitize_filename_stem("a..b").is_err());
        assert!(sanitize_filename_stem("CON").is_err());
        assert!(sanitize_filename_stem("").is_err());

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    const RESERVED_DEVICES: [&str; 22] = [
        "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
        "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
    ];

    /// `<tmp>/project` (the root) with a file, next to `<tmp>/project-evil` (outside the root).
    fn project_fixture(label: &str) -> (TestDir, PathBuf, PathBuf) {
        let dir = TestDir::new(label);
        let root = dir.path().join("project");
        let outside = dir.path().join("project-evil");
        std::fs::create_dir_all(root.join("nested")).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(root.join("nested").join("data.txt"), "ok").unwrap();
        std::fs::write(outside.join("secret.txt"), "secret").unwrap();
        (dir, root, outside)
    }

    fn assert_violation(result: Result<PathBuf>, what: &str) {
        match result {
            Ok(path) => panic!("{what} must be rejected, but resolved to {path:?}"),
            Err(e) => assert!(
                e.to_string().to_lowercase().contains("security violation"),
                "{what} failed for an unrelated reason: {e}"
            ),
        }
    }

    #[test]
    fn accepts_root_and_descendants_as_relative_and_absolute_paths() {
        let (dir, root, _) = project_fixture("sec_accept");
        let canonical = dir.canonical().join("project");

        assert_eq!(assert_within_root(&root, &root).unwrap(), canonical);
        assert_eq!(
            assert_within_root(&root, Path::new(".")).unwrap(),
            canonical
        );
        for rel in [
            "nested",
            "nested/data.txt",
            "nested/new.txt",
            "a/b/new.txt",
            "nested/../nested/data.txt",
        ] {
            let expected = match rel {
                "nested/../nested/data.txt" => canonical.join("nested").join("data.txt"),
                _ => rel.split('/').fold(canonical.clone(), |p, s| p.join(s)),
            };
            assert_eq!(
                assert_within_root(&root, Path::new(rel)).unwrap(),
                expected,
                "relative {rel}"
            );
            assert_eq!(
                assert_within_root(&root, &root.join(rel)).unwrap(),
                expected,
                "absolute {rel}"
            );
            assert_eq!(
                contain_path_in_root(&root, root.join(rel).to_str().unwrap()).unwrap(),
                expected,
                "contain_path_in_root {rel}"
            );
        }
    }

    /// Regression: macOS temp paths (`/var` -> `/private/var`) and Windows 8.3 names spell the
    /// authorized root differently from its canonical form.
    #[test]
    fn accepts_absolute_targets_when_root_is_reached_through_an_alias() {
        let (dir, root, _) = project_fixture("sec_alias");
        let canonical = dir.canonical().join("project");
        let holder = TestDir::new("sec_alias_link");
        let alias_parent = holder.path().join("alias");
        link_dir(dir.path(), &alias_parent);
        let alias_root = alias_parent.join("project");

        for (root_spelling, target_base) in [
            (&alias_root, &alias_root),
            (&canonical, &alias_root),
            (&alias_root, &canonical),
            (&root, &alias_root),
        ] {
            assert_eq!(
                assert_within_root(root_spelling, target_base).unwrap(),
                canonical
            );
            for rel in ["nested", "nested/data.txt", "nested/new.txt", "a/b/new.txt"] {
                let expected = rel.split('/').fold(canonical.clone(), |p, s| p.join(s));
                let target = target_base.join(rel);
                assert_eq!(
                    assert_within_root(root_spelling, &target).unwrap(),
                    expected
                );
                assert_eq!(
                    contain_path_in_root(root_spelling, target.to_str().unwrap()).unwrap(),
                    expected
                );
            }
        }

        // The root itself may be a link, and may not exist yet.
        let root_link = holder.path().join("root-link");
        link_dir(&root, &root_link);
        assert_eq!(
            contain_path_in_root(&root_link, root_link.join("nested").to_str().unwrap()).unwrap(),
            canonical.join("nested")
        );
        let future_root = alias_root.join("later").join("sdd");
        assert_eq!(
            assert_within_root(&future_root, &future_root.join("plan")).unwrap(),
            canonical.join("later").join("sdd").join("plan")
        );
    }

    #[test]
    fn alias_resolution_does_not_authorize_paths_outside_the_root() {
        let (dir, root, outside) = project_fixture("sec_alias_reject");
        let holder = TestDir::new("sec_alias_reject_link");
        let alias_parent = holder.path().join("alias");
        link_dir(dir.path(), &alias_parent);
        let alias_root = alias_parent.join("project");
        link_dir(&outside, &root.join("escape"));
        link_dir(&root.join("nested"), &root.join("inner-link"));
        let into_subdir = holder.path().join("into-subdir");
        link_dir(&root.join("nested"), &into_subdir);

        for (target, what) in [
            (alias_parent.clone(), "aliased parent of the root"),
            (
                alias_parent.join("project-evil").join("secret.txt"),
                "aliased sibling sharing the root's name prefix",
            ),
            (
                alias_root.join("..").join("project-evil"),
                "parent traversal through the alias",
            ),
            (
                alias_root.join("escape").join("secret.txt"),
                "link inside the aliased root that leaves it",
            ),
            (
                into_subdir.join("data.txt"),
                "external link that skips the root",
            ),
        ] {
            assert_violation(assert_within_root(&alias_root, &target), what);
            assert_violation(assert_within_root(&root, &target), what);
            assert_violation(
                contain_path_in_root(&alias_root, target.to_str().unwrap()),
                what,
            );
        }

        // Links below the root stay forbidden for contain_path_in_root, however the root is spelled.
        for base in [&root, &alias_root] {
            let err = contain_path_in_root(
                base,
                base.join("inner-link").join("data.txt").to_str().unwrap(),
            )
            .expect_err("link below the root must be rejected");
            assert!(err.to_string().contains("Symlink rejected"), "{err}");
        }
    }

    #[test]
    fn rejects_traversal_external_and_prefix_sibling_paths() {
        let (_dir, root, outside) = project_fixture("sec_reject");
        for (target, what) in [
            (PathBuf::from(".."), "parent directory"),
            (
                PathBuf::from("../project-evil/secret.txt"),
                "relative sibling",
            ),
            (
                PathBuf::from("nested/../../project-evil/secret.txt"),
                "traversal after a valid component",
            ),
            (root.join("..").join("project-evil"), "absolute traversal"),
            (outside.clone(), "existing sibling sharing the name prefix"),
            (outside.join("missing.txt"), "missing file in the sibling"),
            (std::env::temp_dir(), "absolute external directory"),
        ] {
            assert_violation(assert_within_root(&root, &target), what);
            assert_violation(contain_path_in_root(&root, target.to_str().unwrap()), what);
        }
    }

    #[test]
    fn rejects_escaping_nested_and_dangling_links() {
        let (dir, root, outside) = project_fixture("sec_links");
        link_dir(&outside, &root.join("escape"));
        link_dir(&outside, &root.join("nested").join("escape"));
        // A link to a link that leaves the root.
        link_dir(&root.join("escape"), &root.join("chained"));
        let gone = dir.path().join("gone");
        std::fs::create_dir(&gone).unwrap();
        link_dir(&gone, &root.join("dangling"));
        std::fs::remove_dir(&gone).unwrap();

        for rel in [
            "escape",
            "escape/secret.txt",
            "escape/new.txt",
            "nested/escape/secret.txt",
            "chained/secret.txt",
            "dangling",
            "dangling/new.txt",
        ] {
            assert_violation(assert_within_root(&root, Path::new(rel)), rel);
            assert_violation(assert_within_root(&root, &root.join(rel)), rel);
            assert_violation(contain_path_in_root(&root, rel), rel);
        }
    }

    /// Same policy as `validateLexicalPath` in src/utils/path_containment.js.
    #[test]
    fn rejects_reserved_device_names_on_every_platform() {
        let (_dir, root, _) = project_fixture("sec_reserved");
        for name in RESERVED_DEVICES {
            let lower = name.to_ascii_lowercase();
            for variant in [
                name.to_string(),
                lower.clone(),
                format!("{name}.txt"),
                format!("{lower}.tar.gz"),
            ] {
                assert_violation(assert_within_root(&root, Path::new(&variant)), &variant);
                assert_violation(
                    assert_within_root(&root, &root.join("nested").join(&variant)),
                    &variant,
                );
                assert_violation(
                    contain_path_in_root(&root, &format!("{variant}/child.txt")),
                    &variant,
                );
                assert!(sanitize_filename_stem(&variant).is_err(), "{variant}");
            }
        }
        for name in [
            "CONSOLE",
            "console.log",
            "auxiliary",
            "null",
            "COM",
            "COM0",
            "COM10",
            "LPT",
            "lpt10.txt",
            "my.con",
            "a-nul",
        ] {
            assert!(
                assert_within_root(&root, Path::new(name)).is_ok(),
                "{name} is a legitimate filename"
            );
            assert!(sanitize_filename_stem(name).is_ok(), "{name}");
        }
    }

    /// Windows cannot have such a directory; elsewhere it is the user's own, already trusted root.
    #[cfg(unix)]
    #[test]
    fn reserved_name_above_the_root_does_not_block_the_project() {
        let dir = TestDir::new("sec_reserved_parent");
        let root = dir.path().join("aux").join("project");
        std::fs::create_dir_all(&root).unwrap();
        assert!(assert_within_root(&root, &root.join("src/main.rs")).is_ok());
        assert_violation(assert_within_root(&root, &root.join("aux")), "aux in root");
    }

    #[cfg(windows)]
    #[test]
    fn handles_windows_path_forms() {
        let (dir, root, outside) = project_fixture("sec_windows");
        let canonical = dir.canonical().join("project");
        let expected = canonical.join("nested").join("data.txt");
        let canonical_str = canonical.to_str().unwrap();

        for accepted in [
            r"nested\data.txt".to_string(),
            "nested/data.txt".to_string(),
            r".\nested/../nested\data.txt".to_string(),
            format!(r"{canonical_str}\nested/data.txt"),
            format!("{}/nested/data.txt", canonical_str.replace('\\', "/")),
            format!(r"\\?\{canonical_str}\nested\data.txt"),
        ] {
            assert_eq!(
                contain_path_in_root(&root, &accepted).unwrap(),
                expected,
                "{accepted}"
            );
        }
        let upper = canonical_str.to_uppercase();
        assert!(assert_within_root(&root, Path::new(&upper)).is_ok());

        let drive = &canonical_str[..2];
        for rejected in [
            format!("{drive}nested"),
            format!(r"{drive}..\project-evil"),
            r"\Windows\System32".to_string(),
            r"C:\Windows\System32".to_string(),
            r"..\project-evil/secret.txt".to_string(),
            r"\\server.invalid\share\file.txt".to_string(),
            "//server.invalid/share/file.txt".to_string(),
            r"\\?\UNC\server.invalid\share\file.txt".to_string(),
            format!(r"\\?\{}\secret.txt", outside.display()),
            format!(r"\\.\{canonical_str}\nested\data.txt"),
        ] {
            assert_violation(assert_within_root(&root, Path::new(&rejected)), &rejected);
            assert_violation(contain_path_in_root(&root, &rejected), &rejected);
        }
    }

    #[cfg(windows)]
    #[test]
    fn network_paths_are_only_resolved_on_the_root_share() {
        let local = Path::new(r"C:\project");
        let shared = Path::new(r"\\server\share\project");
        assert!(may_alias_root(local, Path::new(r"D:\alias\file")));
        assert!(may_alias_root(shared, Path::new(r"\\SERVER\Share\x")));
        for target in [r"\\server\share\x", r"\\.\C:\project\x", r"\\?\C:\project"] {
            assert!(!may_alias_root(local, Path::new(target)), "{target}");
        }
        assert!(!may_alias_root(shared, Path::new(r"\\server\other\x")));
        assert!(!may_alias_root(shared, Path::new(r"\\evil\share\x")));
    }

    /// 8.3 names are the form GitHub's Windows runners use for TEMP (`RUNNER~1`).
    #[cfg(windows)]
    #[test]
    fn accepts_short_name_spelling_of_the_root() {
        let short = Path::new(r"C:\PROGRA~1");
        let long = Path::new(r"C:\Program Files");
        let same = matches!(
            (short.canonicalize(), long.canonicalize()),
            (Ok(a), Ok(b)) if a == b
        );
        if !same {
            eprintln!("skipped: this volume has no 8.3 name for C:\\Program Files");
            return;
        }
        for (root, target) in [(short, short), (long, short), (short, long)] {
            assert_eq!(
                assert_within_root(root, &target.join("tk-missing").join("file.txt")).unwrap(),
                long.join("tk-missing").join("file.txt")
            );
        }
        assert_violation(
            assert_within_root(short, Path::new(r"C:\PROGRA~1-evil\file.txt")),
            "sibling of the short name",
        );
    }
}
