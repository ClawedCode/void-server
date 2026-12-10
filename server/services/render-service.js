/**
 * Render Service
 *
 * Sandboxed HTML -> PNG renderer backed by one shared chromium instance.
 * Rendered pages may run inline JavaScript (animated themes) but can never
 * reach the network or local files: every request except data:/about: URLs is
 * aborted, WebSockets are closed, WebRTC is restricted, service workers blocked.
 */

const { chromium } = require('playwright');
const { findChrome } = require('./chrome-finder');
const { HttpError } = require('../lib/http-error');

const MAX_CONCURRENT_PAGES = 2;

function chromiumLaunchArgs(env = process.env) {
  const args = [
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
    '--webrtc-ip-handling-policy=disable_non_proxied_udp',
    // Dead proxy: all page traffic (incl. preconnects and WebRTC TCP) goes nowhere
    '--proxy-server=http://127.0.0.1:9',
    '--proxy-bypass-list=<-loopback>'
  ];
  if (env.VOID_IN_CONTAINER === '1') args.push('--no-sandbox');
  return args;
}

let browserPromise = null;
let active = 0;
const waiting = [];

function launchBrowser() {
  const found = findChrome();
  const options = { headless: true, args: chromiumLaunchArgs() };
  if (found) options.executablePath = found.path;
  return chromium.launch(options).then((browser) => {
    browser.on('disconnected', () => { browserPromise = null; });
    return browser;
  });
}

function getBrowser() {
  if (!browserPromise) {
    const attempt = launchBrowser();
    browserPromise = attempt;
    attempt.catch(() => { if (browserPromise === attempt) browserPromise = null; });
  }
  return browserPromise;
}

async function acquireSlot() {
  if (active < MAX_CONCURRENT_PAGES) {
    active++;
    return;
  }
  await new Promise((resolve) => waiting.push(resolve));
}

function releaseSlot() {
  const next = waiting.shift();
  if (next) next(); // slot is handed over, active count unchanged
  else active--;
}

const isAllowedUrl = (url) => url.startsWith('data:') || url.startsWith('about:');

async function renderOnce(html, { width, height, delayMs, timeoutMs }) {
  const browser = await getBrowser();
  const context = await browser.newContext({
    viewport: { width, height },
    serviceWorkers: 'block',
    acceptDownloads: false
  });
  try {
    await context.routeWebSocket(/.*/, (ws) => ws.close());
    // Context-level so popups and target=_blank pages are covered too
    await context.route('**/*', (route) =>
      isAllowedUrl(route.request().url()) ? route.continue() : route.abort());
    const page = await context.newPage();
    page.setDefaultTimeout(timeoutMs);
    await page.setContent(html, { waitUntil: 'load', timeout: timeoutMs });
    if (delayMs > 0) await page.waitForTimeout(delayMs);
    return await page.screenshot({ type: 'png', timeout: timeoutMs });
  } finally {
    await context.close().catch(() => {});
  }
}

async function htmlToPng(html, { width = 1080, height = 1350, delayMs = 0, timeoutMs = 30000 } = {}) {
  await acquireSlot();
  try {
    return await renderOnce(html, { width, height, delayMs, timeoutMs });
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(503, `Renderer unavailable: ${String(err.message).split('\n')[0]}`);
  } finally {
    releaseSlot();
  }
}

async function close() {
  const pending = browserPromise;
  browserPromise = null;
  if (!pending) return;
  const browser = await pending.catch(() => null);
  if (browser) await browser.close().catch(() => {});
}

module.exports = { chromiumLaunchArgs, htmlToPng, close };
