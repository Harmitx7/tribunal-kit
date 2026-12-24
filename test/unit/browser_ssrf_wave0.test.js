'use strict';

const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const cp = require('child_process');
const EventEmitter = require('events');

const discovery = require('../../src/browser/discovery');
const { launchBrowser } = require('../../src/browser/launcher');

describe('Wave 0 WS-B: Browser SSRF & Lifecycle Cleanup (DEF-034.1, DEF-034.2)', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('DEF-034.1: refuses unproxied attachment when default port 9222 is already open', async () => {
    const server = net.createServer();
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const occupiedPort = server.address().port;

    jest.spyOn(discovery, 'ensureBrowserAvailable').mockReturnValue({ path: process.execPath, name: 'mock-chrome' });
    jest.spyOn(discovery, 'isPortOpen').mockImplementation(async p => p === 9222 || p !== 9222);

    let capturedArgs = [];
    const mockProc = new EventEmitter();
    mockProc.kill = jest.fn(() => {
      mockProc.emit('exit', 0, null);
    });
    jest.spyOn(cp, 'spawn').mockImplementation((_cmd, args) => {
      capturedArgs = args;
      return mockProc;
    });

    try {
      const browser = await launchBrowser({ headless: true });
      try {
        expect(browser.proxy).toBeDefined();
        expect(browser.proxy.port).toBeGreaterThan(0);
        expect(browser.process).toBe(mockProc);
        expect(browser.port).not.toBe(9222);
        expect(capturedArgs.some(a => a.startsWith('--proxy-server=http://127.0.0.1:'))).toBe(true);
      } finally {
        await browser.close();
      }
      // Also explicitly test occupied options.port rejects fail-closed rather than returning unproxied attachment
      await expect(launchBrowser({ port: occupiedPort, headless: true })).rejects.toThrow(/already in use|Refusing unproxied/i);
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  });

  test('DEF-034.1 adversarial: explicit useProxy:false is rejected fail-closed', async () => {
    jest.spyOn(discovery, 'ensureBrowserAvailable').mockReturnValue({ path: process.execPath, name: 'mock-chrome' });
    await expect(launchBrowser({ headless: true, useProxy: false })).rejects.toThrow(/proxy/i);
  });

  test('DEF-034.2: startup timeout awaits child exit and closes proxy BEFORE deleting tempProfileDir', async () => {
    jest.spyOn(discovery, 'ensureBrowserAvailable').mockReturnValue({ path: process.execPath, name: 'mock-chrome' });
    jest.spyOn(discovery, 'isPortOpen').mockResolvedValue(false);

    let profileDirArg = null;
    let profileExistedAtKill = null;
    let profileExistedAtExitEvent = null;
    let proxyClosedCount = 0;

    const events = [];
    const mockProc = new EventEmitter();
    mockProc.pid = 999998; // non-existent pid for safe mock + triggers waitForExit path
    mockProc.kill = jest.fn(() => {
      events.push('kill_called');
      profileExistedAtKill = fs.existsSync(profileDirArg);
      setTimeout(() => {
        profileExistedAtExitEvent = fs.existsSync(profileDirArg);
        events.push('proc_exit_emitted');
        mockProc.emit('exit', 1, 'SIGKILL');
      }, 40);
    });

    jest.spyOn(cp, 'spawn').mockImplementation((_cmd, args) => {
      const flag = args.find(a => a.startsWith('--user-data-dir='));
      profileDirArg = flag ? flag.slice('--user-data-dir='.length) : null;
      // Track proxy port to ensure it's no longer listening after timeout
      return mockProc;
    });

    const beforeDirs = new Set(fs.readdirSync(os.tmpdir()).filter(n => n.startsWith('tk-browser-profile-')));

    let err = null;
    let leakedProxyPort = null;
    const proxyModule = require('../../src/browser/proxy');
    const origCreateProxy = proxyModule.createControlledProxy;
    jest.spyOn(proxyModule, 'createControlledProxy').mockImplementation(async opts => {
      const p = await origCreateProxy(opts);
      leakedProxyPort = p.port;
      const origClose = p.close.bind(p);
      p.close = async () => {
        proxyClosedCount += 1;
        events.push('proxy_closed');
        return origClose();
      };
      return p;
    });

    try {
      await launchBrowser({ headless: true, startupTimeoutMs: 50 });
    } catch (e) {
      err = e;
    }

    expect(err).toBeTruthy();
    expect(err.message).toMatch(/failed to respond/i);
    expect(profileDirArg).toBeTruthy();
    // Profile directory must still exist until child process actually exits, then MUST be cleaned up before launchBrowser rejects
    expect(profileExistedAtKill).toBe(true);
    expect(profileExistedAtExitEvent).toBe(true);
    expect(fs.existsSync(profileDirArg)).toBe(false);
    expect(proxyClosedCount).toBeGreaterThanOrEqual(1);
    expect(events.indexOf('proc_exit_emitted')).toBeGreaterThan(-1);
    if (leakedProxyPort) {
      expect(await discovery.isPortOpen(leakedProxyPort)).toBe(false);
    }

    const afterDirs = fs.readdirSync(os.tmpdir()).filter(n => n.startsWith('tk-browser-profile-'));
    for (const d of afterDirs) {
      if (!beforeDirs.has(d)) {
        fs.rmSync(path.join(os.tmpdir(), d), { recursive: true, force: true });
        throw new Error(`Leaked temp profile dir: ${d}`);
      }
    }
  });
});
