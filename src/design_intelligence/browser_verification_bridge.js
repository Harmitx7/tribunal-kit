'use strict';

/**
 * browser_verification_bridge.js — Real Headless Chromium CDP Visual & Geometry Verifier (PRE-08 / VAL-05).
 * Eliminates the synthetic 0.92 passing score fallback. Emits explicit standardized states:
 * PASS_VERIFIED, FAIL_VERIFIED, WARNING_CONTEXTUAL, NOT_APPLICABLE, BLOCKED, ERROR, INSUFFICIENT_EVIDENCE.
 */

const discovery = require('../browser/discovery');
const { launchBrowser } = require('../browser/launcher');
const { CdpClient, createNewTab, closeTab } = require('../browser/cdp');
const { validateBrowserUrl } = require('../security/boundary');
const { scanContent } = require('../browser/idpi');

const DEFAULT_VIEWPORTS = [
  { name: 'mobile', width: 375, height: 667 },
  { name: 'tablet', width: 768, height: 1024 },
  { name: 'desktop', width: 1440, height: 900 },
];

const EIGHT_WIDTH_SLOPLINT_SWEEP = [
  { name: 'w320', width: 320, height: 640 },
  { name: 'w375', width: 375, height: 667 },
  { name: 'w414', width: 414, height: 896 },
  { name: 'w768', width: 768, height: 1024 },
  { name: 'w1024', width: 1024, height: 768 },
  { name: 'w1280', width: 1280, height: 800 },
  { name: 'w1440', width: 1440, height: 900 },
  { name: 'w1920', width: 1920, height: 1080 },
];

/**
 * Runs closed-loop live Chromium DOM + layout + accessibility + contrast verification on a URL.
 * NEVER returns a fake 0.92 score when Chromium is unavailable, blocked, crashed, or times out.
 */
async function verifyBrowserRendering(targetUrl = null, options = {}) {
  const timestamp = new Date().toISOString();

  // Explicit unit-test mock mode ONLY when NODE_ENV === 'test' & explicitly requested
  if (options.simulateMock === true && process.env.NODE_ENV === 'test') {
    return {
      status: 'WARNING_CONTEXTUAL',
      url: targetUrl,
      timestamp,
      isLiveBrowserAvailable: false,
      viewportsChecked: [],
      consoleErrors: [],
      auditScore: null,
      evidenceMode: 'MOCK_SIMULATED_TEST_ONLY',
    };
  }

  if (!targetUrl || typeof targetUrl !== 'string') {
    return {
      status: 'NOT_APPLICABLE',
      errorCode: 'NO_TARGET_URL',
      url: null,
      timestamp,
      isLiveBrowserAvailable: false,
      viewportsChecked: [],
      consoleErrors: [],
      auditScore: null,
      evidenceMode: 'NOT_APPLICABLE_STATIC_ONLY',
    };
  }

  // 1. Mandatory URL / SSRF containment guard
  try {
    validateBrowserUrl(targetUrl, {
      allowLoopback: options.allowLoopback === true,
      allowPrivateNetwork: options.allowPrivateNetwork === true,
    });
  } catch (err) {
    return {
      status: 'BLOCKED',
      errorCode: 'URL_SSRF_BLOCKED',
      error: err.message,
      url: targetUrl,
      timestamp,
      isLiveBrowserAvailable: false,
      viewportsChecked: [],
      consoleErrors: [err.message],
      auditScore: null,
      evidenceMode: 'BLOCKED_SSRF_POLICY',
    };
  }

  // 2. Discover Chromium/Edge binary cleanly (honor explicit caller override if provided)
  let foundBrowser = null;
  if (!options.forceUnavailable) {
    const customPath = options.chromePath || options.browserPath;
    if (customPath) {
      const fs = require('fs');
      foundBrowser = fs.existsSync(customPath) ? { path: customPath, source: 'custom' } : null;
    } else {
      foundBrowser = discovery.findBrowser();
    }
  }
  if (!foundBrowser || !foundBrowser.path) {
    return {
      status: 'BLOCKED',
      errorCode: 'BROWSER_UNAVAILABLE',
      error: 'No Chromium/Chrome/Edge executable found on system.',
      url: targetUrl,
      timestamp,
      isLiveBrowserAvailable: false,
      viewportsChecked: [],
      consoleErrors: [],
      auditScore: null,
      evidenceMode: 'BLOCKED_NO_BROWSER',
    };
  }

  const viewports = options.fullViewportSweep ? EIGHT_WIDTH_SLOPLINT_SWEEP : DEFAULT_VIEWPORTS;
  const navigationTimeoutMs = typeof options.timeoutMs === 'number' ? options.timeoutMs : 8000;

  let browser = null;
  let client = null;
  let tab = null;

  const consoleErrors = [];
  const networkFailures = [];
  let documentStatus = null;

  try {
    browser = await launchBrowser({
      allowLoopback: options.allowLoopback === true,
      allowPrivateNetwork: options.allowPrivateNetwork === true,
      headless: true,
      startupTimeoutMs: typeof options.startupTimeoutMs === 'number' ? options.startupTimeoutMs : 8000,
    });

    tab = await createNewTab(browser.port);
    client = new CdpClient();
    await client.connect(tab.webSocketDebuggerUrl);
    await client.initDomains();
    await client.send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 255, g: 255, b: 255, a: 1 } }).catch(() => {});

    client.on('Runtime.exceptionThrown', params => {
      const msg = params?.exceptionDetails?.text || params?.exceptionDetails?.exception?.description || 'Runtime exception';
      consoleErrors.push(msg);
    });
    client.on('Console.messageAdded', params => {
      if (params?.message?.level === 'error') {
        consoleErrors.push(params.message.text || 'Console error');
      }
    });
    client.on('Network.responseReceived', params => {
      if (params?.type === 'Document' && params.response) {
        documentStatus = params.response.status;
      }
      if (params?.response?.status >= 400) {
        networkFailures.push({ url: params.response.url, status: params.response.status });
      }
    });
    client.on('Network.loadingFailed', params => {
      if (params?.errorText) {
        networkFailures.push({ errorText: params.errorText, canceled: Boolean(params.canceled) });
      }
    });

    // Navigate with hard timeout guard + forward allowLoopback/allowPrivateNetwork to CDP URL defense
    const navRace = await Promise.race([
      client
        .navigate(targetUrl, {
          timeout: navigationTimeoutMs,
          allowLoopback: options.allowLoopback === true,
          allowPrivateNetwork: options.allowPrivateNetwork === true,
        })
        .then(() => ({ ok: true })),
      new Promise(resolve =>
        setTimeout(() => resolve({ ok: false, reason: 'NAVIGATION_TIMEOUT' }), navigationTimeoutMs + 500),
      ),
    ]);

    if (!navRace.ok) {
      return {
        status: 'INSUFFICIENT_EVIDENCE',
        errorCode: 'NAVIGATION_TIMEOUT',
        url: targetUrl,
        timestamp,
        isLiveBrowserAvailable: true,
        browserPath: foundBrowser.path,
        viewportsChecked: [],
        consoleErrors,
        networkFailures,
        auditScore: null,
        evidenceMode: 'LIVE_CDP_TIMEOUT_UNSETTLED',
      };
    }

    // Check if document load failed completely (e.g. connection refused net::ERR_CONNECTION_REFUSED or 4xx/5xx)
    const docMeta = await client.evaluate(`(() => ({
      href: String(location.href || ''),
      readyState: document.readyState,
      textLen: (document.body && document.body.innerText ? document.body.innerText.trim().length : 0),
      isChromeError: location.href.startsWith('chrome-error://')
    }))()`);

    if (!docMeta || docMeta.isChromeError || (documentStatus && documentStatus >= 400)) {
      return {
        status: 'ERROR',
        errorCode: documentStatus >= 400 ? `HTTP_${documentStatus}` : 'NAVIGATION_ERROR',
        url: targetUrl,
        timestamp,
        isLiveBrowserAvailable: true,
        browserPath: foundBrowser.path,
        documentStatus,
        viewportsChecked: [],
        consoleErrors,
        networkFailures,
        auditScore: null,
        evidenceMode: 'LIVE_CDP_NAVIGATION_ERROR',
      };
    }

    // Optional IDPI security scan on rendered HTML
    const html = await client.getHTML();
    const idpiScan = scanContent(html);

    // Measure live DOM geometry across all viewports
    const viewportsChecked = [];
    for (const vp of viewports) {
      await client.send('Emulation.setDeviceMetricsOverride', {
        width: vp.width,
        height: vp.height,
        deviceScaleFactor: 1,
        mobile: vp.width < 640,
      });
      await new Promise(r => setTimeout(r, 80));

      const metrics = await client.evaluate(`(() => {
        const doc = document.documentElement;
        const innerWidth = window.innerWidth;
        const scrollWidth = doc.scrollWidth;
        const hasHorizontalOverflow = scrollWidth > innerWidth + 1;

        const overflowingSelectors = [];
        const allEls = Array.from(document.querySelectorAll('body *'));
        for (const el of allEls) {
          const rect = el.getBoundingClientRect();
          if (rect.width > 0 && rect.right > innerWidth + 2) {
            const tag = el.tagName.toLowerCase();
            const cls = (el.className && typeof el.className === 'string') ? '.' + el.className.trim().split(/\\s+/)[0] : '';
            overflowingSelectors.push(tag + cls);
            if (overflowingSelectors.length >= 8) break;
          }
        }

        const wrappedControls = [];
        for (const ctrl of document.querySelectorAll('nav a, button')) {
          const rects = ctrl.getClientRects();
          if (rects.length > 1 && ctrl.offsetParent !== null) {
            wrappedControls.push(ctrl.innerText.trim().slice(0, 32) || ctrl.tagName);
            if (wrappedControls.length >= 8) break;
          }
        }

        // Low-contrast text probe via computed sRGB colors on solid opaque backgrounds
        function parseRgb(str) {
          const m = String(str || '').match(/rgba?\\(\\s*(\\d+)[,\\s]+(\\d+)[,\\s]+(\\d+)(?:[,\\s/]+([\\d.]+))?\\)/i);
          if (!m) return null;
          return { r: +m[1]/255, g: +m[2]/255, b: +m[3]/255, a: m[4] !== undefined ? +m[4] : 1 };
        }
        function lin(c) { return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055)/1.055, 2.4); }
        function lum(rgb) { return 0.2126*lin(rgb.r) + 0.7152*lin(rgb.g) + 0.0722*lin(rgb.b); }
        function effectiveBg(el) {
          let cur = el;
          while (cur) {
            const bg = parseRgb(getComputedStyle(cur).backgroundColor);
            if (bg && bg.a > 0.9) return bg;
            cur = cur.parentElement;
          }
          return { r: 1, g: 1, b: 1, a: 1 };
        }
        const contrastFailures = [];
        for (const t of document.querySelectorAll('h1,h2,h3,p,a,button,label,span,td,th')) {
          if (!t.innerText || !t.innerText.trim() || t.offsetParent === null) continue;
          const st = getComputedStyle(t);
          const fg = parseRgb(st.color);
          const bg = effectiveBg(t);
          if (fg && bg) {
            const l1 = lum(fg), l2 = lum(bg);
            const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
            const fontSize = parseFloat(st.fontSize) || 16;
            const bold = parseInt(st.fontWeight, 10) >= 700;
            const threshold = (fontSize >= 24 || (bold && fontSize >= 18.66)) ? 3.0 : 4.5;
            if (ratio < threshold) {
              contrastFailures.push({ text: t.innerText.trim().slice(0, 28), ratio: Number(ratio.toFixed(2)), threshold });
              if (contrastFailures.length >= 6) break;
            }
          }
        }

        return {
          innerWidth,
          scrollWidth,
          hasHorizontalOverflow,
          overflowingSelectors,
          wrappedControls,
          contrastFailures,
        };
      })()`);

      viewportsChecked.push({
        name: vp.name,
        width: vp.width,
        height: vp.height,
        ...metrics,
      });
    }

    const totalOverflows = viewportsChecked.filter(v => v.hasHorizontalOverflow).length;
    const totalContrastFails = viewportsChecked.reduce((acc, v) => acc + (v.contrastFailures?.length || 0), 0);
    const totalWrapped = viewportsChecked.reduce((acc, v) => acc + (v.wrappedControls?.length || 0), 0);

    // Deterministic real score derived strictly from observed CDP measurements (NEVER synthetic 0.92!)
    let penalty = 0;
    penalty += totalOverflows * 0.28;
    penalty += Math.min(0.4, consoleErrors.length * 0.15);
    penalty += Math.min(0.4, totalContrastFails * 0.12);
    penalty += Math.min(0.15, totalWrapped * 0.05);
    if (!idpiScan.isClean) penalty += 0.35;

    const auditScore = Number(Math.max(0, Math.min(1, 1.0 - penalty)).toFixed(3));
    const hasBlockingFailure =
      totalOverflows > 0 || consoleErrors.length > 0 || totalContrastFails > 0 || !idpiScan.isClean;

    return {
      status: hasBlockingFailure ? 'FAIL_VERIFIED' : totalWrapped > 0 ? 'WARNING_CONTEXTUAL' : 'PASS_VERIFIED',
      url: targetUrl,
      timestamp,
      isLiveBrowserAvailable: true,
      browserPath: foundBrowser.path,
      documentStatus,
      idpiClean: idpiScan.isClean,
      idpiThreats: idpiScan.threats,
      viewportsChecked,
      consoleErrors,
      networkFailures,
      auditScore,
      evidenceMode: 'LIVE_CDP_BROWSER',
    };
  } catch (err) {
    return {
      status: /timeout/i.test(err.message) ? 'INSUFFICIENT_EVIDENCE' : 'BLOCKED',
      errorCode: /timeout/i.test(err.message) ? 'BROWSER_TIMEOUT' : 'BROWSER_LAUNCH_OR_CDP_FAILED',
      error: err.message,
      url: targetUrl,
      timestamp,
      isLiveBrowserAvailable: false,
      viewportsChecked: [],
      consoleErrors: [...consoleErrors, err.message],
      auditScore: null,
      evidenceMode: 'BLOCKED_RUNTIME_ERROR',
    };
  } finally {
    if (client) {
      try {
        client.close();
      } catch {}
    }
    if (tab && browser) {
      try {
        await closeTab(tab.id, browser.port);
      } catch {}
    }
    if (browser) {
      try {
        await browser.close();
      } catch {}
    }
  }
}

module.exports = {
  verifyBrowserRendering,
  DEFAULT_VIEWPORTS,
  EIGHT_WIDTH_SLOPLINT_SWEEP,
};
