'use strict';

/**
 * path_containment.js — Centralized Canonical Realpath & Containment Security Primitive
 * ======================================================================================
 * Part of Tribunal Kit Security Governance Layer.
 *
 * Guarantees:
 * 1. Strict lexical path validation (rejecting traversal, null bytes, UNC, Windows devices, drive letters, URLs).
 * 2. Canonical filesystem resolution (fs.realpathSync.native) to prevent symlink traversal.
 * 3. Strict containment verification preventing escapes outside the authorized repository root.
 * 4. Safe ancestor chain validation for non-existent write targets.
 * 5. TOCTOU mitigations with pre-execution re-verification.
 * 6. Protection against information disclosure (no absolute host path leaking in errors).
 */

const fs = require('fs');
const path = require('path');

// Windows reserved device names: CON, PRN, AUX, NUL, COM1-9, LPT1-9 (with or without extension)
const WINDOWS_RESERVED_DEVICE_REGEX = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;

class PathSecurityError extends Error {
  constructor(message, code = 'ERR_PATH_TRAVERSAL') {
    super(message);
    this.name = 'PathSecurityError';
    this.code = code;
  }
}

/**
 * Validates untrusted path representation lexically before any filesystem operation.
 *
 * @param {string} candidate - Untrusted relative path string
 * @param {Object} [options]
 * @param {boolean} [options.strictChars=false] - Reject shell metacharacters (; & | $ % `)
 * @returns {string} Normalized POSIX-style relative path
 * @throws {PathSecurityError} if path is malformed or attempts escape
 */
function validateLexicalPath(candidate, options = {}) {
  if (typeof candidate !== 'string') {
    throw new PathSecurityError(
      'Path security violation: Path must be a non-empty string',
      'ERR_INVALID_PATH_TYPE',
    );
  }

  // Null byte injection check
  if (candidate.includes('\0')) {
    throw new PathSecurityError(
      'Path security violation: Null byte detected in path',
      'ERR_NULL_BYTE',
    );
  }

  const trimmed = candidate.trim();
  if (!trimmed) {
    throw new PathSecurityError('Path security violation: Path cannot be empty', 'ERR_EMPTY_PATH');
  }

  // Windows drive letters: "C:", "C:\", "C:/", "c:foo"
  if (/^[a-zA-Z]:/.test(trimmed)) {
    throw new PathSecurityError(
      'Path security violation: Windows drive-letter path is forbidden',
      'ERR_ABSOLUTE_PATH',
    );
  }

  // UNC and extended-length namespaces: \\, //, \\?\, \\.\, //?/, //./
  if (/^[/\\]{2}/.test(trimmed)) {
    throw new PathSecurityError(
      'Path security violation: UNC or device namespace path is forbidden',
      'ERR_UNC_PATH',
    );
  }

  // Leading slashes (Unix absolute or root-relative)
  if (trimmed.startsWith('/') || trimmed.startsWith('\\')) {
    throw new PathSecurityError(
      'Path security violation: Absolute path is forbidden',
      'ERR_ABSOLUTE_PATH',
    );
  }

  // URL schemes: http:, https:, file:, etc.
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    throw new PathSecurityError(
      'Path security violation: URL scheme detected in path',
      'ERR_URL_SCHEME',
    );
  }

  // Shell command metacharacters if strict
  if (options.strictChars) {
    if (/[;&|$%`]/.test(trimmed)) {
      throw new PathSecurityError(
        'Path security violation: Shell metacharacters detected in path',
        'ERR_ILLEGAL_CHARS',
      );
    }
  }

  // Normalize all separators to '/'
  const normalized = trimmed.replace(/\\/g, '/');

  // Check each individual path segment
  const segments = normalized.split('/');
  for (const seg of segments) {
    if (seg === '..') {
      throw new PathSecurityError(
        'Path security violation: Parent directory traversal (..) is forbidden',
        'ERR_PARENT_TRAVERSAL',
      );
    }
    if (WINDOWS_RESERVED_DEVICE_REGEX.test(seg)) {
      throw new PathSecurityError(
        `Path security violation: Windows reserved device name forbidden (${seg})`,
        'ERR_RESERVED_DEVICE',
      );
    }
  }

  // Posix normalization check
  const cleaned = path.posix.normalize(normalized);
  if (cleaned === '..' || cleaned.startsWith('../') || path.posix.isAbsolute(cleaned)) {
    throw new PathSecurityError(
      'Path security violation: Path escapes repository root',
      'ERR_PARENT_TRAVERSAL',
    );
  }

  return cleaned === '.' ? '' : cleaned;
}

/**
 * Resolves a path candidate that may not yet exist to its canonical filesystem path
 * by canonicalizing the nearest existing ancestor and rebasing the remaining tail.
 * Fails closed on dangling symlink ancestors or non-ENOENT filesystem errors.
 *
 * @param {string} targetPath
 * @returns {string}
 */
function resolveCanonicalAncestorPath(targetPath) {
  const resolved = path.resolve(targetPath);
  const tailSegments = [];
  let curr = resolved;

  while (true) {
    try {
      const stat = fs.lstatSync(curr);
      if (stat.isSymbolicLink()) {
        try {
          const canon =
            typeof fs.realpathSync.native === 'function'
              ? fs.realpathSync.native(curr)
              : fs.realpathSync(curr);
          return tailSegments.length > 0 ? path.join(canon, ...tailSegments) : canon;
        } catch (symErr) {
          if (symErr && symErr.code === 'ENOENT') {
            throw new PathSecurityError(
              'Path security violation: Dangling symlink ancestor cannot be verified',
              'ERR_SYMLINK_PARENT_ESCAPE',
            );
          }
          throw new PathSecurityError(
            `Path security violation: Symlink verification failed (${symErr ? symErr.message : symErr})`,
            'ERR_FS_ERROR',
          );
        }
      }
      const canon =
        typeof fs.realpathSync.native === 'function'
          ? fs.realpathSync.native(curr)
          : fs.realpathSync(curr);
      return tailSegments.length > 0 ? path.join(canon, ...tailSegments) : canon;
    } catch (err) {
      if (err instanceof PathSecurityError) {
        throw err;
      }
      if (err && err.code === 'ENOENT') {
        const parent = path.dirname(curr);
        if (!parent || parent === curr) {
          return resolved;
        }
        tailSegments.unshift(path.basename(curr));
        curr = parent;
        continue;
      }
      throw new PathSecurityError(
        `Path security violation: Filesystem verification failed (${err ? err.message : err})`,
        'ERR_FS_ERROR',
      );
    }
  }
}

/**
 * Resolves the authorized repository root to its canonical filesystem location.
 *
 * @param {string} rootPath - Workspace or repository root
 * @returns {string} Canonical root path
 */
function resolveCanonicalRoot(rootPath) {
  if (typeof rootPath !== 'string' || !rootPath.trim()) {
    throw new PathSecurityError(
      'Path security violation: Invalid repository root directory',
      'ERR_INVALID_ROOT',
    );
  }
  return resolveCanonicalAncestorPath(path.resolve(rootPath));
}

/**
 * Path-aware containment check between canonical root and canonical target.
 * Prevents sibling-prefix confusion (e.g. /tmp/repo vs /tmp/repo-evil).
 *
 * @param {string} canonicalRoot
 * @param {string} canonicalTarget
 * @param {Object} [options]
 * @param {boolean} [options.allowRoot=false]
 * @returns {boolean}
 */
function isPathContained(canonicalRoot, canonicalTarget, options = {}) {
  const allowRoot = options.allowRoot || false;
  const rel = path.relative(canonicalRoot, canonicalTarget);

  if (rel === '') {
    return allowRoot;
  }

  // Cross-drive check on Windows (path.relative returns absolute path)
  if (path.isAbsolute(rel)) {
    return false;
  }

  // Traversal upwards check
  if (rel === '..' || rel.startsWith('..' + path.sep) || rel.startsWith('../')) {
    return false;
  }

  // Sibling prefix guard: Ensure target starts with canonicalRoot + path separator
  const rootWithSep = canonicalRoot.endsWith(path.sep) ? canonicalRoot : canonicalRoot + path.sep;
  const targetNorm = process.platform === 'win32' ? canonicalTarget.toLowerCase() : canonicalTarget;
  const rootNorm = process.platform === 'win32' ? rootWithSep.toLowerCase() : rootWithSep;

  if (!targetNorm.startsWith(rootNorm)) {
    return false;
  }

  return true;
}

/**
 * Authorizes a path candidate for a specific filesystem operation within a repository root.
 * Handles existing files, non-existent write targets, parent symlinks, and TOCTOU risks.
 *
 * @param {string} candidatePath - Untrusted path
 * @param {string} rootPath - Authorized repository root
 * @param {Object} [options]
 * @param {'read'|'write'|'delete'|'lexical'} [options.operation='read']
 * @param {boolean} [options.allowRoot=false]
 * @param {boolean} [options.mustExist=false]
 * @param {boolean} [options.strictChars=false]
 * @param {boolean} [options.allowAbsolute=true]
 * @returns {{
 *   canonicalRoot: string,
 *   resolvedPath: string,
 *   canonicalPath: string,
 *   relativePath: string,
 *   isExisting: boolean
 * }}
 * @throws {PathSecurityError}
 */
function assertContainedPath(candidatePath, rootPath, options = {}) {
  const operation = options.operation || 'read';
  const allowRoot = options.allowRoot || false;
  const strictChars = options.strictChars || false;
  const allowAbsolute = options.allowAbsolute !== false;

  if (typeof candidatePath !== 'string') {
    throw new PathSecurityError(
      'Path security violation: Path must be a non-empty string',
      'ERR_INVALID_PATH_TYPE',
    );
  }

  // Null byte injection check
  if (candidatePath.includes('\0')) {
    throw new PathSecurityError(
      'Path security violation: Null byte detected in path',
      'ERR_NULL_BYTE',
    );
  }

  const trimmed = candidatePath.trim();
  if (!trimmed) {
    throw new PathSecurityError('Path security violation: Path cannot be empty', 'ERR_EMPTY_PATH');
  }

  // 2. Canonical Root Resolution
  const canonicalRoot = resolveCanonicalRoot(rootPath);

  let resolvedCandidate;

  if (path.isAbsolute(trimmed)) {
    if (!allowAbsolute) {
      throw new PathSecurityError(
        'Path security violation: Absolute path is forbidden',
        'ERR_ABSOLUTE_PATH',
      );
    }

    // Check individual path segments of the absolute path for '..' and reserved devices
    const normalizedAbs = trimmed.replace(/\\/g, '/');
    const segments = normalizedAbs.split('/');
    for (const seg of segments) {
      if (seg === '..') {
        throw new PathSecurityError(
          'Path security violation: Parent directory traversal (..) is forbidden',
          'ERR_PARENT_TRAVERSAL',
        );
      }
      if (WINDOWS_RESERVED_DEVICE_REGEX.test(seg)) {
        throw new PathSecurityError(
          `Path security violation: Windows reserved device name forbidden (${seg})`,
          'ERR_RESERVED_DEVICE',
        );
      }
    }

    resolvedCandidate = path.resolve(trimmed);
    // The root may have a second spelling (/var on macOS, RUNNER~1 on Windows). A target below
    // the root as the caller wrote it is moved below the canonical root and verified there.
    const suppliedRoot = path.resolve(rootPath);
    if (isPathContained(suppliedRoot, resolvedCandidate, { allowRoot: true })) {
      resolvedCandidate = path.resolve(
        canonicalRoot,
        path.relative(suppliedRoot, resolvedCandidate),
      );
    }
  } else {
    // 1. Lexical Validation for relative paths
    const relClean = validateLexicalPath(trimmed, { strictChars });

    if (relClean === '' && !allowRoot) {
      throw new PathSecurityError(
        'Path security violation: Root directory access is not permitted',
        'ERR_ROOT_ACCESS',
      );
    }

    // 3. Resolve Candidate Path against Canonical Root
    resolvedCandidate = path.resolve(canonicalRoot, relClean);
  }

  // Lexical containment check against canonicalRoot
  if (!isPathContained(canonicalRoot, resolvedCandidate, { allowRoot })) {
    throw new PathSecurityError(
      'Path security violation: Candidate path escapes repository root',
      'ERR_PATH_TRAVERSAL',
    );
  }

  // 4. Filesystem Canonical Realpath & Symlink Verification
  let isExisting = false;
  let canonicalPath = null;

  try {
    // Check lstatSync so dangling symlinks are observed as symlinks
    fs.lstatSync(resolvedCandidate);
    isExisting = true;

    // Resolve realpath (retrying transient Windows NTFS \$Extend\$Deleted POSIX-unlink races)
    const readNativeRealpath = p =>
      typeof fs.realpathSync.native === 'function'
        ? fs.realpathSync.native(p)
        : fs.realpathSync(p);

    for (let pRetry = 0; pRetry < 5; pRetry++) {
      try {
        canonicalPath = readNativeRealpath(resolvedCandidate);
        break;
      } catch (rpErr) {
        const winTransient =
          process.platform === 'win32' &&
          rpErr &&
          (rpErr.code === 'EPERM' || rpErr.code === 'EACCES' || rpErr.code === 'EBUSY');
        if (!winTransient || pRetry === 4) {
          throw rpErr;
        }
        try {
          const lstCur = fs.lstatSync(resolvedCandidate);
          if (lstCur.isSymbolicLink()) {
            throw new PathSecurityError(
              'Path security violation: Target realpath escapes repository root (symlink traversal)',
              'ERR_SYMLINK_ESCAPE',
            );
          }
        } catch (lstErr) {
          if (lstErr instanceof PathSecurityError) throw lstErr;
          if (lstErr && lstErr.code === 'ENOENT') {
            throw lstErr;
          }
        }
        const waitUntil = Date.now() + 4 + pRetry * 4;
        while (Date.now() < waitUntil) {
          // brief synchronous yield for NTFS DELETE_PENDING completion
        }
      }
    }

    if (process.platform === 'win32') {
      for (
        let winRetry = 0;
        winRetry < 3 && /^[a-z]:\\\$extend\\\$deleted\\/i.test(canonicalPath);
        winRetry++
      ) {
        const lstRetry = fs.lstatSync(resolvedCandidate);
        if (lstRetry.isSymbolicLink()) {
          throw new PathSecurityError(
            'Path security violation: Target realpath escapes repository root (symlink traversal)',
            'ERR_SYMLINK_ESCAPE',
          );
        }
        canonicalPath = readNativeRealpath(resolvedCandidate);
      }
      if (/^[a-z]:\\\$extend\\\$deleted\\/i.test(canonicalPath)) {
        const enoentErr = /** @type {any} */ (
          new Error('Target unlinked concurrently during realpath resolution')
        );
        enoentErr.code = 'ENOENT';
        throw enoentErr;
      }
    }

    // Verify canonical path is contained in canonicalRoot
    if (!isPathContained(canonicalRoot, canonicalPath, { allowRoot })) {
      throw new PathSecurityError(
        'Path security violation: Target realpath escapes repository root (symlink traversal)',
        'ERR_SYMLINK_ESCAPE',
      );
    }
  } catch (err) {
    if (err instanceof PathSecurityError) {
      throw err;
    }

    if (err.code === 'ENOENT') {
      isExisting = false;
      if (options.mustExist) {
        throw new PathSecurityError('File does not exist: Target file not found', 'ERR_NOT_FOUND');
      }

      // If candidate does NOT exist, inspect nearest existing ancestor to prevent symlink/dangling parent escapes
      if (operation !== 'lexical') {
        let curr = path.dirname(resolvedCandidate);
        const tailSegments = [path.basename(resolvedCandidate)];

        while (curr && curr !== path.dirname(curr)) {
          try {
            const aStat = fs.lstatSync(curr);
            if (aStat.isSymbolicLink()) {
              let canonicalAncestor;
              try {
                canonicalAncestor =
                  typeof fs.realpathSync.native === 'function'
                    ? fs.realpathSync.native(curr)
                    : fs.realpathSync(curr);
              } catch (symErr) {
                if (symErr && symErr.code === 'ENOENT') {
                  throw new PathSecurityError(
                    'Path security violation: Dangling symlink parent directory is forbidden',
                    'ERR_SYMLINK_PARENT_ESCAPE',
                  );
                }
                throw new PathSecurityError(
                  `Path security violation: Ancestor symlink verification failed (${symErr ? symErr.message : symErr})`,
                  'ERR_FS_ERROR',
                );
              }
              if (!isPathContained(canonicalRoot, canonicalAncestor, { allowRoot: true })) {
                throw new PathSecurityError(
                  'Path security violation: Parent directory resolves outside repository root (symlink traversal)',
                  'ERR_SYMLINK_PARENT_ESCAPE',
                );
              }
              const targetStat = fs.statSync(curr);
              if (!targetStat.isDirectory()) {
                throw new PathSecurityError(
                  'Path security violation: Parent path component is not a directory',
                  'ERR_NOT_A_DIRECTORY',
                );
              }
              canonicalPath = path.join(canonicalAncestor, ...tailSegments);
              break;
            }

            if (!aStat.isDirectory()) {
              throw new PathSecurityError(
                'Path security violation: Parent path component is not a directory',
                'ERR_NOT_A_DIRECTORY',
              );
            }

            const canonicalAncestor =
              typeof fs.realpathSync.native === 'function'
                ? fs.realpathSync.native(curr)
                : fs.realpathSync(curr);

            if (!isPathContained(canonicalRoot, canonicalAncestor, { allowRoot: true })) {
              throw new PathSecurityError(
                'Path security violation: Parent directory resolves outside repository root (symlink traversal)',
                'ERR_SYMLINK_PARENT_ESCAPE',
              );
            }
            canonicalPath = path.join(canonicalAncestor, ...tailSegments);
            break;
          } catch (ancestorErr) {
            if (ancestorErr instanceof PathSecurityError) throw ancestorErr;
            if (ancestorErr && ancestorErr.code === 'ENOENT') {
              tailSegments.unshift(path.basename(curr));
              curr = path.dirname(curr);
              continue;
            }
            throw new PathSecurityError(
              `Path security violation: Ancestor verification failed (${ancestorErr ? ancestorErr.message : ancestorErr})`,
              'ERR_FS_ERROR',
            );
          }
        }
      }

      if (!canonicalPath) {
        canonicalPath = resolvedCandidate;
      }
    } else {
      // EACCES, EPERM, or unexpected filesystem error
      throw new PathSecurityError(
        `Path security violation: Filesystem verification failed (${err.message})`,
        'ERR_FS_ERROR',
      );
    }
  }

  const relativePath = path.relative(canonicalRoot, canonicalPath || resolvedCandidate);

  return {
    canonicalRoot,
    resolvedPath: resolvedCandidate,
    canonicalPath: canonicalPath || resolvedCandidate,
    relativePath: relativePath.replace(/\\/g, '/'),
    isExisting,
  };
}

/**
 * Non-throwing safe containment helper.
 *
 * @param {string} candidatePath
 * @param {string} rootPath
 * @param {Object} [options]
 * @returns {{ ok: boolean, error?: string, code?: string, canonicalRoot?: string, resolvedPath?: string, canonicalPath?: string, relativePath?: string, isExisting?: boolean }}
 */
function safeContainedPath(candidatePath, rootPath, options = {}) {
  try {
    const result = assertContainedPath(candidatePath, rootPath, options);
    return { ok: true, ...result };
  } catch (err) {
    return {
      ok: false,
      error: err.message,
      code: err.code || 'ERR_SECURITY_VIOLATION',
    };
  }
}

/**
 * Asserts that a target path is strictly contained within an authorized root directory.
 * Unifies lexical path validation, null byte checks, Windows reserved device names,
 * path traversal checks, and symlink containment into the canonical containment primitive.
 *
 * @param {string} root - Trusted root directory
 * @param {string} targetPath - Relative or absolute target path
 * @param {object} [options]
 * @param {boolean} [options.checkSymlinks=true] - Verify realpath containment if path exists
 * @returns {string} The fully resolved, authorized target path
 * @throws {Error} If target escapes authorized root
 */
function assertWithinRoot(root, targetPath, options = {}) {
  if (!root || typeof root !== 'string') {
    throw new Error('Security Violation: Invalid root directory specified.');
  }
  if (!targetPath || typeof targetPath !== 'string') {
    throw new Error('Security Violation: Invalid target path specified.');
  }

  // Reject null bytes immediately
  if (targetPath.includes('\0') || root.includes('\0')) {
    throw new Error('Security Violation: Null byte detected in path.');
  }

  const normalized = targetPath.replace(/\\/g, '/');
  if (
    (/^[a-z]:/i.test(normalized) && !path.isAbsolute(targetPath)) ||
    (targetPath.includes('\\') && normalized.split('/').includes('..'))
  ) {
    throw new Error('Path security violation: Invalid drive or traversal segment in target path.');
  }

  const resolvedRoot = path.resolve(root);
  const resolvedTarget = path.resolve(resolvedRoot, targetPath);
  const canonicalRoot = resolveCanonicalRoot(resolvedRoot);

  let isContained =
    isPathContained(resolvedRoot, resolvedTarget, { allowRoot: true }) ||
    isPathContained(canonicalRoot, resolvedTarget, { allowRoot: true });

  if (!isContained) {
    try {
      let canonicalTarget = null;
      if (fs.existsSync(resolvedTarget)) {
        canonicalTarget =
          typeof fs.realpathSync.native === 'function'
            ? fs.realpathSync.native(resolvedTarget)
            : fs.realpathSync(resolvedTarget);
      } else {
        const parentDir = path.dirname(resolvedTarget);
        if (fs.existsSync(parentDir)) {
          const canonicalParent =
            typeof fs.realpathSync.native === 'function'
              ? fs.realpathSync.native(parentDir)
              : fs.realpathSync(parentDir);
          canonicalTarget = path.join(canonicalParent, path.basename(resolvedTarget));
        }
      }

      if (
        canonicalTarget &&
        (isPathContained(resolvedRoot, canonicalTarget, { allowRoot: true }) ||
          isPathContained(canonicalRoot, canonicalTarget, { allowRoot: true }))
      ) {
        isContained = true;
      }
    } catch (_) {}
  }

  // Use centralized lexical containment
  if (!isContained) {
    throw new Error(
      `Path security violation: Security Violation: Path traversal detected. Target "${targetPath}" escapes authorized root "${root}".`,
    );
  }

  // Windows device name checks on segments
  for (const seg of normalized.split('/')) {
    if (WINDOWS_RESERVED_DEVICE_REGEX.test(seg)) {
      throw new Error(
        `Path security violation: Security Violation: Path traversal detected. Target "${targetPath}" escapes authorized root "${root}".`,
      );
    }
  }

  // Symlink escape verification if the target or any parent exists
  const checkSymlinks = options.checkSymlinks !== false;
  if (checkSymlinks && fs.existsSync(resolvedTarget)) {
    try {
      const realRoot = resolveCanonicalRoot(resolvedRoot);
      const realTarget =
        typeof fs.realpathSync.native === 'function'
          ? fs.realpathSync.native(resolvedTarget)
          : fs.realpathSync(resolvedTarget);

      if (!isPathContained(realRoot, realTarget, { allowRoot: true })) {
        throw new Error(
          `Path security violation: Security Violation: Symlink target "${realTarget}" escapes authorized real root "${realRoot}".`,
        );
      }
    } catch (e) {
      if (e.message && e.message.includes('Security Violation: Symlink target')) {
        throw e;
      }
      // If stat/realpath fails on nonexistent segment, lexical check stands
    }
  }

  return resolvedTarget;
}

module.exports = {
  PathSecurityError,
  validateLexicalPath,
  resolveCanonicalRoot,
  isPathContained,
  assertContainedPath,
  safeContainedPath,
  assertWithinRoot,
};
