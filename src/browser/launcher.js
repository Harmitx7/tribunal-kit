'use strict';

/**
 * launcher.js — Chrome Process Lifecycle & Profile Manager for Tribunal-Kit
 *
 * Spawns isolated, sandboxed headless Chrome instances with automated port allocation,
 * clean temporary profiles, and failsafe orphan process reaping.
 */

const cp = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const net = require('net');
const discovery = require('./discovery');
const proxyModule = require('./proxy');

const activeInstances = new Set();

function cleanupTempDir(dirPath) {
  if (!dirPath) return;
  try {
    fs.rmSync(dirPath, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  } catch {
    // Best-effort cleanup
  }
}

async function waitForProcessExit(proc, alreadyExited, timeoutMs = 2000) {
  if (alreadyExited || !proc || typeof proc.once !== 'function') return;
  if (proc.exitCode !== null && proc.exitCode !== undefined) return;
  if (proc.signalCode !== null && proc.signalCode !== undefined) return;
  await new Promise(resolve => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (typeof proc.removeListener === 'function') {
        proc.removeListener('exit', done);
      }
      resolve();
    };
    const timer = setTimeout(done, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
    proc.once('exit', done);
  });
}

async function cleanupBrowserResources({ proc, proxy, tempProfileDir, isExited, waitExit, timeoutMs }) {
  if (proc) {
    activeInstances.delete(proc);
    terminateProcessTree(proc);
    if (!proc.pid && typeof proc.kill === 'function') {
      try {
        proc.kill('SIGKILL');
      } catch {
        // Ignore mock or already exited process
      }
    }
    if (waitExit) {
      await waitForProcessExit(proc, isExited(), timeoutMs);
    }
  }
  if (proxy) {
    try {
      await proxy.close();
    } catch {
      // Best-effort proxy shutdown
    }
  }
  cleanupTempDir(tempProfileDir);
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

// Ensure all spawned Chrome instances are cleanly terminated on exit
function cleanupAll() {
  for (const inst of activeInstances) {
    try {
      inst.kill();
    } catch {
      // Ignore
    }
  }
  activeInstances.clear();
}

process.on('exit', cleanupAll);
process.on('SIGINT', () => {
  cleanupAll();
  process.exit(130);
});
process.on('SIGTERM', () => {
  cleanupAll();
  process.exit(143);
});

/**
 * Launches an isolated headless Chrome instance.
 * @param {object} [options]
 * @param {number} [options.port]
 * @param {boolean} [options.headless]
 * @param {boolean} [options.useProxy]
 * @param {boolean} [options.allowLoopback]
 * @param {boolean} [options.allowPrivateNetwork]
 * @param {Function} [options.dnsLookup]
 * @param {number} [options.startupTimeoutMs]
 * @param {number} [options.exitWaitTimeoutMs]
 * @returns {Promise<{ port: number, process: any, close: Function, proxy?: any }>}
 */
async function launchBrowser(options = {}) {
  if (options.useProxy === false) {
    throw new Error(
      'Security Violation: ControlledBrowserProxy cannot be disabled in launchBrowser()',
    );
  }

  const browserInfo = discovery.ensureBrowserAvailable();

  let port;
  if (options.port !== undefined && options.port !== null) {
    const requestedPort = Number(options.port);
    if (!Number.isInteger(requestedPort) || requestedPort <= 0 || requestedPort > 65535) {
      throw new Error(`Invalid browser debugging port requested: ${options.port}`);
    }
    const alreadyOpen = await discovery.isPortOpen(requestedPort);
    if (alreadyOpen) {
      throw new Error(
        `Refusing unproxied CDP attachment: port ${requestedPort} is already open`,
      );
    }
    port = requestedPort;
  } else {
    // Always allocate a fresh ephemeral debugging port; never attach unproxied to a pre-existing listener (e.g. 9222).
    port = await getFreePort();
  }

  let tempProfileDir = null;
  let proxy = null;
  let proc = null;
  let childExited = false;
  let cleaningUp = false;

  try {
    proxy = await proxyModule.createControlledProxy({
      allowLoopback: options.allowLoopback === true,
      allowPrivateNetwork: options.allowPrivateNetwork === true,
      dnsLookup: options.dnsLookup,
    });
    if (!proxy || !proxy.port) {
      throw new Error('Failed to start mandatory ControlledBrowserProxy');
    }

    // Create isolated temp user data directory only after proxy & port allocation succeed
    tempProfileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-browser-profile-'));

    const args = [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${tempProfileDir}`,
      options.headless !== false ? '--headless=new' : '',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--disable-default-apps',
      '--disable-extensions',
      '--disable-sync',
      '--disable-translate',
      '--disable-gpu',
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--metrics-recording-only',
      '--mute-audio',
      '--disable-features=DnsOverHttps',
      `--proxy-server=http://127.0.0.1:${proxy.port}`,
      '--proxy-bypass-list=<-loopback>',
      'about:blank',
    ].filter(Boolean);

    proc = cp.spawn(browserInfo.path, args, {
      detached: false,
      stdio: 'ignore',
    });

    activeInstances.add(proc);

    proc.once('exit', () => {
      childExited = true;
      activeInstances.delete(proc);
      if (!cleaningUp) {
        if (proxy) {
          proxy.close().catch(() => {});
        }
        cleanupTempDir(tempProfileDir);
      }
    });

    // Wait for CDP port to accept connections (up to 20 seconds by default)
    const maxAttempts = options.startupTimeoutMs ? Math.ceil(options.startupTimeoutMs / 150) : 140;
    let ready = false;
    for (let i = 0; i < maxAttempts; i++) {
      if (childExited) break;
      await new Promise(r => setTimeout(r, 150));
      if (childExited) break;
      if (await discovery.isPortOpen(port)) {
        ready = true;
        break;
      }
    }

    if (!ready) {
      cleaningUp = true;
      await cleanupBrowserResources({
        proc,
        proxy,
        tempProfileDir,
        isExited: () => childExited,
        waitExit: true,
        timeoutMs: options.exitWaitTimeoutMs || 2000,
      });
      throw new Error(`Chrome spawned on port ${port} but failed to respond within 20 seconds`);
    }

    const close = async () => {
      cleaningUp = true;
      await cleanupBrowserResources({
        proc,
        proxy,
        tempProfileDir,
        isExited: () => childExited,
        waitExit: Boolean(proc && proc.pid),
        timeoutMs: options.exitWaitTimeoutMs || 2000,
      });
    };

    return {
      port,
      process: proc,
      close,
      proxy,
    };
  } catch (err) {
    if (!cleaningUp) {
      cleaningUp = true;
      await cleanupBrowserResources({
        proc,
        proxy,
        tempProfileDir,
        isExited: () => childExited,
        waitExit: Boolean(proc),
        timeoutMs: options.exitWaitTimeoutMs || 2000,
      });
    }
    throw err;
  }
}

/**
 * Cleanly terminates a process and its child process tree cross-platform.
 * Handles null, dead, or invalid processes gracefully without throwing.
 * @param {any} proc - ChildProcess instance or object with pid
 */
function terminateProcessTree(proc) {
  if (!proc || typeof proc !== 'object' || !proc.pid) return;
  const pid = Number(proc.pid);
  if (!Number.isInteger(pid) || pid <= 0) return;
  try {
    if (process.platform === 'win32') {
      try {
        const { execFileSync } = require('child_process');
        execFileSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
      } catch (_) {}
      try {
        if (typeof proc.kill === 'function') {
          proc.kill('SIGKILL');
        } else {
          process.kill(pid, 'SIGKILL');
        }
      } catch (_) {}
    } else {
      try {
        process.kill(-pid, 'SIGKILL');
      } catch (_) {
        try {
          if (typeof proc.kill === 'function') {
            proc.kill('SIGKILL');
          } else {
            process.kill(pid, 'SIGKILL');
          }
        } catch (_) {}
      }
    }
  } catch (_) {
    // Graceful error handling for missing, invalid, or already-dead process
  }
}

module.exports = {
  launchBrowser,
  cleanupAll,
  terminateProcessTree,
};
