/**
 * @fileoverview Did the app actually boot? Static markup is captured whether or
 * not any script ran, and a deterministic failure leaves both themes identical,
 * so no later tier can see it. This watches the page itself.
 *
 * Boot failure (the capture is unverified):
 *   - a same-origin script or module that did not load: network failure, HTTP
 *     >= 400, or an HTML page served in its place (SPA fallback);
 *   - an uncaught page error or unhandled rejection, unless every URL in its
 *     stack is another origin's (a third party breaking itself). An error with
 *     no stack cannot be attributed, so it counts.
 * A same-origin stylesheet that did not load is reported apart: the page still
 * renders and its findings still matter, but the run cannot pass on it.
 * Everything else (images, fetches, third-party scripts) is ignored.
 *
 * Only the CURRENT document counts: a reload or navigation clears the record,
 * and requests the old document still had in flight are not held against it.
 *
 * @module scripts/lib/visual/boot-monitor
 */
import { redactSecrets } from '../secret-patterns.mjs';

const originOf = (u) => { try { return new URL(u).origin; } catch { return null; } };
// Query strings can carry tokens; origin + path identifies the asset.
const shortUrl = (u) => { try { const p = new URL(u); return `${p.origin}${p.pathname}`; } catch { return String(u).slice(0, 160); } };

/**
 * @param {import('playwright').Page} page - attach BEFORE the first goto
 * @returns {{read: () => {bootFailure: string|null, stylesheetFailures: string[]}}}
 */
export function watchBoot(page) {
  let doc = 0;
  const docOf = new WeakMap();
  let scripts = [];
  let errors = [];
  let sheets = [];

  const sameOrigin = (request) => {
    let first = request;
    while (first.redirectedFrom()) first = first.redirectedFrom();
    return originOf(first.url()) === originOf(page.url());
  };
  const record = (request, why) => {
    try {
      const type = request.resourceType();
      if (type !== 'script' && type !== 'stylesheet') return;
      if (docOf.get(request) !== doc || request.frame() !== page.mainFrame() || !sameOrigin(request)) return;
      (type === 'script' ? scripts : sheets).push(`${type} ${shortUrl(request.url())} (${why})`);
    } catch { /* a service-worker request has no frame - not one of the page's own assets */ }
  };

  page.on('request', (request) => docOf.set(request, doc));
  page.on('requestfailed', (request) => record(request, request.failure()?.errorText || 'request failed'));
  page.on('response', (response) => {
    const request = response.request();
    const status = response.status();
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
      // A new document is arriving (a redirect or a 204 is not one).
      if (status !== 204 && (status < 300 || status >= 400)) { doc++; scripts = []; errors = []; sheets = []; }
      return;
    }
    if (status >= 400) record(request, `HTTP ${status}`);
    else if (status < 300 && request.resourceType() === 'script' && /^(text\/html|application\/xhtml\+xml)\b/i.test(response.headers()['content-type'] || '')) {
      record(request, 'served as text/html');
    }
  });
  page.on('pageerror', (error) => {
    // Frames only: a URL quoted in the message says nothing about whose code threw.
    const frames = String(error?.stack || '').split('\n').filter((line) => /^\s+at /.test(line)).join('\n');
    const urls = frames.match(/\bhttps?:\/\/[^\s)]+/g) || [];
    const own = originOf(page.url());
    if (urls.length && !urls.some((u) => originOf(u) === own)) return;
    const message = String(error?.message || error).split('\n')[0];
    errors.push(`uncaught error: ${redactSecrets(message).text.slice(0, 160)}`);
  });

  return {
    read() {
      const failures = [...new Set([...scripts, ...errors])];
      const shown = failures.slice(0, 5).join('; ') + (failures.length > 5 ? `; and ${failures.length - 5} more` : '');
      return {
        bootFailure: failures.length ? `the app did not boot cleanly: ${shown}` : null,
        stylesheetFailures: [...new Set(sheets)],
      };
    },
  };
}
