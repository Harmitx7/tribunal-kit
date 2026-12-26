use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::{self, File, OpenOptions};
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::OnceLock;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

pub const LOCK_SCHEMA_VERSION: u32 = 1;
pub const DEFAULT_TTL_MS: u64 = 10_000;
pub const DEFAULT_WAIT_TIMEOUT_MS: u64 = 15_000;
const IN_FLIGHT_INIT_GRACE_MS: u64 = 1_500;
const WINDOWS_START_TIME_TOLERANCE_MS: i64 = 3_000;

static NONCE_COUNTER: AtomicU64 = AtomicU64::new(1);
static SELF_START_TIME: OnceLock<String> = OnceLock::new();
static CACHED_HOSTNAME: OnceLock<String> = OnceLock::new();

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LockOwnerRecord {
    pub version: u32,
    pub runtime: String,
    pub pid: u32,
    pub host: String,
    pub proc_start_time: String,
    pub nonce: String,
    pub generation: u64,
    pub acquired_at_ms: u64,
    pub heartbeat_ms: u64,
    pub ttl_ms: u64,
    pub operation: String,
}

#[derive(Debug)]
pub struct OwnershipLockGuard {
    pub lock_path: PathBuf,
    pub recovery_lock_path: PathBuf,
    pub owner: LockOwnerRecord,
    #[cfg(unix)]
    ino_dev: Option<(u64, u64)>,
    heartbeat_mono: Instant,
    released: bool,
}

impl OwnershipLockGuard {
    pub fn release(&mut self) -> Result<bool> {
        if self.released {
            return Ok(false);
        }
        #[cfg(unix)]
        let expected_ino = self.ino_dev;
        #[cfg(not(unix))]
        let expected_ino: Option<(u64, u64)> = None;
        let outcome = release_if_owner(
            &self.lock_path,
            &self.recovery_lock_path,
            &self.owner,
            self.heartbeat_mono.elapsed(),
            expected_ino,
        )?;
        if matches!(
            outcome,
            ReleaseOutcome::Released | ReleaseOutcome::Absent | ReleaseOutcome::OwnerMismatch
        ) {
            self.released = true;
        }
        Ok(matches!(outcome, ReleaseOutcome::Released))
    }

    #[cfg(test)]
    pub fn refresh(&mut self) -> Result<LockOwnerRecord> {
        if self.released {
            bail!(
                "Cannot refresh released lock at {}",
                self.lock_path.display()
            );
        }
        let rec_owner =
            acquire_recovery_lock_spin(&self.recovery_lock_path, 1_000)?.ok_or_else(|| {
                anyhow::anyhow!(
                    "Failed to acquire recovery lock to refresh {}",
                    self.lock_path.display()
                )
            })?;
        let res = (|| -> Result<LockOwnerRecord> {
            assert_lock_held(&self.lock_path, &self.owner)?;
            let mut updated = self.owner.clone();
            updated.heartbeat_ms = now_ms();
            let payload = serde_json::to_string_pretty(&updated)?;
            let tmp_name = format!(
                "{}.hb.{}.{}",
                self.lock_path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("lock"),
                std::process::id(),
                generate_nonce()
            );
            let tmp_path = self
                .lock_path
                .parent()
                .unwrap_or_else(|| Path::new("."))
                .join(tmp_name);
            let write_res: Result<()> = (|| {
                let mut f = OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&tmp_path)?;
                f.write_all(payload.as_bytes())?;
                f.sync_all()?;
                drop(f);
                for retry in 0..8u64 {
                    assert_lock_held(&self.lock_path, &self.owner)?;
                    check_no_symlink_target_and_parent(&self.lock_path)?;
                    match fs::rename(&tmp_path, &self.lock_path) {
                        Ok(()) => {
                            sync_parent_dir(&self.lock_path)?;
                            return Ok(());
                        }
                        Err(e) if is_transient_win_contention(&e) && retry < 7 => {
                            std::thread::sleep(Duration::from_millis(6 + retry * 5));
                        }
                        Err(e) => return Err(e.into()),
                    }
                }
                Ok(())
            })();
            if let Err(e) = write_res {
                let _ = fs::remove_file(&tmp_path);
                return Err(e);
            }
            self.owner = updated.clone();
            self.heartbeat_mono = Instant::now();
            #[cfg(unix)]
            if let Ok(m) = fs::symlink_metadata(&self.lock_path) {
                use std::os::unix::fs::MetadataExt;
                self.ino_dev = Some((m.dev(), m.ino()));
            }
            Ok(updated)
        })();
        release_recovery_lock_only(&self.recovery_lock_path, &rec_owner);
        res
    }

    pub fn assert_held(&self) -> Result<()> {
        if self.released {
            bail!(
                "Ownership lock already released at {}",
                self.lock_path.display()
            );
        }
        assert_lock_held(&self.lock_path, &self.owner)
    }
}

impl Drop for OwnershipLockGuard {
    fn drop(&mut self) {
        if !self.released {
            #[cfg(unix)]
            let expected_ino = self.ino_dev;
            #[cfg(not(unix))]
            let expected_ino: Option<(u64, u64)> = None;
            if let Ok(outcome) = release_if_owner(
                &self.lock_path,
                &self.recovery_lock_path,
                &self.owner,
                self.heartbeat_mono.elapsed(),
                expected_ino,
            ) {
                if matches!(
                    outcome,
                    ReleaseOutcome::Released
                        | ReleaseOutcome::Absent
                        | ReleaseOutcome::OwnerMismatch
                ) {
                    self.released = true;
                }
            }
        }
    }
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn generate_nonce() -> String {
    let seq = NONCE_COUNTER.fetch_add(1, Ordering::Relaxed);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let pid = std::process::id();
    let stack_addr = (&seq as *const u64) as usize;
    let mut hasher = Sha256::new();
    hasher.update(nanos.to_le_bytes());
    hasher.update(pid.to_le_bytes());
    hasher.update(seq.to_le_bytes());
    hasher.update(stack_addr.to_le_bytes());
    let digest = hasher.finalize();
    digest[..16].iter().map(|b| format!("{b:02x}")).collect()
}

fn resolve_hostname_uncached() -> String {
    if let Ok(name) = std::env::var("COMPUTERNAME") {
        let trimmed = name.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    if let Ok(name) = std::env::var("HOSTNAME") {
        let trimmed = name.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    #[cfg(target_os = "linux")]
    if let Ok(raw) = fs::read_to_string("/proc/sys/kernel/hostname") {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    if let Ok(raw) = fs::read_to_string("/etc/hostname") {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    #[cfg(unix)]
    if let Ok(out) = std::process::Command::new("hostname").output() {
        if out.status.success() {
            let trimmed = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if !trimmed.is_empty() {
                return trimmed;
            }
        }
    }
    "localhost".to_string()
}

pub fn current_hostname() -> String {
    CACHED_HOSTNAME
        .get_or_init(resolve_hostname_uncached)
        .clone()
}

fn is_same_host(recorded: &str, current: &str) -> bool {
    let a = recorded.trim();
    let b = current.trim();
    if a.is_empty() {
        return true;
    }
    if cfg!(windows) {
        return a.eq_ignore_ascii_case(b);
    }
    if a == b {
        return true;
    }
    let a_short = a.strip_suffix(".local").unwrap_or(a);
    let b_short = b.strip_suffix(".local").unwrap_or(b);
    a_short == b_short
}

#[cfg(windows)]
mod win_proc {
    #[repr(C)]
    #[derive(Clone, Copy)]
    pub struct FileTime {
        pub dw_low_date_time: u32,
        pub dw_high_date_time: u32,
    }

    pub const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    pub const SYNCHRONIZE: u32 = 0x0010_0000;
    pub const WAIT_TIMEOUT: u32 = 0x0000_0102;
    pub const STILL_ACTIVE: u32 = 259;
    pub const ERROR_ACCESS_DENIED: u32 = 5;

    #[link(name = "kernel32")]
    extern "system" {
        pub fn GetCurrentProcess() -> isize;
        pub fn OpenProcess(
            dw_desired_access: u32,
            b_inherit_handle: i32,
            dw_process_id: u32,
        ) -> isize;
        pub fn GetProcessTimes(
            h_process: isize,
            lp_creation_time: *mut FileTime,
            lp_exit_time: *mut FileTime,
            lp_kernel_time: *mut FileTime,
            lp_user_time: *mut FileTime,
        ) -> i32;
        pub fn GetExitCodeProcess(h_process: isize, lp_exit_code: *mut u32) -> i32;
        pub fn WaitForSingleObject(h_handle: isize, dw_milliseconds: u32) -> u32;
        pub fn CloseHandle(h_object: isize) -> i32;
        pub fn GetLastError() -> u32;
    }

    pub fn filetime_to_unix_ms(ft: FileTime) -> Option<String> {
        let ticks = ((ft.dw_high_date_time as u64) << 32) | (ft.dw_low_date_time as u64);
        let unix_ms = (ticks / 10_000).checked_sub(11_644_473_600_000)?;
        Some(unix_ms.to_string())
    }
}

// Every platform matches on all variants, but only Windows can observe `AccessDenied`
// and Linux never reports `Unknown`.
#[cfg_attr(not(windows), allow(dead_code))]
#[derive(Debug, PartialEq, Eq)]
pub enum PidLiveness {
    Alive,
    Dead,
    AccessDenied,
    Unknown,
}

pub fn check_pid_alive(pid: u32) -> PidLiveness {
    if pid == 0 {
        return PidLiveness::Dead;
    }

    #[cfg(windows)]
    {
        unsafe {
            let mut has_sync = true;
            let mut handle = win_proc::OpenProcess(
                win_proc::PROCESS_QUERY_LIMITED_INFORMATION | win_proc::SYNCHRONIZE,
                0,
                pid,
            );
            if handle == 0 {
                let first_err = win_proc::GetLastError();
                if first_err == win_proc::ERROR_ACCESS_DENIED {
                    has_sync = false;
                    handle =
                        win_proc::OpenProcess(win_proc::PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
                }
            }
            if handle == 0 {
                let err = win_proc::GetLastError();
                if err == win_proc::ERROR_ACCESS_DENIED {
                    return PidLiveness::AccessDenied;
                }
                return PidLiveness::Dead;
            }
            let wait_res = if has_sync {
                Some(win_proc::WaitForSingleObject(handle, 0))
            } else {
                None
            };
            let mut exit_code: u32 = 0;
            let ok = win_proc::GetExitCodeProcess(handle, &mut exit_code);
            win_proc::CloseHandle(handle);
            if ok == 0 {
                return PidLiveness::Unknown;
            }
            if exit_code == win_proc::STILL_ACTIVE {
                if matches!(wait_res, Some(w) if w != win_proc::WAIT_TIMEOUT) {
                    PidLiveness::Dead
                } else {
                    PidLiveness::Alive
                }
            } else {
                PidLiveness::Dead
            }
        }
    }

    #[cfg(target_os = "linux")]
    {
        let proc_dir = PathBuf::from(format!("/proc/{pid}"));
        if proc_dir.exists() {
            PidLiveness::Alive
        } else {
            PidLiveness::Dead
        }
    }

    #[cfg(all(unix, not(target_os = "linux")))]
    {
        let output = std::process::Command::new("ps")
            .args(["-p", &pid.to_string(), "-o", "pid="])
            .output();
        match output {
            Ok(out)
                if out.status.success()
                    && !String::from_utf8_lossy(&out.stdout).trim().is_empty() =>
            {
                PidLiveness::Alive
            }
            Ok(_) => PidLiveness::Dead,
            Err(_) => PidLiveness::Unknown,
        }
    }
}

pub fn inspect_proc_start_time(pid: u32) -> Option<String> {
    #[cfg(windows)]
    unsafe {
        let handle = if pid == std::process::id() {
            win_proc::GetCurrentProcess()
        } else {
            win_proc::OpenProcess(win_proc::PROCESS_QUERY_LIMITED_INFORMATION, 0, pid)
        };
        if handle == 0 {
            return None;
        }
        let mut create = win_proc::FileTime {
            dw_low_date_time: 0,
            dw_high_date_time: 0,
        };
        let mut exit = create;
        let mut kernel = create;
        let mut user = create;
        let ok = win_proc::GetProcessTimes(handle, &mut create, &mut exit, &mut kernel, &mut user);
        if pid != std::process::id() {
            win_proc::CloseHandle(handle);
        }
        if ok == 0 {
            return None;
        }
        win_proc::filetime_to_unix_ms(create)
    }

    #[cfg(target_os = "linux")]
    {
        let path = if pid == std::process::id() {
            PathBuf::from("/proc/self/stat")
        } else {
            PathBuf::from(format!("/proc/{pid}/stat"))
        };
        let raw = fs::read_to_string(path).ok()?;
        let close = raw.rfind(')')?;
        let tail = raw.get(close + 1..)?.trim();
        let fields: Vec<&str> = tail.split_whitespace().collect();
        fields.get(19).map(|s| (*s).to_string())
    }

    #[cfg(all(unix, not(target_os = "linux")))]
    {
        let output = std::process::Command::new("ps")
            .args(["-p", &pid.to_string(), "-o", "lstart="])
            .output()
            .ok()?;
        if !output.status.success() {
            return None;
        }
        let s = String::from_utf8_lossy(&output.stdout).trim().to_string();
        if s.is_empty() {
            None
        } else {
            Some(s)
        }
    }
}

pub fn self_proc_start_time() -> String {
    SELF_START_TIME
        .get_or_init(|| {
            inspect_proc_start_time(std::process::id()).unwrap_or_else(|| now_ms().to_string())
        })
        .clone()
}

fn normalize_windows_start_ms(value: &str) -> Option<i64> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(ms) = trimmed.parse::<i64>() {
        return Some(ms);
    }
    chrono::DateTime::parse_from_rfc3339(trimmed)
        .ok()
        .map(|dt| dt.timestamp_millis())
}

pub fn is_same_process_identity(recorded: &str, live: &str) -> bool {
    let rec = recorded.trim();
    let cur = live.trim();
    if rec.is_empty() || cur.is_empty() {
        return false;
    }
    if rec == cur {
        return true;
    }
    if cfg!(windows) {
        if let (Some(rec_ms), Some(cur_ms)) = (
            normalize_windows_start_ms(rec),
            normalize_windows_start_ms(cur),
        ) {
            return (cur_ms - rec_ms).abs() <= WINDOWS_START_TIME_TOLERANCE_MS;
        }
    }
    false
}

fn check_no_symlink_target_and_parent(path: &Path) -> Result<()> {
    let abs_path = if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()?.join(path)
    };
    let mut cursor = PathBuf::new();
    for comp in abs_path.components() {
        use std::path::Component;
        match comp {
            Component::Prefix(p) => cursor.push(p.as_os_str()),
            Component::RootDir => cursor.push(comp.as_os_str()),
            Component::CurDir => {}
            Component::ParentDir => {
                cursor.pop();
            }
            Component::Normal(seg) => {
                cursor.push(seg);
                #[cfg(target_os = "macos")]
                if cursor == Path::new("/tmp") || cursor == Path::new("/var") {
                    continue;
                }
                for retry in 0..10u64 {
                    match fs::symlink_metadata(&cursor) {
                        Ok(meta) => {
                            if meta.file_type().is_symlink() {
                                bail!(
                                    "Security Violation: Symlink prohibited at lock/storage path {}",
                                    cursor.display()
                                );
                            }
                            break;
                        }
                        Err(e) if e.kind() == ErrorKind::NotFound => break,
                        Err(e) if is_transient_win_contention(&e) && retry < 9 => {
                            std::thread::sleep(Duration::from_millis(5 + retry * 5));
                        }
                        Err(e) => return Err(e.into()),
                    }
                }
            }
        }
    }
    Ok(())
}

#[derive(Debug)]
enum ReadLockState {
    Absent,
    Symlink,
    TransientContention,
    EmptyOrCorrupt {
        mtime_ms: u64,
    },
    Valid {
        record: LockOwnerRecord,
        mtime_ms: u64,
    },
}

fn metadata_mtime_ms(meta: &fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn read_lock_state(lock_path: &Path) -> Result<ReadLockState> {
    let meta = match fs::symlink_metadata(lock_path) {
        Ok(m) => m,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(ReadLockState::Absent),
        Err(e) if is_transient_win_contention(&e) => return Ok(ReadLockState::TransientContention),
        Err(e) => return Err(e.into()),
    };
    if meta.file_type().is_symlink() {
        return Ok(ReadLockState::Symlink);
    }
    let mtime_ms = metadata_mtime_ms(&meta);
    let raw = match fs::read_to_string(lock_path) {
        Ok(c) => c,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(ReadLockState::Absent),
        Err(e) if is_transient_win_contention(&e) => return Ok(ReadLockState::TransientContention),
        Err(e) => return Err(e.into()),
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(ReadLockState::EmptyOrCorrupt { mtime_ms });
    }
    match serde_json::from_str::<LockOwnerRecord>(trimmed) {
        Ok(rec) if !rec.nonce.is_empty() && rec.pid > 0 => Ok(ReadLockState::Valid {
            record: rec,
            mtime_ms,
        }),
        _ => Ok(ReadLockState::EmptyOrCorrupt { mtime_ms }),
    }
}

#[derive(Debug, PartialEq, Eq)]
enum LivenessVerdict {
    Absent,
    Symlink,
    InFlightInit,
    ActiveUnexpired,
    AliveSameProcess,
    AliveUnverified,
    RemoteHost,
    StaleDeadPid,
    StalePidRecycled,
    StaleCorruptExpired,
}

fn evaluate_lock_liveness(state: &ReadLockState, default_ttl_ms: u64) -> LivenessVerdict {
    let cur_ms = now_ms();
    match state {
        ReadLockState::Absent => LivenessVerdict::Absent,
        ReadLockState::Symlink => LivenessVerdict::Symlink,
        ReadLockState::TransientContention => LivenessVerdict::InFlightInit,
        ReadLockState::EmptyOrCorrupt { mtime_ms } => {
            let age = cur_ms.saturating_sub(*mtime_ms);
            if age < IN_FLIGHT_INIT_GRACE_MS {
                LivenessVerdict::InFlightInit
            } else if age >= default_ttl_ms.max(IN_FLIGHT_INIT_GRACE_MS) {
                LivenessVerdict::StaleCorruptExpired
            } else {
                LivenessVerdict::ActiveUnexpired
            }
        }
        ReadLockState::Valid { record, mtime_ms } => {
            let eff_ttl = if record.ttl_ms > 0 {
                record.ttl_ms
            } else {
                default_ttl_ms
            };
            let last_beat = if record.heartbeat_ms > 0 {
                record.heartbeat_ms
            } else if record.acquired_at_ms > 0 {
                record.acquired_at_ms
            } else {
                *mtime_ms
            };
            let age = cur_ms.saturating_sub(last_beat);
            let cur_host = current_hostname();
            if !is_same_host(&record.host, &cur_host) {
                return if age < eff_ttl {
                    LivenessVerdict::ActiveUnexpired
                } else {
                    LivenessVerdict::RemoteHost
                };
            }

            let pid_liveness = check_pid_alive(record.pid);
            if matches!(pid_liveness, PidLiveness::Dead) {
                return LivenessVerdict::StaleDeadPid;
            }

            if age < eff_ttl {
                return LivenessVerdict::ActiveUnexpired;
            }

            match pid_liveness {
                PidLiveness::Dead => LivenessVerdict::StaleDeadPid,
                PidLiveness::Alive => {
                    if record.proc_start_time.is_empty() {
                        return LivenessVerdict::AliveUnverified;
                    }
                    match inspect_proc_start_time(record.pid) {
                        Some(live_start) => {
                            if is_same_process_identity(&record.proc_start_time, &live_start) {
                                LivenessVerdict::AliveSameProcess
                            } else {
                                LivenessVerdict::StalePidRecycled
                            }
                        }
                        None => LivenessVerdict::AliveUnverified,
                    }
                }
                PidLiveness::AccessDenied | PidLiveness::Unknown => {
                    LivenessVerdict::AliveUnverified
                }
            }
        }
    }
}

fn build_owner_record(operation: &str, ttl_ms: u64, generation: u64) -> LockOwnerRecord {
    let ts = now_ms();
    LockOwnerRecord {
        version: LOCK_SCHEMA_VERSION,
        runtime: "rust".to_string(),
        pid: std::process::id(),
        host: current_hostname(),
        proc_start_time: self_proc_start_time(),
        nonce: generate_nonce(),
        generation,
        acquired_at_ms: ts,
        heartbeat_ms: ts,
        ttl_ms: if ttl_ms > 0 { ttl_ms } else { DEFAULT_TTL_MS },
        operation: operation.to_string(),
    }
}

fn sync_parent_dir(path: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        if let Some(parent) = path.parent() {
            let dir = if parent.as_os_str().is_empty() {
                Path::new(".")
            } else {
                parent
            };
            match File::open(dir) {
                Ok(d) => match d.sync_all() {
                    Ok(()) => {}
                    Err(e) if matches!(e.raw_os_error(), Some(22 | 95 | 13)) => {}
                    Err(e) => return Err(e),
                },
                Err(e) if e.kind() == ErrorKind::NotFound => {}
                Err(e) => return Err(e),
            }
        }
    }
    #[cfg(not(unix))]
    {
        let _ = path;
    }
    Ok(())
}

enum ExpectedLockTarget<'a> {
    Owner {
        owner: &'a LockOwnerRecord,
        ino_dev: Option<(u64, u64)>,
        bail_on_recovery_lock: Option<&'a Path>,
    },
    CorruptMtime {
        mtime_ms: u64,
        bail_on_recovery_lock: Option<&'a Path>,
    },
}

fn unlink_with_win_retry_checked(
    target_path: &Path,
    expected: &ExpectedLockTarget<'_>,
) -> Result<ReleaseOutcome> {
    for i in 0..14u64 {
        let bail_rec = match expected {
            ExpectedLockTarget::Owner {
                bail_on_recovery_lock,
                ..
            }
            | ExpectedLockTarget::CorruptMtime {
                bail_on_recovery_lock,
                ..
            } => *bail_on_recovery_lock,
        };
        if let Some(rec_path) = bail_rec {
            if rec_path.exists() {
                return Ok(ReleaseOutcome::RecoveryContended);
            }
        }

        match read_lock_state(target_path)? {
            ReadLockState::Absent => return Ok(ReleaseOutcome::Absent),
            ReadLockState::TransientContention => {
                if i < 13 {
                    std::thread::sleep(Duration::from_millis(5 + i * 6));
                    continue;
                }
                if bail_rec.is_some() {
                    return Ok(ReleaseOutcome::RecoveryContended);
                }
                bail!(
                    "Transient contention prevented owner verification before unlink at {}",
                    target_path.display()
                );
            }
            ReadLockState::Valid { record, .. } => match expected {
                ExpectedLockTarget::Owner { owner, ino_dev, .. } => {
                    #[cfg(unix)]
                    if let Some((exp_dev, exp_ino)) = ino_dev {
                        use std::os::unix::fs::MetadataExt;
                        match fs::symlink_metadata(target_path) {
                            Ok(m)
                                if !m.file_type().is_symlink()
                                    && m.dev() == *exp_dev
                                    && m.ino() == *exp_ino => {}
                            Ok(_) => return Ok(ReleaseOutcome::OwnerMismatch),
                            Err(e) if e.kind() == ErrorKind::NotFound => {
                                return Ok(ReleaseOutcome::Absent)
                            }
                            Err(e) => return Err(e.into()),
                        }
                    }
                    #[cfg(not(unix))]
                    let _ = ino_dev;
                    if record.nonce != owner.nonce
                        || record.pid != owner.pid
                        || record.generation != owner.generation
                        || (!owner.proc_start_time.is_empty()
                            && !record.proc_start_time.is_empty()
                            && record.proc_start_time != owner.proc_start_time)
                    {
                        return Ok(ReleaseOutcome::OwnerMismatch);
                    }
                }
                ExpectedLockTarget::CorruptMtime { .. } => {
                    return Ok(ReleaseOutcome::OwnerMismatch);
                }
            },
            ReadLockState::EmptyOrCorrupt { mtime_ms } => match expected {
                ExpectedLockTarget::CorruptMtime {
                    mtime_ms: exp_mtime,
                    ..
                } if mtime_ms == *exp_mtime => {}
                _ => return Ok(ReleaseOutcome::NonValidState),
            },
            ReadLockState::Symlink => return Ok(ReleaseOutcome::NonValidState),
        }

        match fs::remove_file(target_path) {
            Ok(()) => return Ok(ReleaseOutcome::Released),
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(ReleaseOutcome::Absent),
            Err(e) if is_transient_win_contention(&e) && i < 13 => {
                std::thread::sleep(Duration::from_millis(5 + i * 6));
            }
            Err(e) => return Err(e.into()),
        }
    }
    Ok(ReleaseOutcome::NonValidState)
}

fn try_create_exclusive_lock(lock_path: &Path, owner: &LockOwnerRecord) -> std::io::Result<()> {
    let payload = serde_json::to_string_pretty(owner)
        .map_err(|e| std::io::Error::new(ErrorKind::InvalidData, e))?;
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(lock_path)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let fmeta = file.metadata()?;
        let lmeta = fs::symlink_metadata(lock_path)?;
        if lmeta.file_type().is_symlink()
            || fmeta.ino() != lmeta.ino()
            || fmeta.dev() != lmeta.dev()
        {
            return Err(std::io::Error::new(
                ErrorKind::PermissionDenied,
                "ERR_SYMLINK_LOCK: Lock path changed during exclusive open",
            ));
        }
    }
    if let Err(err) = file
        .write_all(payload.as_bytes())
        .and_then(|_| file.sync_all())
        .and_then(|_| sync_parent_dir(lock_path))
    {
        drop(file);
        let expected = ExpectedLockTarget::Owner {
            owner,
            ino_dev: None,
            bail_on_recovery_lock: None,
        };
        let _ = unlink_with_win_retry_checked(lock_path, &expected);
        return Err(err);
    }
    Ok(())
}

fn is_transient_win_contention(err: &std::io::Error) -> bool {
    cfg!(windows)
        && (matches!(
            err.kind(),
            ErrorKind::PermissionDenied | ErrorKind::WouldBlock
        ) || matches!(err.raw_os_error(), Some(5 | 32 | 33)))
}

fn release_recovery_lock_only(recovery_lock_path: &Path, owner: &LockOwnerRecord) {
    let expected = ExpectedLockTarget::Owner {
        owner,
        ino_dev: None,
        bail_on_recovery_lock: None,
    };
    let _ = unlink_with_win_retry_checked(recovery_lock_path, &expected);
}

fn unlink_stale_reclaim_safely(reclaim_path: &Path, stale_state: &ReadLockState) -> Result<bool> {
    let guard_path = PathBuf::from(format!("{}.guard", reclaim_path.display()));
    let guard_owner = build_owner_record("reclaim-guard", 5_000, 1);
    let acquired_guard = match try_create_exclusive_lock(&guard_path, &guard_owner) {
        Ok(()) => true,
        Err(ge) if ge.kind() == ErrorKind::AlreadyExists => {
            if let Ok(gstate) = read_lock_state(&guard_path) {
                let gverdict = evaluate_lock_liveness(&gstate, 5_000);
                if matches!(
                    gverdict,
                    LivenessVerdict::StaleDeadPid
                        | LivenessVerdict::StalePidRecycled
                        | LivenessVerdict::StaleCorruptExpired
                ) {
                    match &gstate {
                        ReadLockState::Valid { record, .. } => {
                            let exp = ExpectedLockTarget::Owner {
                                owner: record,
                                ino_dev: None,
                                bail_on_recovery_lock: None,
                            };
                            let _ = unlink_with_win_retry_checked(&guard_path, &exp);
                        }
                        ReadLockState::EmptyOrCorrupt { mtime_ms } => {
                            let exp = ExpectedLockTarget::CorruptMtime {
                                mtime_ms: *mtime_ms,
                                bail_on_recovery_lock: None,
                            };
                            let _ = unlink_with_win_retry_checked(&guard_path, &exp);
                        }
                        _ => {}
                    }
                }
            }
            return Ok(false);
        }
        Err(ge) if is_transient_win_contention(&ge) => return Ok(false),
        Err(ge) => return Err(ge.into()),
    };

    let res = (|| -> Result<bool> {
        let cur = read_lock_state(reclaim_path)?;
        let same_stale = match (stale_state, &cur) {
            (ReadLockState::Valid { record: a, .. }, ReadLockState::Valid { record: b, .. }) => {
                a.nonce == b.nonce && a.generation == b.generation
            }
            (
                ReadLockState::EmptyOrCorrupt { mtime_ms: a },
                ReadLockState::EmptyOrCorrupt { mtime_ms: b },
            ) => a == b,
            _ => false,
        };
        if !same_stale {
            return Ok(false);
        }
        let outcome = match &cur {
            ReadLockState::Valid { record, .. } => {
                let exp = ExpectedLockTarget::Owner {
                    owner: record,
                    ino_dev: None,
                    bail_on_recovery_lock: None,
                };
                unlink_with_win_retry_checked(reclaim_path, &exp)?
            }
            ReadLockState::EmptyOrCorrupt { mtime_ms } => {
                let exp = ExpectedLockTarget::CorruptMtime {
                    mtime_ms: *mtime_ms,
                    bail_on_recovery_lock: None,
                };
                unlink_with_win_retry_checked(reclaim_path, &exp)?
            }
            _ => ReleaseOutcome::Absent,
        };
        Ok(matches!(outcome, ReleaseOutcome::Released))
    })();

    if acquired_guard {
        release_recovery_lock_only(&guard_path, &guard_owner);
    }
    res
}

fn atomic_takeover_recovery_lock(
    recovery_lock_path: &Path,
    next_owner: &LockOwnerRecord,
    expected_state: &ReadLockState,
    reclaim_path: &Path,
    reclaim_owner: &LockOwnerRecord,
) -> Result<bool> {
    let payload = serde_json::to_string_pretty(next_owner)
        .map_err(|e| std::io::Error::new(ErrorKind::InvalidData, e))?;
    let tmp_name = format!(
        "{}.takeover.{}.{}",
        recovery_lock_path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("recovery.lock"),
        std::process::id(),
        generate_nonce()
    );
    let tmp_path = recovery_lock_path
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join(tmp_name);

    {
        let mut f = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp_path)?;
        if let Err(err) = f.write_all(payload.as_bytes()).and_then(|_| f.sync_all()) {
            drop(f);
            let _ = fs::remove_file(&tmp_path);
            return Err(err.into());
        }
    }

    let mut replaced = false;
    let rename_res: Result<bool> = (|| {
        for retry in 0..8u64 {
            match read_lock_state(reclaim_path)? {
                ReadLockState::Valid { record, .. } if record.nonce == reclaim_owner.nonce => {}
                _ => return Ok(false),
            }
            let target_cur = read_lock_state(recovery_lock_path)?;
            if matches!(target_cur, ReadLockState::Symlink) {
                bail!(
                    "Security Violation: Symlink detected at recovery lock {}",
                    recovery_lock_path.display()
                );
            }
            let same_target = match (expected_state, &target_cur) {
                (_, ReadLockState::Absent) => true,
                (
                    ReadLockState::Valid { record: a, .. },
                    ReadLockState::Valid { record: b, .. },
                ) => a.nonce == b.nonce && a.generation == b.generation,
                (
                    ReadLockState::EmptyOrCorrupt { mtime_ms: a },
                    ReadLockState::EmptyOrCorrupt { mtime_ms: b },
                ) => a == b,
                _ => false,
            };
            if !same_target {
                return Ok(false);
            }
            match fs::rename(&tmp_path, recovery_lock_path) {
                Ok(()) => {
                    sync_parent_dir(recovery_lock_path)?;
                    replaced = true;
                    return Ok(true);
                }
                Err(e) if is_transient_win_contention(&e) && retry < 7 => {
                    std::thread::sleep(Duration::from_millis(6 + retry * 5));
                }
                Err(e) => return Err(e.into()),
            }
        }
        Ok(false)
    })();

    if !replaced {
        let _ = fs::remove_file(&tmp_path);
    }
    rename_res
}

fn acquire_recovery_lock_spin(
    recovery_lock_path: &Path,
    max_wait_ms: u64,
) -> Result<Option<LockOwnerRecord>> {
    let deadline = now_ms().saturating_add(max_wait_ms);
    let mut min_gen = 1u64;
    loop {
        if let Ok(ReadLockState::Valid { record, .. }) = read_lock_state(recovery_lock_path) {
            min_gen = min_gen.max(record.generation);
        }
        if let Some(rec) = try_acquire_recovery_lock_with_min_gen(recovery_lock_path, min_gen)? {
            return Ok(Some(rec));
        }
        let cur = now_ms();
        if cur >= deadline {
            return Ok(None);
        }
        std::thread::sleep(Duration::from_millis(8.min(deadline - cur).max(1)));
    }
}

fn try_acquire_recovery_lock_with_min_gen(
    recovery_lock_path: &Path,
    mut min_gen: u64,
) -> Result<Option<LockOwnerRecord>> {
    check_no_symlink_target_and_parent(recovery_lock_path)?;
    if min_gen == 0 {
        min_gen = 1;
    }

    let mut state = read_lock_state(recovery_lock_path)?;
    if matches!(state, ReadLockState::Symlink) {
        bail!(
            "Security Violation: Symlink detected at recovery lock {}",
            recovery_lock_path.display()
        );
    }

    if matches!(state, ReadLockState::Absent) {
        if let (Some(parent), Some(rec_name)) = (
            recovery_lock_path.parent(),
            recovery_lock_path.file_name().and_then(|n| n.to_str()),
        ) {
            let prefix = format!("{rec_name}.reclaim.");
            if let Ok(entries) = fs::read_dir(parent) {
                for ent in entries.flatten() {
                    let fname = ent.file_name();
                    let fname_str = fname.to_string_lossy();
                    if !fname_str.starts_with(&prefix) || fname_str.ends_with(".guard") {
                        continue;
                    }
                    let marker_path = ent.path();
                    let mstate = match read_lock_state(&marker_path) {
                        Ok(s) => s,
                        Err(_) => return Ok(None),
                    };
                    if matches!(mstate, ReadLockState::Absent) {
                        continue;
                    }
                    let mverdict = evaluate_lock_liveness(&mstate, 5_000);
                    if matches!(
                        mverdict,
                        LivenessVerdict::StaleDeadPid
                            | LivenessVerdict::StalePidRecycled
                            | LivenessVerdict::StaleCorruptExpired
                    ) {
                        if let ReadLockState::Valid { record, .. } = &mstate {
                            min_gen = min_gen.max(record.generation);
                        }
                        let _ = unlink_stale_reclaim_safely(&marker_path, &mstate);
                    } else {
                        return Ok(None);
                    }
                }
            }
        }

        let owner = build_owner_record("stale-lock-recovery", 5_000, min_gen);
        match try_create_exclusive_lock(recovery_lock_path, &owner) {
            Ok(()) => return Ok(Some(owner)),
            Err(e) if e.kind() == ErrorKind::AlreadyExists => {
                state = read_lock_state(recovery_lock_path)?;
                if matches!(state, ReadLockState::Symlink) {
                    bail!(
                        "Security Violation: Symlink detected at recovery lock {}",
                        recovery_lock_path.display()
                    );
                }
            }
            Err(e) if is_transient_win_contention(&e) => return Ok(None),
            Err(e) => return Err(e.into()),
        }
    }

    let verdict = evaluate_lock_liveness(&state, 5_000);
    if matches!(
        verdict,
        LivenessVerdict::StaleDeadPid
            | LivenessVerdict::StalePidRecycled
            | LivenessVerdict::StaleCorruptExpired
    ) {
        let claim_tag = match &state {
            ReadLockState::Valid { record, .. } => record
                .nonce
                .chars()
                .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
                .take(32)
                .collect::<String>(),
            ReadLockState::EmptyOrCorrupt { mtime_ms } => format!("corrupt_{mtime_ms}"),
            _ => return Ok(None),
        };
        let state_gen = match &state {
            ReadLockState::Valid { record, .. } => record.generation,
            _ => 1,
        };
        let target_next_gen = (state_gen + 1).max(min_gen);
        let reclaim_path = PathBuf::from(format!(
            "{}.reclaim.{}",
            recovery_lock_path.display(),
            claim_tag
        ));
        let reclaim_owner = build_owner_record("recovery-reclaim", 5_000, target_next_gen);
        match try_create_exclusive_lock(&reclaim_path, &reclaim_owner) {
            Ok(()) => {}
            Err(ce) if ce.kind() == ErrorKind::AlreadyExists => {
                let cstate = read_lock_state(&reclaim_path)?;
                let cverdict = evaluate_lock_liveness(&cstate, 5_000);
                if matches!(
                    cverdict,
                    LivenessVerdict::StaleDeadPid
                        | LivenessVerdict::StalePidRecycled
                        | LivenessVerdict::StaleCorruptExpired
                ) {
                    let _ = unlink_stale_reclaim_safely(&reclaim_path, &cstate);
                }
                return Ok(None);
            }
            Err(ce) if is_transient_win_contention(&ce) => return Ok(None),
            Err(ce) => return Err(ce.into()),
        }

        let res = (|| -> Result<Option<LockOwnerRecord>> {
            let recheck = read_lock_state(recovery_lock_path)?;
            let same_target = match (&state, &recheck) {
                (
                    ReadLockState::Valid { record: a, .. },
                    ReadLockState::Valid { record: b, .. },
                ) => a.nonce == b.nonce && a.generation == b.generation,
                (
                    ReadLockState::EmptyOrCorrupt { mtime_ms: a },
                    ReadLockState::EmptyOrCorrupt { mtime_ms: b },
                ) => a == b,
                _ => false,
            };
            if !same_target {
                return Ok(None);
            }
            let prev_gen = match &recheck {
                ReadLockState::Valid { record, .. } => record.generation,
                _ => 1,
            };
            let next_gen = (prev_gen + 1).max(min_gen);
            let next_owner = build_owner_record("stale-lock-recovery", 5_000, next_gen);
            match atomic_takeover_recovery_lock(
                recovery_lock_path,
                &next_owner,
                &recheck,
                &reclaim_path,
                &reclaim_owner,
            ) {
                Ok(true) => Ok(Some(next_owner)),
                Ok(false) => Ok(None),
                Err(re) => {
                    if let Some(io_err) = re.downcast_ref::<std::io::Error>() {
                        if io_err.kind() == ErrorKind::AlreadyExists
                            || is_transient_win_contention(io_err)
                        {
                            return Ok(None);
                        }
                    }
                    Err(re)
                }
            }
        })();
        release_recovery_lock_only(&reclaim_path, &reclaim_owner);
        return res;
    }
    Ok(None)
}

pub fn assert_lock_held(lock_path: &Path, expected: &LockOwnerRecord) -> Result<()> {
    let mut state = read_lock_state(lock_path)?;
    for retry in 0..4u64 {
        if !matches!(state, ReadLockState::TransientContention) {
            break;
        }
        std::thread::sleep(Duration::from_millis(5 + retry * 5));
        state = read_lock_state(lock_path)?;
    }
    match state {
        ReadLockState::Valid { record, .. } => {
            if record.nonce != expected.nonce
                || record.pid != expected.pid
                || record.generation != expected.generation
            {
                bail!(
                    "Ownership lock lost/stolen at {} (expected nonce={}, actual={})",
                    lock_path.display(),
                    expected.nonce,
                    record.nonce
                );
            }
            Ok(())
        }
        other => bail!(
            "Ownership lock no longer held at {} ({:?})",
            lock_path.display(),
            other
        ),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ReleaseOutcome {
    Released,
    Absent,
    OwnerMismatch,
    NonValidState,
    RecoveryContended,
}

fn verify_and_unlink_held_lock(
    lock_path: &Path,
    expected: &LockOwnerRecord,
    expected_ino_dev: Option<(u64, u64)>,
    bail_on_recovery_lock: Option<&Path>,
) -> Result<ReleaseOutcome> {
    if let Some(rec_path) = bail_on_recovery_lock {
        if rec_path.exists() {
            return Ok(ReleaseOutcome::RecoveryContended);
        }
    }
    let expected_target = ExpectedLockTarget::Owner {
        owner: expected,
        ino_dev: expected_ino_dev,
        bail_on_recovery_lock,
    };
    unlink_with_win_retry_checked(lock_path, &expected_target)
}

fn release_if_owner(
    lock_path: &Path,
    recovery_lock_path: &Path,
    expected: &LockOwnerRecord,
    mono_elapsed: Duration,
    expected_ino_dev: Option<(u64, u64)>,
) -> Result<ReleaseOutcome> {
    let eff_ttl = if expected.ttl_ms > 0 {
        expected.ttl_ms
    } else {
        DEFAULT_TTL_MS
    };
    let last_beat = if expected.heartbeat_ms > 0 {
        expected.heartbeat_ms
    } else {
        expected.acquired_at_ms
    };
    let age_ms = now_ms().saturating_sub(last_beat);
    let max_fast_ms = 500u64.min(eff_ttl / 10);
    if eff_ttl >= 10_000
        && age_ms < max_fast_ms
        && mono_elapsed.as_millis() < max_fast_ms as u128
        && !recovery_lock_path.exists()
    {
        let fast_outcome = verify_and_unlink_held_lock(
            lock_path,
            expected,
            expected_ino_dev,
            Some(recovery_lock_path),
        )?;
        if fast_outcome != ReleaseOutcome::RecoveryContended {
            return Ok(fast_outcome);
        }
    }

    let rec_owner = acquire_recovery_lock_spin(recovery_lock_path, 2_000)?;
    if rec_owner.is_none() {
        let mut fallback = read_lock_state(lock_path)?;
        for retry in 0..3u64 {
            if !matches!(fallback, ReadLockState::TransientContention) {
                break;
            }
            std::thread::sleep(Duration::from_millis(5 + retry * 5));
            fallback = read_lock_state(lock_path)?;
        }
        return match fallback {
            ReadLockState::Absent => Ok(ReleaseOutcome::Absent),
            ReadLockState::Valid { record, .. }
                if record.nonce != expected.nonce
                    || record.pid != expected.pid
                    || record.generation != expected.generation =>
            {
                Ok(ReleaseOutcome::OwnerMismatch)
            }
            _ => bail!(
                "Failed to serialize release under contended recovery lock {}",
                recovery_lock_path.display()
            ),
        };
    }
    let rec_guard = rec_owner.unwrap();
    let res = verify_and_unlink_held_lock(lock_path, expected, expected_ino_dev, None);
    release_recovery_lock_only(recovery_lock_path, &rec_guard);
    res
}

pub fn acquire_ownership_lock(
    lock_path: &Path,
    ttl_ms: u64,
    wait_timeout_ms: u64,
    operation: &str,
) -> Result<OwnershipLockGuard> {
    if let Some(parent) = lock_path.parent() {
        fs::create_dir_all(parent)?;
    }
    check_no_symlink_target_and_parent(lock_path)?;

    let recovery_lock_path = PathBuf::from(format!("{}.recovery.lock", lock_path.display()));
    let eff_ttl = if ttl_ms > 0 { ttl_ms } else { DEFAULT_TTL_MS };
    let deadline_ms = now_ms().saturating_add(wait_timeout_ms);
    let mut attempt: u64 = 0;
    let mut max_observed_gen: u64 = 0;
    let mut min_recovery_gen: u64 = 1;

    loop {
        attempt += 1;
        check_no_symlink_target_and_parent(lock_path)?;
        let candidate = build_owner_record(operation, eff_ttl, max_observed_gen + 1);

        let mut transient_perm_err: Option<std::io::Error> = None;
        match try_create_exclusive_lock(lock_path, &candidate) {
            Ok(()) => {
                let now_mono = Instant::now();
                #[cfg(unix)]
                let ino_dev = fs::symlink_metadata(lock_path).ok().map(|m| {
                    use std::os::unix::fs::MetadataExt;
                    (m.dev(), m.ino())
                });
                return Ok(OwnershipLockGuard {
                    lock_path: lock_path.to_path_buf(),
                    recovery_lock_path,
                    owner: candidate,
                    #[cfg(unix)]
                    ino_dev,
                    heartbeat_mono: now_mono,
                    released: false,
                });
            }
            Err(e) if e.kind() == ErrorKind::AlreadyExists => {}
            Err(e) if is_transient_win_contention(&e) => {
                transient_perm_err = Some(e);
            }
            Err(e) => return Err(e.into()),
        }

        if let Some(perm_err) = transient_perm_err {
            let current_now = now_ms();
            if current_now >= deadline_ms {
                return Err(perm_err.into());
            }
            let jitter = ((current_now ^ (std::process::id() as u64) ^ attempt) % 10) + 5;
            std::thread::sleep(Duration::from_millis(jitter));
            continue;
        }

        let current_state = read_lock_state(lock_path)?;
        if matches!(current_state, ReadLockState::Symlink) {
            bail!(
                "Security Violation: Symlink detected at lock path {}",
                lock_path.display()
            );
        }
        if matches!(current_state, ReadLockState::Absent) {
            continue;
        }
        if let ReadLockState::Valid { record, .. } = &current_state {
            max_observed_gen = max_observed_gen.max(record.generation);
        }

        let verdict = evaluate_lock_liveness(&current_state, eff_ttl);
        if matches!(
            verdict,
            LivenessVerdict::StaleDeadPid
                | LivenessVerdict::StalePidRecycled
                | LivenessVerdict::StaleCorruptExpired
        ) {
            if let Ok(ReadLockState::Valid { record, .. }) = read_lock_state(&recovery_lock_path) {
                min_recovery_gen = min_recovery_gen.max(record.generation);
            }
            if let Some(rec_owner) =
                try_acquire_recovery_lock_with_min_gen(&recovery_lock_path, min_recovery_gen)?
            {
                min_recovery_gen = min_recovery_gen.max(rec_owner.generation);
                let recheck = read_lock_state(lock_path)?;
                if let ReadLockState::Valid { record, .. } = &recheck {
                    max_observed_gen = max_observed_gen.max(record.generation);
                }
                let recheck_verdict = evaluate_lock_liveness(&recheck, eff_ttl);
                let same_candidate = match (&current_state, &recheck) {
                    (
                        ReadLockState::Valid { record: a, .. },
                        ReadLockState::Valid { record: b, .. },
                    ) => a.nonce == b.nonce && a.generation == b.generation,
                    (
                        ReadLockState::EmptyOrCorrupt { .. },
                        ReadLockState::EmptyOrCorrupt { .. },
                    ) => true,
                    _ => false,
                };
                if same_candidate
                    && matches!(
                        recheck_verdict,
                        LivenessVerdict::StaleDeadPid
                            | LivenessVerdict::StalePidRecycled
                            | LivenessVerdict::StaleCorruptExpired
                    )
                {
                    let prev_gen = match &recheck {
                        ReadLockState::Valid { record, .. } => {
                            record.generation.max(max_observed_gen)
                        }
                        _ => max_observed_gen.max(1),
                    };
                    max_observed_gen = prev_gen;
                    let recovered = build_owner_record(operation, eff_ttl, prev_gen + 1);
                    let unlink_outcome = match &recheck {
                        ReadLockState::Valid { record, .. } => {
                            let exp = ExpectedLockTarget::Owner {
                                owner: record,
                                ino_dev: None,
                                bail_on_recovery_lock: None,
                            };
                            unlink_with_win_retry_checked(lock_path, &exp)?
                        }
                        ReadLockState::EmptyOrCorrupt { mtime_ms } => {
                            let exp = ExpectedLockTarget::CorruptMtime {
                                mtime_ms: *mtime_ms,
                                bail_on_recovery_lock: None,
                            };
                            unlink_with_win_retry_checked(lock_path, &exp)?
                        }
                        _ => ReleaseOutcome::NonValidState,
                    };
                    let can_create = matches!(
                        unlink_outcome,
                        ReleaseOutcome::Released | ReleaseOutcome::Absent
                    );
                    let create_res = if can_create {
                        Some(try_create_exclusive_lock(lock_path, &recovered))
                    } else {
                        None
                    };
                    release_recovery_lock_only(&recovery_lock_path, &rec_owner);
                    if matches!(create_res, Some(Ok(()))) {
                        let now_mono = Instant::now();
                        #[cfg(unix)]
                        let ino_dev = fs::symlink_metadata(lock_path).ok().map(|m| {
                            use std::os::unix::fs::MetadataExt;
                            (m.dev(), m.ino())
                        });
                        return Ok(OwnershipLockGuard {
                            lock_path: lock_path.to_path_buf(),
                            recovery_lock_path,
                            owner: recovered,
                            #[cfg(unix)]
                            ino_dev,
                            heartbeat_mono: now_mono,
                            released: false,
                        });
                    }
                } else {
                    release_recovery_lock_only(&recovery_lock_path, &rec_owner);
                }
            }
        }

        let current_now = now_ms();
        if current_now >= deadline_ms {
            match verdict {
                LivenessVerdict::AliveSameProcess => {
                    bail!(
                        "Could not acquire concurrency lock at {}: live holder process still owns lock",
                        lock_path.display()
                    );
                }
                LivenessVerdict::RemoteHost => {
                    bail!(
                        "Could not acquire concurrency lock at {}: held by remote host",
                        lock_path.display()
                    );
                }
                _ => {
                    bail!(
                        "Could not acquire concurrency lock at {} (timeout after {}ms, state={:?})",
                        lock_path.display(),
                        wait_timeout_ms,
                        verdict
                    );
                }
            }
        }

        // Backoff with pseudo-random jitter from PID + attempt
        let base_sleep = (5 + attempt * 2).min(35);
        let jitter = ((now_ms() ^ (std::process::id() as u64) ^ attempt) % 10) + 1;
        let sleep_ms = (base_sleep + jitter).min(deadline_ms.saturating_sub(current_now).max(1));
        std::thread::sleep(Duration::from_millis(sleep_ms));
    }
}

pub fn write_file_atomic(
    target_path: &Path,
    content: &[u8],
    lock_guard: Option<&OwnershipLockGuard>,
) -> Result<()> {
    if let Some(parent) = target_path.parent() {
        fs::create_dir_all(parent)?;
    }
    check_no_symlink_target_and_parent(target_path)?;

    if let Some(guard) = lock_guard {
        guard.assert_held()?;
    }

    let tmp_nonce = generate_nonce();
    let tmp_name = format!(
        "{}.tmp.{}.{}",
        target_path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("file"),
        std::process::id(),
        tmp_nonce
    );
    let tmp_path = target_path
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join(tmp_name);

    let write_res: Result<()> = (|| {
        let mut f: File = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp_path)
            .with_context(|| format!("Failed to create unique temp file {}", tmp_path.display()))?;
        f.write_all(content)?;
        f.sync_all()?;
        drop(f);

        for retry in 0..12u64 {
            if let Some(guard) = lock_guard {
                guard.assert_held()?;
            }
            check_no_symlink_target_and_parent(target_path)?;
            match fs::rename(&tmp_path, target_path) {
                Ok(()) => {
                    sync_parent_dir(target_path)?;
                    break;
                }
                Err(e) if is_transient_win_contention(&e) && retry < 11 => {
                    std::thread::sleep(Duration::from_millis(8 + retry * 5));
                }
                Err(e) => return Err(e.into()),
            }
        }
        Ok(())
    })();

    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "tk_lock_test_{}_{}_{}",
            label,
            std::process::id(),
            generate_nonce()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn acquires_and_releases_lock_with_nonce_check() {
        let dir = temp_dir("acquire_release");
        let lock_path = dir.join("test.lock");
        let mut guard = acquire_ownership_lock(&lock_path, 10_000, 1_000, "test").unwrap();
        assert!(lock_path.exists());
        assert!(guard.assert_held().is_ok());

        // Overwrite lock with another nonce: release must NOT delete someone else's lock
        let other = build_owner_record("other", 10_000, 1);
        fs::write(&lock_path, serde_json::to_string(&other).unwrap()).unwrap();
        let released = guard.release().unwrap();
        assert!(!released);
        assert!(lock_path.exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn refuses_break_when_ttl_expired_but_live_holder_present() {
        let dir = temp_dir("live_refuse");
        let lock_path = dir.join("live.lock");
        let mut holder = build_owner_record("holder", 50, 1);
        holder.acquired_at_ms = now_ms().saturating_sub(10_000);
        holder.heartbeat_ms = now_ms().saturating_sub(10_000);
        fs::write(&lock_path, serde_json::to_string_pretty(&holder).unwrap()).unwrap();

        let err = acquire_ownership_lock(&lock_path, 50, 100, "contender").unwrap_err();
        assert!(err
            .to_string()
            .contains("live holder process still owns lock"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn recovers_dead_pid_lock_with_incremented_generation() {
        let dir = temp_dir("dead_recover");
        let lock_path = dir.join("dead.lock");
        let mut dead = build_owner_record("crashed", 50, 4);
        dead.pid = 999_999_999;
        dead.acquired_at_ms = now_ms().saturating_sub(5_000);
        dead.heartbeat_ms = now_ms().saturating_sub(5_000);
        fs::write(&lock_path, serde_json::to_string_pretty(&dead).unwrap()).unwrap();

        let mut recovered = acquire_ownership_lock(&lock_path, 50, 500, "recover").unwrap();
        assert_eq!(recovered.owner.generation, 5);
        assert_eq!(recovered.owner.pid, std::process::id());
        assert!(recovered.release().unwrap());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn atomic_write_rechecks_lock_and_writes_cleanly() {
        let dir = temp_dir("atomic");
        let lock_path = dir.join("data.lock");
        let target_path = dir.join("data.json");
        let mut guard = acquire_ownership_lock(&lock_path, 10_000, 1_000, "write").unwrap();
        let refreshed = guard.refresh().unwrap();
        assert!(refreshed.heartbeat_ms >= guard.owner.acquired_at_ms);
        write_file_atomic(&target_path, br#"{"ok":true}"#, Some(&guard)).unwrap();
        assert_eq!(fs::read_to_string(&target_path).unwrap(), r#"{"ok":true}"#);
        guard.release().unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn recovery_lock_race_keeps_generation_monotonic() {
        let dir = temp_dir("rec_mono");
        let lock_path = dir.join("mono.lock");
        let rec_path = PathBuf::from(format!("{}.recovery.lock", lock_path.display()));
        let mut dead_main = build_owner_record("dead-main", 50, 3);
        dead_main.pid = 999_999_998;
        dead_main.heartbeat_ms = now_ms().saturating_sub(10_000);
        fs::write(
            &lock_path,
            serde_json::to_string_pretty(&dead_main).unwrap(),
        )
        .unwrap();

        let mut dead_rec = build_owner_record("dead-rec", 50, 2);
        dead_rec.pid = 999_999_997;
        dead_rec.heartbeat_ms = now_ms().saturating_sub(10_000);
        fs::write(&rec_path, serde_json::to_string_pretty(&dead_rec).unwrap()).unwrap();

        let mut recovered = acquire_ownership_lock(&lock_path, 50, 1_000, "mono-recover").unwrap();
        assert!(recovered.owner.generation >= 4);
        assert!(recovered.release().unwrap());
        assert!(!rec_path.exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn fast_path_release_escalates_when_recovery_lock_appears() {
        let dir = temp_dir("fast_escalate");
        let lock_path = dir.join("fast.lock");
        let mut guard = acquire_ownership_lock(&lock_path, 12_000, 1_000, "fast").unwrap();

        // Simulate a dead .recovery.lock appearing right before fast-path release
        let mut dead_rec = build_owner_record("stale-lock-recovery", 50, 2);
        dead_rec.pid = 999_999_996;
        dead_rec.heartbeat_ms = now_ms().saturating_sub(10_000);
        fs::write(
            &guard.recovery_lock_path,
            serde_json::to_string_pretty(&dead_rec).unwrap(),
        )
        .unwrap();

        let outcome = release_if_owner(
            &guard.lock_path,
            &guard.recovery_lock_path,
            &guard.owner,
            guard.heartbeat_mono.elapsed(),
            None,
        )
        .unwrap();
        assert_eq!(outcome, ReleaseOutcome::Released);
        guard.released = true;
        assert!(!lock_path.exists());
        assert!(!guard.recovery_lock_path.exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn checked_unlink_refuses_to_delete_successor_lock() {
        let dir = temp_dir("checked_unlink");
        let lock_path = dir.join("race.lock");
        let old_owner = build_owner_record("old", 10_000, 1);
        let new_owner = build_owner_record("new", 10_000, 2);
        fs::write(
            &lock_path,
            serde_json::to_string_pretty(&new_owner).unwrap(),
        )
        .unwrap();

        let expected = ExpectedLockTarget::Owner {
            owner: &old_owner,
            ino_dev: None,
            bail_on_recovery_lock: None,
        };
        let outcome = unlink_with_win_retry_checked(&lock_path, &expected).unwrap();
        assert_eq!(outcome, ReleaseOutcome::OwnerMismatch);
        assert!(lock_path.exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn stale_reclaim_unlink_verifies_nonce_and_takeover_preserves_monotonic_gen() {
        let dir = temp_dir("reclaim_nonce");
        let rec_path = dir.join("target.lock.recovery.lock");
        let mut dead_rec = build_owner_record("stale-lock-recovery", 50, 5);
        dead_rec.pid = 999_999_995;
        dead_rec.heartbeat_ms = now_ms().saturating_sub(10_000);
        fs::write(&rec_path, serde_json::to_string_pretty(&dead_rec).unwrap()).unwrap();

        let reclaim_path =
            PathBuf::from(format!("{}.reclaim.{}", rec_path.display(), dead_rec.nonce));
        let fresh_reclaim = build_owner_record("recovery-reclaim", 10_000, 6);
        fs::write(
            &reclaim_path,
            serde_json::to_string_pretty(&fresh_reclaim).unwrap(),
        )
        .unwrap();

        let stale_expected = ReadLockState::Valid {
            record: build_owner_record("stale-other", 50, 1),
            mtime_ms: 0,
        };
        assert!(!unlink_stale_reclaim_safely(&reclaim_path, &stale_expected).unwrap());
        assert!(reclaim_path.exists());
        let _ = fs::remove_file(&reclaim_path);

        let acquired = try_acquire_recovery_lock_with_min_gen(&rec_path, 1)
            .unwrap()
            .expect("should atomically take over dead recovery lock");
        assert!(acquired.generation >= 6);
        release_recovery_lock_only(&rec_path, &acquired);
        assert!(!rec_path.exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn windows_ms_and_iso8601_process_start_normalization() {
        let base_ms: i64 = 1_765_175_400_500;
        let iso = "2025-12-08T06:30:00.5001234Z";
        assert_eq!(normalize_windows_start_ms(iso), Some(base_ms));
        assert_eq!(normalize_windows_start_ms("1765175400500"), Some(base_ms));
        assert_eq!(normalize_windows_start_ms("not-a-timestamp"), None);
        if cfg!(windows) {
            assert!(is_same_process_identity(iso, "1765175401200"));
            assert!(!is_same_process_identity(iso, "1765175409000"));
        }
    }

    #[test]
    fn stale_pid_recycled_and_missing_start_identity_liveness_verdicts() {
        let mut owner = build_owner_record("recycle-check", 50, 1);
        owner.pid = std::process::id();
        owner.acquired_at_ms = now_ms().saturating_sub(10_000);
        owner.heartbeat_ms = now_ms().saturating_sub(10_000);
        // Distinct start time from this live process => PID recycled
        owner.proc_start_time = "1000000000000".to_string();

        let recycled_verdict = evaluate_lock_liveness(
            &ReadLockState::Valid {
                record: owner.clone(),
                mtime_ms: owner.heartbeat_ms,
            },
            50,
        );
        assert_eq!(recycled_verdict, LivenessVerdict::StalePidRecycled);

        // Missing proc_start_time on live PID must fail closed as AliveUnverified
        owner.proc_start_time = String::new();
        let unverified_verdict = evaluate_lock_liveness(
            &ReadLockState::Valid {
                record: owner.clone(),
                mtime_ms: owner.heartbeat_ms,
            },
            50,
        );
        assert_eq!(unverified_verdict, LivenessVerdict::AliveUnverified);

        // Remote host expired lock must fail closed as RemoteHost
        owner.proc_start_time = self_proc_start_time();
        owner.host = "remote-other-host-xyz".to_string();
        let remote_verdict = evaluate_lock_liveness(
            &ReadLockState::Valid {
                record: owner,
                mtime_ms: now_ms().saturating_sub(10_000),
            },
            50,
        );
        assert_eq!(remote_verdict, LivenessVerdict::RemoteHost);
    }
}
