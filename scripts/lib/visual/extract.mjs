/**
 * @fileoverview The ONE browser-touching module (plan §2a-C/E, §2b, Gemini-G1/G2).
 * Drives headless Chromium to capture per device×theme evidence the pure tier
 * engines consume. Isolated exactly like scripts/lib/nav/verify.mjs isolates its
 * drive — nothing else imports playwright.
 *
 * Per device×theme it:
 *   1. freezes animation (`* { transition:none!important; animation:none!important }`)
 *      via addInitScript BEFORE any capture so getComputedStyle never reads an
 *      interpolated mid-transition value (Gemini-G2);
 *   2. applies the theme via the contract's discriminated apply protocol
 *      (class/attribute/localStorage/media), then verifies + waits for CONTENT
 *      presence (not just container mount — Gemini-G2-1);
 *   3. batches one page.evaluate to tag audited nodes (`data-va-instance`), collect
 *      computed styles + rects + scroll metrics + the in-browser background-stack
 *      ancestor walk (Gemini-G1) + structural node descriptors;
 *   4. runs the CDP forcePseudoState protocol per interactive node (bounded by
 *      interactiveBudget) to read EFFECTIVE :hover/:focus/:disabled computed styles
 *      without flaky mouse/keyboard actuation.
 *
 * Returns plain evidence; closes the browser + CDP session in `finally`.
 *
 * @module scripts/lib/visual/extract
 */
import { stableNodeKey } from './node-key.mjs';
import { resolveProvenance } from './provenance-resolver.mjs';
import { playwrightInstallHint } from '../package-manager.mjs';
import { buildPinInitScript, isDomFlip, readFlipState, probesDiffer } from './theme-flip.mjs';
import { createSettleTracker, captureVerdict, SAMPLE_INTERVAL_MS, DEFAULT_SETTLE_MS } from './capture-settle.mjs';
import { watchBoot } from './boot-monitor.mjs';
import { findUnrenderedSurfaces } from './surface-rendered.mjs';

/** Computed properties collected per node (union of what the four tiers read). */
export const COLLECTED_PROPS = [
  'color', 'background-color', 'background-image',
  'border-top-color', 'border-top-left-radius', 'border-top-width', 'border-top-style',
  'position', 'z-index',
  'font-size', 'line-height', 'font-weight', 'box-shadow',
  'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
  'width', 'height', 'flex-basis', 'grid-template-columns', 'grid-template-rows',
  'outline-style', 'outline-width', 'outline-color',
  'opacity', 'filter', 'cursor', 'object-fit',
  'text-overflow', 'overflow-wrap', 'word-break', 'overflow-x',
  'transform', 'text-decoration-line',
];

const FREEZE_CSS = '*,*::before,*::after{transition:none!important;animation:none!important;animation-duration:0s!important;transition-duration:0s!important;}';
// addInitScript runs at document-start where document.head is null — appending to
// <html> then does NOT survive to capture time. Defer to DOMContentLoaded so the
// freeze lands in <head> and persists. (The runtime re-assert in applyTheme is the
// real guarantee; this just freezes initial-load animation too.)
const ANIM_FREEZE_INIT = `(()=>{const inject=()=>{const s=document.createElement('style');s.setAttribute('data-va-freeze','1');s.textContent=${JSON.stringify(FREEZE_CSS)};(document.head||document.documentElement).appendChild(s);};if(document.head){inject();}else{document.addEventListener('DOMContentLoaded',inject,{once:true});}})()`;

/**
 * @param {object} args
 * @param {string} args.url
 * @param {object} args.contract - parsed visual-contract.json
 * @param {Array<{name:string, viewport:{width:number,height:number}, deviceScaleFactor?:number, isMobile?:boolean, hasTouch?:boolean, userAgent?:string|null}>} args.devices
 * @param {string[]} [args.themeNames] - subset of contract.themes to capture (default all)
 * @param {string} [args.storageState]
 * @param {number} [args.timeoutMs]
 * @param {boolean} [args.fullDom] - theme-safety v2: also capture the full-DOM
 *   text-candidate sweep (`scope:'fullDom'` nodes + per-state captureStats) for
 *   the contrast parity-delta. Default off → capture is byte-identical to v1.
 * @param {number} [args.settleMs] - budget for the settle barrier (stylesheets, fonts,
 *   style/DOM fingerprint stability). A page that does not settle is unverified.
 * @param {number} [args.fullDomNodeBudget] - early-stop bound on EMITTED full-DOM
 *   text candidates (visit ceiling = 25×); clipping sets `captureStats.truncated`.
 * @returns {Promise<{ok:boolean, code?:string, reason?:string, perState?:object[], unverifiableSurfaces?:string[], warnings?:string[], missingStates?:Array<{device:string,theme:string,reason:string}>, expectedStates?:number, stylesheetFailures?:string[]}>}
 */
export async function runExtract({ url, contract, devices, themeNames = null, storageState = null, timeoutMs = 30000, fullDom = false, fullDomNodeBudget = 4000, settleMs: settleMsArg = DEFAULT_SETTLE_MS }) {
  // A non-finite or non-positive budget would disable the bound (NaN deadline, 0 = no timeout).
  const settleMs = Number.isFinite(settleMsArg) && settleMsArg > 0 ? settleMsArg : DEFAULT_SETTLE_MS;
  let chromium;
  try { ({ chromium } = await import('playwright')); }
  catch (err) {
    // Keep the friendly code but preserve the real cause (B-R2: a corrupted
    // install / ESM resolution failure must be distinguishable from "not installed").
    return { ok: false, code: 'NO_CHROMIUM', reason: `playwright unavailable — run \`${playwrightInstallHint()}\` (cause: ${(err && err.message) ? err.message : String(err)})` };
  }

  const themes = (contract.themes || []).filter((t) => !themeNames || themeNames.includes(t.name));
  const effThemes = themes.length ? themes : [{ name: 'default', apply: { mode: 'class', target: 'html', value: '' } }];
  const surfaces = contract.surfaces || [];

  let browser;
  const perState = [];
  const unverifiable = new Set();
  const rendered = new Set();
  const unrendered = new Map(); // surface id → the cells it had content in but was not on screen
  const stylesheetFailures = new Set();
  const warnings = [];
  // Structured expected-vs-actual state accounting (audit B-R1-H1): a device×theme
  // cell that failed to capture must be a MACHINE-READABLE loss, not just a
  // warning string — the theme-pair tiers silently shrink to whatever captured,
  // and a partial matrix must never be indistinguishable from a complete one.
  const missingStates = [];
  try {
    browser = await chromium.launch({ headless: true });
  } catch (err) {
    return { ok: false, code: 'NO_CHROMIUM', reason: `chromium launch failed: ${err.message}` };
  }

  try {
    for (const device of devices) {
      const flipProbes = [];
      for (const theme of effThemes) {
        const stateLabel = `${device.name}/${theme.name}`;
        const isMedia = theme.apply?.mode === 'media';
        const ctxOpts = {
          viewport: device.viewport,
          deviceScaleFactor: device.deviceScaleFactor ?? 1,
          isMobile: device.isMobile ?? false,
          hasTouch: device.hasTouch ?? false,
          ...(device.userAgent ? { userAgent: device.userAgent } : {}),
          ...(storageState ? { storageState } : {}),
          ...(isMedia ? { colorScheme: theme.apply.colorScheme } : {}),
        };
        // A fresh browser context per capture group (base + each reach surface): cookies,
        // localStorage and sessionStorage written by one surface's steps never reach another.
        const openCell = async ({ confineOrigin = false } = {}) => {
        const context = await browser.newContext(ctxOpts);
        // A reach surface may navigate (a click, a redirecting goto). Refuse any top-level
        // navigation off the audited origin BEFORE its request is made - an after-the-fact
        // URL check would already have contacted that host and run its page.
        if (confineOrigin) {
          const audited = new URL(url).origin;
          await context.route('**/*', (route) => {
            const req = route.request();
            let off = false;
            try { off = req.isNavigationRequest() && new URL(req.url()).origin !== audited; } catch { off = true; }
            return off ? route.abort('blockedbyclient') : route.continue();
          });
        }
        // Animation freeze + localStorage theme must be set BEFORE app init.
        await context.addInitScript(ANIM_FREEZE_INIT);
        // Pin an attribute/class flip from document-start so an app boot cannot revert it.
        const pinScript = buildPinInitScript(theme.apply);
        if (pinScript) await context.addInitScript(pinScript);
        if (theme.apply?.mode === 'localStorage') {
          // Backlog-triage fix — `localStorage.setItem` CAN throw (private
          // browsing, storage quota exceeded) and this used to swallow that
          // silently (bare try/catch, no signal anywhere). It runs inside the
          // page, before any of our own code gets control back, so it cannot
          // report the failure directly — it stamps a marker on `window`
          // instead, and `applyTheme` below reads it back after the reload
          // that's supposed to pick up the seeded value, feeding it into the
          // SAME `applied:false` taint path a failed selector match already
          // uses (never a silent no-op).
          await context.addInitScript(({ k, v }) => {
            try { localStorage.setItem(k, v); }
            catch (err) { window.__vaLocalStorageSetFailed = (err && err.message) ? err.message : String(err); }
          }, { k: theme.apply.key, v: theme.apply.value });
        }
        try { const page = await context.newPage(); return { context, page, boot: watchBoot(page) }; } catch (err) { await context.close().catch(() => {}); throw err; }
        };
        const { context, page, boot } = await openCell();
        try {
          await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
          const themeApplied = await applyTheme(page, theme.apply);
          // Theme-apply integrity (audit B-R1-H3, extended by the backlog-triage
          // fix for the localStorage-seed-throw case above): a bad selector OR a
          // swallowed localStorage.setItem must not become a silent no-op — a
          // not-actually-flipped theme fabricates parity evidence. Previously this
          // only pushed a cosmetic warning while the tainted capture still reached
          // `perState` unfiltered, indistinguishable from valid evidence to every
          // downstream tier. `false` is now treated exactly like a failed
          // navigation: the cell is EXCLUDED from `perState` and recorded in
          // `missingStates`, so the gate and the theme-pair tiers see it as
          // UNCAPTURED rather than as captured-but-wrong evidence slipping through.
          if (themeApplied === false) {
            const reason = `theme "${theme.name}" was not verifiably applied (apply target unmatched, or the `
              + 'localStorage seed threw) — capture excluded from scoring, not just warned about';
            warnings.push(`${stateLabel}: ${reason}`);
            missingStates.push({ device: device.name, theme: theme.name, reason });
          } else {
            // Declared `reach` surfaces (wine 380d6064 / c8a81b23) are captured one at a
            // time on a FRESH page after their steps ran, so one surface's opened UI
            // (a modal, a panel) never leaks into another's capture. Surfaces without
            // `reach` share the base group, captured exactly as before.
            const reachSurfaces = surfaces.filter((s) => (s.reach || []).length > 0);
            const groups = [{ list: surfaces.filter((s) => !(s.reach || []).length), reach: false, prefix: 'va-' },
              ...reachSurfaces.map((s, i) => ({ list: [s], reach: true, prefix: `va-r${i + 1}-` }))];
            const allNodes = [];
            let baseFullDomStats = null;
            let cellFailed = false;
            const cellSeen = []; // merged only if the whole cell is accepted
            for (let gi = 0; gi < groups.length; gi++) {
              const g = groups[gi];
              let cell = { context, page, boot };
              let res;
              try {
                if (gi > 0) {
                  // fresh CONTEXT for this reach surface (storage isolation)
                  cell = null;
                  cell = await openCell({ confineOrigin: true });
                  await cell.page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
                  if ((await applyTheme(cell.page, theme.apply)) === false) {
                    res = { ok: false, reason: `surface ${g.list[0].id}: theme could not be re-applied for its reach capture - surface marked unverified` };
                  }
                }
                res ||= await captureGroup(cell.page, cell.context, { group: g, theme, timeoutMs, settleMs, url, fullDom: g.reach ? false : fullDom, fullDomNodeBudget });
              } catch (err) {
                res = { ok: false, reason: `surface ${g.list[0]?.id ?? 'base'}: ${(err && err.message) ? String(err.message).split('\n')[0] : String(err)}` };
                if (!g.reach && !cell.boot.read().bootFailure) throw err;
              } finally {
                // Read on EVERY path: a reach step or settle that failed because a script did not load must say so.
                const seen = cell?.boot.read();
                for (const f of seen?.stylesheetFailures ?? []) stylesheetFailures.add(f);
                if (seen?.bootFailure) res = { ok: false, reason: seen.bootFailure, bootFailed: true };
                if (gi > 0 && cell) await cell.context.close().catch(() => {});
              }
              if (!res.ok) {
                warnings.push(`${stateLabel}: ${res.reason}`);
                if (g.reach && !res.bootFailed) { for (const s of g.list) unverifiable.add(s.id); continue; }
                missingStates.push({ device: device.name, theme: theme.name, reason: res.reason });
                cellFailed = true;
                break;
              }
              if (!g.reach && res.flip && res.flip.probe) flipProbes.push({ theme: theme.name, probe: res.flip.probe });
              // Capture honesty: a declared surface that never produced content is unverifiable.
              for (const s of g.list) {
                if (!res.capturedSurfaces.has(s.id)) unverifiable.add(s.id);
                else cellSeen.push([s.id, res.unrendered[s.id]]);
              }
              allNodes.push(...res.nodes);
              // each capture group carries ITS OWN upgrade state: a reach group is a different page state
              for (const n of res.nodes) n.undefinedElements = res.undefinedElements;
              if (!g.reach) baseFullDomStats = res.fullDomStats;
            }
            if (!cellFailed) {
              for (const [id, why] of cellSeen) {
                if (why) unrendered.set(id, [...(unrendered.get(id) || []), { state: stateLabel, why }]);
                else rendered.add(id);
              }
              // Finalize: compute stable node keys + provenance in Node context.
              const evidence = allNodes.map((n) => ({
                ...n,
                device: device.name,
                theme: theme.name,
                nodeKey: stableNodeKey(n.descriptor),
                matched: resolveMatched(n.declarations),
                provenance: n.scope === 'fullDom' ? undefined : n.provenance,
              }));
              perState.push({
                device: device.name, theme: theme.name, viewportWidth: device.viewport.width, nodes: evidence,
                // Per-state capture stats for the parity-delta's scope-aware coverage
                // (theme-safety v2 decision 4): present only when --full-dom ran.
                ...(baseFullDomStats ? { captureStats: { ...baseFullDomStats, device: device.name, theme: theme.name } } : {}),
              });
            }
          }
        } catch (err) {
          const reason = (err && err.message) ? err.message : String(err);
          warnings.push(`${stateLabel}: ${reason}`);
          missingStates.push({ device: device.name, theme: theme.name, reason });
        } finally {
          await context.close().catch(() => {});
        }
      }
      // Cross-theme probe: a flip that changed no sampled computed colour means the
      // captures are not a theme pair (empty/failed capture → unverified, never findings).
      const verdict = probesDiffer(flipProbes);
      if (!verdict.ok) {
        const badNames = new Set(verdict.badThemes);
        for (let i = perState.length - 1; i >= 0; i--) {
          const st = perState[i];
          if (st.device === device.name && badNames.has(st.theme)) {
            perState.splice(i, 1);
            missingStates.push({ device: device.name, theme: st.theme, reason: verdict.reason });
          }
        }
        warnings.push(`${device.name}: ${verdict.reason}`);
      }
    }
  } finally {
    await browser.close().catch(() => {});
  }

  // Hidden in SOME cells is legitimate (a theme- or device-conditional surface); hidden in all was never checked.
  for (const [id, cells] of unrendered) {
    const where = cells.map((c) => `${c.state} (${c.why})`).join(', ');
    if (rendered.has(id)) warnings.push(`surface ${id}: not rendered in ${where} - verified from the other captures only`);
    else { unverifiable.add(id); warnings.push(`surface ${id}: root matched but was not rendered in ${where} - unverifiable, never clean`); }
  }
  for (const f of stylesheetFailures) warnings.push(`failed to load: ${f}`);

  return { ok: true, perState, unverifiableSurfaces: [...unverifiable], warnings, missingStates, expectedStates: devices.length * effThemes.length, stylesheetFailures: [...stylesheetFailures] };
}

/**
 * Apply a theme via the discriminated apply protocol (media handled at context).
 * Uniform verification contract (audit B-R1-H3): returns `true` when the mutation
 * verifiably landed, `false` when the apply target matched NOTHING (a silent
 * no-op would fabricate parity evidence) OR when a `localStorage` mode's seed
 * threw (private-browsing / storage-quota-exceeded — backlog-triage fix; the
 * throw is otherwise invisible since it happens inside an addInitScript, before
 * this function ever runs), `null` when the mode is not verifiable at the
 * mutation point and the seed did NOT throw (media = context-level;
 * localStorage = app-interpreted).
 * @returns {Promise<boolean|null>}
 */
async function applyTheme(page, apply) {
  let applied = null;
  if (!apply || apply.mode === 'media') { /* media set on context */ }
  else if (apply.mode === 'class' && apply.value) {
    applied = await page.evaluate(({ target, value }) => {
      const el = document.querySelector(target);
      if (!el) return false;
      el.classList.add(value);
      return true;
    }, apply);
  } else if (apply.mode === 'attribute') {
    applied = await page.evaluate(({ target, attribute, value }) => {
      const el = document.querySelector(target);
      if (!el) return false;
      el.setAttribute(attribute, value);
      return true;
    }, apply);
  } else if (apply.mode === 'localStorage') {
    await page.reload({ waitUntil: 'domcontentloaded' }); // ensure app picks up the pre-seeded value
    // Surface a swallowed localStorage.setItem failure (the init script above
    // stamps `window.__vaLocalStorageSetFailed` when the seed throws) as
    // `applied:false` — the same taint the caller already treats as suspect
    // evidence for an unmatched selector, rather than letting it read as a
    // verified (non-null) apply when the theme was never actually seeded.
    const lsError = await page.evaluate(() => window.__vaLocalStorageSetFailed || null).catch(() => null);
    if (lsError) applied = false;
  }
  if (apply?.settleSelector) {
    await page.waitForSelector(apply.settleSelector, { timeout: 5000 }).catch(() => {});
  }
  // Re-assert the transition/animation freeze AT RUNTIME after the theme flip. The
  // addInitScript copy is appended at document-start (head === null → lands on
  // <html>) and does not survive to capture time, so the data-theme flip above
  // would otherwise be read mid-transition → the theme/contrast tiers capture the
  // FROM-theme value (fabricated theme_unmapped_token + contrast_failure). Setting
  // `transition:none` cancels any in-flight transition, snapping computed styles to
  // the settled value. Await fonts BEFORE forcing the reflow — a naive reflow races
  // web-font loading and fabricates theme_geometry_drift on text widths.
  await page.evaluate(async (css) => {
    if (!document.querySelector('style[data-va-freeze]')) {
      const s = document.createElement('style');
      s.setAttribute('data-va-freeze', '1');
      s.textContent = css;
      (document.head || document.documentElement).appendChild(s);
    }
    if (document.fonts && document.fonts.ready) { try { await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 3000))]); } catch { /* ignore */ } }
    void document.body.offsetWidth; // force synchronous style/layout recalc
  }, FREEZE_CSS);
  return applied;
}

/**
 * Re-apply a DOM flip after load, freeze transitions AFTER it, await fonts, force a
 * reflow, then read back (attribute/class live? + colour probe).
 */
async function reassertAndVerifyFlip(page, apply, surfaceSelectors) {
  await page.waitForLoadState('load', { timeout: 5000 }).catch(() => {});
  await page.evaluate(async ({ apply, css }) => {
    const el = apply.target ? document.querySelector(apply.target) : null;
    if (el && (apply.mode === 'attribute' || apply.mode === 'class')) { if (apply.mode === 'attribute') el.setAttribute(apply.attribute, apply.value); else el.classList.add(apply.value); }
    let st = document.querySelector('style[data-va-freeze]');
    if (!st) { st = document.createElement('style'); st.setAttribute('data-va-freeze', '1'); st.textContent = css; (document.head || document.documentElement).appendChild(st); }
    // Bounded: a font request that never settles must not hang the capture.
    if (document.fonts && document.fonts.ready) { try { await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 3000))]); } catch { /* ignore */ } }
    void document.body.offsetWidth;
  }, { apply, css: FREEZE_CSS });
  return readFlipState(page, apply, surfaceSelectors);
}

/**
 * Capture ONE surface group on the current page: (reach steps for a reach surface) →
 * flip re-assert + settle barrier → batched style read → determinism verdict → flip
 * re-read → CDP pseudo-state/provenance pass. Never throws on a capture-quality failure:
 * returns {ok:false, reason} so the caller degrades to unverified.
 */
async function captureGroup(page, context, { group, theme, url, timeoutMs, settleMs, fullDom, fullDomNodeBudget }) {
  const surfaces = group.list;
  const surfaceSels = surfaces.map((s) => s.selector);
  if (group.reach) {
    // Settle FIRST: a click before the app has booted its handlers is flaky by construction.
    const pre = await settleCapture(page, surfaceSels, { settleMs, timeoutMs });
    if (!pre.settled) return { ok: false, reason: `surface ${surfaces[0].id}: the page never settled before its reach steps ran${pre.missingStylesheets ? ` (stylesheet not applied: ${pre.missingStylesheets.join(', ')})` : ''} - surface marked unverified` };
    const r = await runReach(page, surfaces[0].reach, { url, timeoutMs });
    if (!r.ok) return { ok: false, reason: `surface ${surfaces[0].id}: reach step ${r.index + 1} (${r.step}) failed (${r.reason}) - surface marked unverified, never clean` };
  }
  let flip = null;
  let settle = null;
  const onSettled = async () => {
    flip = await reassertAndVerifyFlip(page, theme.apply, surfaceSels);
    settle = await settleCapture(page, surfaceSels, { settleMs, timeoutMs });
  };
  const { nodes, capturedSurfaces, fullDomStats } = await collectState(page, { surfaces, props: COLLECTED_PROPS, timeoutMs, fullDom, fullDomNodeBudget, onSettled, idPrefix: group.prefix });
  // Determinism gate (wine 1f91afb9): the page must have stopped moving before the style
  // read AND still be in the same state after it. Otherwise the capture is UNVERIFIED. The
  // upgrade state is read BEFORE the closing fingerprint, which counts `:not(:defined)` elements,
  // so a component registering in between fails the verdict instead of being recorded as upgraded.
  const undefinedElements = await readUndefinedElements(page).catch(() => null);
  if (!undefinedElements) return { ok: false, reason: 'could not read custom-element upgrade state - capture marked unverified' };
  const verdict = captureVerdict(settle, await sampleFingerprint(page, surfaceSels).catch(() => null));
  if (!verdict.ok) return { ok: false, reason: verdict.reason };
  // Re-read AFTER the style collection: the flip must still be live at capture time, and
  // the pin must not have given up on an app that keeps reverting it.
  if (isDomFlip(theme.apply)) flip = { ...(await readFlipState(page, theme.apply, surfaceSels)), probe: flip?.probe };
  if (flip && isDomFlip(theme.apply) && (!flip.live || flip.exhausted)) {
    return { ok: false, reason: `theme "${theme.name}" flip was ${flip.live ? 'repeatedly reverted by the app (pin gave up)' : 'reverted by the app and could not be re-asserted'} — capture marked unverified, no theme findings emitted from it` };
  }
  const unrendered = await page.evaluate(findUnrenderedSurfaces, surfaces.map(({ id, selector }) => ({ id, selector })));
  // CDP forcePseudoState per interactive node (bounded) + provenance for every contracted
  // node. fullDom nodes carry interactive:false/focusable:false and are skipped.
  await capturePseudoStates(context, page, nodes, surfaces);
  // Provenance honesty at the gate: a capture whose declarations mostly could not be read
  // (CDP down) cannot claim the token check ran, so it is unverified, not a warning-only pass.
  const judged = nodes.filter((n) => n.scope !== 'fullDom');
  const lost = judged.filter((n) => n.provenance === 'unavailable').length;
  if (judged.length > 0 && lost / judged.length > 0.5) return { ok: false, reason: `matched-declaration provenance unavailable for ${lost}/${judged.length} nodes (CDP) - token checks could not run, capture marked unverified` };
  return { ok: true, nodes, capturedSurfaces, unrendered, fullDomStats, flip, undefinedElements };
}

/**
 * Run a surface's declared `reach` steps (schema `SurfaceSchema.reach`). Bounded by the
 * extract timeout; `goto` is same-origin only. Returns {ok:true} or
 * {ok:false, index, step, reason} — a failing step is never swallowed.
 */
async function runReach(page, steps, { url, timeoutMs }) {
  // ONE budget for the whole sequence (not per step): slow-but-successful steps cannot stack up.
  const deadline = Date.now() + timeoutMs;
  for (let i = 0; i < steps.length; i++) {
    const st = steps[i];
    const timeout = Math.min(8000, deadline - Date.now());
    if (timeout <= 0) return { ok: false, index: i, step: st.do, reason: `reach budget of ${timeoutMs}ms exhausted` };
    try {
      if (st.do === 'click') await page.click(st.selector, { timeout });
      else if (st.do === 'type') await page.fill(st.selector, st.text, { timeout });
      else if (st.do === 'press') { if (st.selector) await page.press(st.selector, st.key, { timeout }); else await page.keyboard.press(st.key); }
      else if (st.do === 'waitFor') await page.waitForSelector(st.selector, { state: 'visible', timeout });
      else if (st.do === 'goto') {
        const origin = new URL(url).origin;
        const target = new URL(st.path, origin);
        if (target.origin !== origin) return { ok: false, index: i, step: st.do, reason: 'goto must stay on the audited origin' };
        await page.goto(target.href, { waitUntil: 'domcontentloaded', timeout });
      } else return { ok: false, index: i, step: String(st.do), reason: 'unknown step' };
      // Any step (a click that navigates, a redirecting goto) must still be on the audited origin.
      if (new URL(page.url()).origin !== new URL(url).origin) return { ok: false, index: i, step: st.do, reason: 'navigated off the audited origin' };
    } catch (err) {
      return { ok: false, index: i, step: st.do, reason: String((err && err.message) || err).split('\n')[0].slice(0, 160) };
    }
  }
  return { ok: true };
}

/**
 * In-page style/DOM fingerprint: element count plus, per element in the audited
 * subtrees (and html/body), the tag and the painted colour/size properties. Two equal
 * consecutive samples mean the DOM and the styles stopped moving.
 */
async function sampleFingerprint(page, surfaceSelectors) {
  return page.evaluate(({ sels, props }) => {
    // Audited surfaces FIRST, each with its own cap: a large page cannot starve them.
    const roots = [...sels.map((s) => document.querySelector(s)), document.body, document.documentElement].filter(Boolean);
    const seen = new Set();
    const parts = [];
    let total = 0;
    for (const r of roots) {
      let n = 0;
      // TreeWalker: nothing is materialised up front, and the cap bounds VISITS (already-seen
      // elements included), so overlapping roots cannot multiply the work.
      const walker = document.createTreeWalker(r, NodeFilter.SHOW_ELEMENT);
      for (let el = r; el; el = walker.nextNode()) {
        if (++n > 3000) break;
        if (seen.has(el)) continue;
        seen.add(el);
        const cs = getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        const own = [...el.childNodes].filter((c) => c.nodeType === 3).map((c) => c.data).join('');
        parts.push(el.tagName + '#' + el.id + '.' + el.getAttribute('class') + '@' + (el.getAttribute('data-visual-id') || '') + ':' + props.map((p) => cs.getPropertyValue(p)).join('|') + '/' + Math.round(rect.x) + ',' + Math.round(rect.y) + ',' + Math.round(rect.width) + 'x' + Math.round(rect.height) + '/' + own.trim().length);
      }
      total += n;
    }
    return `${total}#${[...new Set([...document.querySelectorAll(':not(:defined)')].map((e) => e.getAttribute('is') || e.localName))].sort().join(',')}#${parts.join(';')}`;
  }, { sels: surfaceSelectors, props: COLLECTED_PROPS });
}

/**
 * Custom-element tags in the document that are still NOT upgraded right now (`:not(:defined)`, which
 * unlike a hyphen test never matches native SVG/MathML names such as `font-face`). Document-wide:
 * an element outside an audited surface can still reflow it when it upgrades.
 * @returns {Promise<string[]>} sorted, de-duplicated
 */
async function readUndefinedElements(page) {
  return page.evaluate(() => [...new Set([...document.querySelectorAll(':not(:defined)')].map((e) => e.getAttribute('is') || e.localName))].sort());
}

/**
 * Settle barrier (wine 1f91afb9). Bounded: networkidle, every stylesheet link loaded or
 * errored, fonts ready, two animation frames, then poll the fingerprint until it is
 * stable. Returns {settled, fingerprint, samples}; never throws.
 */
async function settleCapture(page, surfaceSelectors, { settleMs, timeoutMs }) {
  const deadline = Date.now() + Math.min(settleMs, timeoutMs);
  try {
    await page.waitForLoadState('networkidle', { timeout: Math.min(2000, settleMs) }).catch(() => {});
    await page.evaluate(async ({ budget }) => {
      const within = (p) => Promise.race([p, new Promise((r) => setTimeout(r, budget))]);
      const real = () => [...document.querySelectorAll('link[rel~="stylesheet"]')].filter((l) => !l.disabled && !/\balternate\b/i.test(l.rel));
      await within(Promise.all(real().filter((l) => !l.sheet).map((l) => new Promise((r) => { l.addEventListener('load', r, { once: true }); l.addEventListener('error', r, { once: true }); }))));
      if (document.fonts && document.fonts.ready) { try { await within(document.fonts.ready); } catch { /* ignore */ } }
      // A custom element whose class is not defined yet renders as an empty inline box (0x0), and
      // its upgrade reflows the siblings around it; a lazily-loaded component that registers late
      // would be read un-upgraded and the fingerprint cannot tell (an idle page is stable). Wait,
      // bounded and document-wide (an element outside the audited surface can still move it), for
      // every `:not(:defined)` element, re-scanning because a registering parent can insert more
      // (upstream 7757c712; shadow roots are not traversed - documented residual). What is still undefined afterwards is recorded on every captured node
      // (`undefinedElements`) and theme parity refuses to compare geometry across a differing state.
      const until = Date.now() + budget / 2; // never starve the fingerprint barrier that follows
      const awaited = new Set(); // a name is awaited ONCE: whenDefined settles at once for a failed/mismatched element, which would otherwise spin this loop
      while (Date.now() < until) {
        const fresh = [...new Set([...document.querySelectorAll(':not(:defined)')].map((e) => e.getAttribute('is') || e.localName))].filter((n) => !awaited.has(n));
        if (!fresh.length) break;
        for (const n of fresh) awaited.add(n);
        await Promise.race([Promise.all(fresh.map((n) => customElements.whenDefined(n).catch(() => {}))), new Promise((r) => setTimeout(r, Math.max(0, until - Date.now())))]);
        await new Promise((r) => setTimeout(r, 0)); // let a registering parent insert its children before the re-scan
      }
      await within(new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      void document.body.offsetWidth;
      // A sheet that is STILL missing (slower than the budget, or a 404) means the audit would
      // read UA-default styles: the capture is not trustworthy, whatever the fingerprint says.
      return real().filter((l) => !l.sheet).map((l) => l.href || '(inline link)');
    }, { budget: Math.max(500, deadline - Date.now()) }).then((missing) => {
      if (missing.length) throw Object.assign(new Error('stylesheet not applied'), { missing });
    });
    const tracker = createSettleTracker();
    while (true) {
      const fp = await sampleFingerprint(page, surfaceSelectors);
      if (tracker.push(fp, Date.now())) return { settled: true, fingerprint: tracker.last, samples: tracker.samples };
      if (Date.now() >= deadline) return { settled: false, fingerprint: tracker.last, samples: tracker.samples };
      await page.waitForTimeout(SAMPLE_INTERVAL_MS);
    }
  } catch (err) {
    return { settled: false, fingerprint: null, samples: 0, ...(err && err.missing ? { missingStylesheets: err.missing } : {}) };
  }
}

/**
 * Batched in-browser collection: tag audited nodes, gather computed styles, rects,
 * scroll metrics, structural descriptors, and the background-stack ancestor walk.
 */
async function collectState(page, { surfaces, props, timeoutMs, fullDom = false, fullDomNodeBudget = 4000, onSettled = null, idPrefix = 'va-' }) {
  // Wait for content presence per surface (not just container mount — G2-1).
  for (const s of surfaces) {
    await page.waitForFunction(
      (sel) => { const el = document.querySelector(sel); return !!el && el.childElementCount > 0; },
      s.selector,
      { timeout: Math.min(timeoutMs, 8000) },
    ).catch(() => { /* unverifiable surface — handled by capturedSurfaces */ });
  }

  // Late app boot may have reverted a DOM flip while we waited for content: re-assert,
  // freeze AFTER the flip, await fonts, then read the flip back — all before any style read.
  if (onSettled) await onSettled();

  const raw = await page.evaluate(({ surfaces, props, fullDom, fullDomNodeBudget, idPrefix }) => {
    const UNRESOLVABLE = 'unresolvable';
    let instanceCounter = 0;
    const out = [];
    const captured = [];
    // Theme-safety v2: every element the contracted loop captures is tracked in
    // an in-closure WeakSet — the full-DOM walk dedups against it WITHOUT
    // reading/writing any page attribute (plan decision 5: no page mutation
    // beyond the pre-existing data-va-instance tagging).
    const capturedEls = new WeakSet();

    const toRgbaNorm = (c) => {
      const m = String(c).match(/rgba?\(([^)]+)\)/);
      if (!m) return c;
      const p = m[1].split(/[,/\s]+/).filter(Boolean);
      const [r, g, b] = p.slice(0, 3).map((x) => Math.round(parseFloat(x)));
      const a = p.length >= 4 ? parseFloat(p[3]) : 1;
      return a >= 1 ? `${r},${g},${b}` : `${r},${g},${b},${a}`;
    };

    const bgStack = (el) => {
      const stack = [];
      let cur = el;
      let hops = 0;
      while (cur && hops++ < 50) {
        const cs = getComputedStyle(cur);
        if (cs.backgroundImage && cs.backgroundImage !== 'none') { stack.push(UNRESOLVABLE); break; }
        const bg = toRgbaNorm(cs.backgroundColor);
        if (bg && bg !== '0,0,0,0') { stack.push(bg); if (!bg.includes(',0,0,0,0')) break; }
        else stack.push('0,0,0,0');
        cur = cur.parentElement;
      }
      return stack;
    };

    const ancestorPath = (el, rootEl) => {
      const chain = [];
      let cur = el;
      let hops = 0;
      while (cur && cur !== rootEl.parentElement && hops++ < 32) {
        const parent = cur.parentElement;
        let nth = 1;
        if (parent) {
          let sib = cur;
          while ((sib = sib.previousElementSibling)) if (sib.tagName === cur.tagName) nth++;
        }
        chain.unshift({ tag: cur.tagName.toLowerCase(), nthOfType: nth, role: cur.getAttribute('role') || null });
        if (cur === rootEl) break;
        cur = parent;
      }
      return chain;
    };

    // Opacity is not inherited: a leaf inside an opacity:0 wrapper reports 1 itself.
    const effectiveOpacity = (el) => {
      let o = 1;
      for (let a = el, h = 0; a && h++ < 64; a = a.parentElement) o *= parseFloat(getComputedStyle(a).opacity);
      return Number.isFinite(o) ? o : 1;
    };

    // Fully outside an ancestor's overflow-clipping box means never painted.
    const isClipped = (el, r) => {
      let a = el.parentElement;
      let h = 0;
      while (a && h++ < 32) {
        const o = getComputedStyle(a);
        const ar = a.getBoundingClientRect();
        // Per axis: only an axis that actually clips can hide the box.
        if (/(hidden|clip|auto|scroll)/.test(o.overflowX) && (r.right <= ar.left || r.left >= ar.right)) return true;
        if (/(hidden|clip|auto|scroll)/.test(o.overflowY) && (r.bottom <= ar.top || r.top >= ar.bottom)) return true;
        a = a.parentElement;
      }
      return false;
    };

    // Ancestor clip box: intersection of the padding boxes of every ancestor that
    // CLIPS (overflow hidden|clip) on an axis. auto|scroll axes are scrollable —
    // content stays reachable, so they are not a clip. Ancestors ABOVE the
    // contracted root are walked on purpose: a clipping modal body is usually not
    // in the captured subtree, so an element wider than it has sw === cw itself.
    // position:fixed escapes every ancestor clip; position:absolute is clipped only
    // from its containing block upward. Pure evidence — layout-physics decides.
    const describeEl = (a) => `${a.tagName.toLowerCase()}${a.id ? `#${a.id}` : ''}${a.classList.length ? `.${a.classList[0]}` : ''}`;
    const clipBoxOf = (el, cs) => {
      if (cs.position === 'fixed') return null;
      let escaping = cs.position === 'absolute';
      let left = null; let right = null; let top = null; let bottom = null;
      const owner = {};
      for (let a = el.parentElement, h = 0; a && h++ < 64; a = a.parentElement) {
        if (a === document.body || a === document.documentElement) break; // viewport propagation: layout_overflow's domain
        const o = getComputedStyle(a);
        if (escaping) {
          if (o.position === 'static' && o.transform === 'none') continue; // not the containing block yet
          escaping = false;
        }
        const ar = a.getBoundingClientRect();
        if (/(hidden|clip)/.test(o.overflowX)) {
          const l = ar.left + a.clientLeft; const r = l + a.clientWidth;
          if (left === null || l > left) { left = l; owner.left = describeEl(a); }
          if (right === null || r < right) { right = r; owner.right = describeEl(a); }
        }
        if (/(hidden|clip)/.test(o.overflowY)) {
          const t = ar.top + a.clientTop; const b = t + a.clientHeight;
          if (top === null || t > top) { top = t; owner.top = describeEl(a); }
          if (bottom === null || b < bottom) { bottom = b; owner.bottom = describeEl(a); }
        }
      }
      if (left === null && right === null && top === null && bottom === null) return null;
      return { left, right, top, bottom, owner };
    };

    const FOCUSABLE = new Set(['A', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'SUMMARY']);
    const isInteractive = (el) => FOCUSABLE.has(el.tagName) || ['button', 'link', 'tab', 'menuitem', 'checkbox', 'radio', 'switch'].includes(el.getAttribute('role')) || el.hasAttribute('onclick');
    const isFocusable = (el) => {
      if (el.getAttribute('aria-disabled') === 'true' || el.hasAttribute('disabled')) return false;
      const ti = el.getAttribute('tabindex');
      if (ti != null && parseInt(ti, 10) >= 0) return true;
      return (el.tagName === 'A' ? el.hasAttribute('href') : FOCUSABLE.has(el.tagName));
    };

    for (const surface of surfaces) {
      const root = document.querySelector(surface.selector);
      if (!root || root.childElementCount === 0) continue;
      captured.push(surface.id);
      const excl = (surface.excludeSelectors || []);
      const allowOverlap = (surface.allowOverlapWith || []);
      // The stacking LAYER this surface lives in is often set by an ancestor ABOVE
      // the contracted root (a fixed/absolute overlay like `#auth-screen`), which is
      // outside the captured subtree — the overlap guard can't see it from the nodes
      // alone. Walk the root's ancestors once and tag the whole surface so layout-
      // physics treats overlay-vs-page overlap as intentional (shakedown pass-3 #1).
      let surfaceLayer = null;
      let anc = root.parentElement;
      let aHops = 0;
      while (anc && aHops++ < 50) {
        const ap = getComputedStyle(anc).position;
        if (ap === 'fixed' || ap === 'absolute') { surfaceLayer = anc.id ? `ovl:#${anc.id}` : `ovl:${surface.id}`; break; }
        anc = anc.parentElement;
      }
      const all = [root, ...root.querySelectorAll('*')];
      const budget = surface.nodeBudget || 400;
      let count = 0;
      for (const el of all) {
        if (count >= budget) { out.push({ __budgetExceeded: surface.id }); break; }
        if (excl.some((sel) => el.closest(sel))) continue;
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') {
          // still emit a minimal record for theme-conditional detection
        }
        const rect = el.getBoundingClientRect();
        const id = `${idPrefix}${++instanceCounter}`;
        el.setAttribute('data-va-instance', id);
        capturedEls.add(el);
        const computed = {};
        for (const p of props) computed[p] = cs.getPropertyValue(p);
        const parentEl = el.parentElement;
        out.push({
          surfaceId: surface.id,
          surfaceLayer,
          auditInstanceId: id,
          parentInstanceId: parentEl?.getAttribute('data-va-instance') || null,
          depth: ancestorPath(el, root).length,
          displayed: cs.display !== 'none' && cs.visibility !== 'hidden' && rect.width >= 0,
          tag: el.tagName.toLowerCase(),
          role: el.getAttribute('role') || null,
          inputType: el.tagName === 'INPUT' ? (el.getAttribute('type') || 'text').toLowerCase() : null,
          hasText: !!(el.textContent && el.textContent.trim()) && el.children.length === 0,
          // overlap guards: declared-invisible text is exempt from text-overlap checks
          ariaHidden: !!el.closest('[aria-hidden="true"]'),
          clipped: isClipped(el, rect),
          clipBox: clipBoxOf(el, cs),
          effectiveOpacity: effectiveOpacity(el),
          // theme-safety: color-dependent content signal for the finding snippet
          // (form controls paint value/placeholder/option text even when empty).
          textSnippet: String(el.value || el.placeholder || (el.selectedOptions && el.selectedOptions[0] && el.selectedOptions[0].text) || el.textContent || '').trim().slice(0, 60),
          rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
          scroll: { scrollWidth: el.scrollWidth, clientWidth: el.clientWidth },
          computed,
          backgroundStack: bgStack(el),
          interactive: isInteractive(el),
          focusable: isFocusable(el),
          disabled: el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true',
          overlapAllowed: allowOverlap.some((sel) => el.matches(sel)),
          isImage: el.tagName === 'IMG',
          naturalWidth: el.naturalWidth || 0,
          naturalHeight: el.naturalHeight || 0,
          descriptor: {
            tag: el.tagName.toLowerCase(),
            role: el.getAttribute('role') || null,
            dataVisualId: el.getAttribute('data-visual-id') || null,
            ancestorPath: ancestorPath(el, root),
          },
          declarations: [], // populated by CDP pass for nodes that need provenance
        });
        count++;
      }
    }
    // ── Theme-safety v2: opt-in full-DOM sweep (plan decisions 5 + 7) ──
    // Bounded incremental TreeWalker — NOT querySelectorAll('*'), which would
    // materialize the whole NodeList before any budget applies. acceptNode
    // returns FILTER_REJECT for contracted-captured elements so an entire
    // contracted subtree is pruned whole (Gemini-r2-M2). The budget bounds
    // EMITTED text candidates, not raw visits — empty layout wrappers must not
    // eat the budget before real content (arm-eval ffc02eec); a hard visited
    // ceiling (budget × 25) still bounds pathological pages.
    let fullDomStats = null;
    if (fullDom) {
      const stats = { fullDomRequested: true, visitedElements: 0, skippedAlreadyContracted: 0, displayedTextCandidatesAfterSkip: 0, emitted: 0, truncated: false };
      const visitCeiling = fullDomNodeBudget * 25;
      // Full documentElement-rooted chain: `livePath` (un-truncated join identity)
      // and `descriptor.ancestorPath` (feeds stableNodeKey so finding dedup keys
      // stay distinct across different elements — an empty path would collapse
      // every same-tag fullDom finding into one).
      const chainOf = (el) => {
        const chain = [];
        let cur = el;
        while (cur && cur.nodeType === 1) {
          let nth = 1;
          let sib = cur;
          while ((sib = sib.previousElementSibling)) if (sib.tagName === cur.tagName) nth++;
          chain.unshift({ tag: cur.tagName.toLowerCase(), nthOfType: nth, role: (cur.getAttribute && cur.getAttribute('role')) || null });
          cur = cur.parentElement;
        }
        return chain;
      };
      const livePathOf = (chain) => chain.map((s) => `${s.tag}${s.role ? `[${s.role.toLowerCase()}]` : ''}:${s.nthOfType}`).join('>');
      const walker = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_ELEMENT, {
        acceptNode(el) {
          stats.visitedElements++;
          if (capturedEls.has(el)) { stats.skippedAlreadyContracted++; return NodeFilter.FILTER_REJECT; } // prune subtree whole
          return NodeFilter.FILTER_ACCEPT;
        },
      });
      let el;
      while ((el = walker.nextNode())) {
        if (stats.emitted >= fullDomNodeBudget || stats.visitedElements >= visitCeiling) { stats.truncated = true; break; }
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') continue;
        const isLeafText = !!(el.textContent && el.textContent.trim()) && el.children.length === 0;
        if (!isLeafText) continue; // the delta assesses text-bearing leaves only — don't spend budget on wrappers
        stats.displayedTextCandidatesAfterSkip++;
        const computed = {};
        for (const p of props) computed[p] = cs.getPropertyValue(p);
        const chain = chainOf(el);
        out.push({
          scope: 'fullDom', // stamped at SOURCE for fullDom nodes (contracted stay untagged — assembly normalizer defaults them)
          surfaceId: null,
          surfaceLayer: null,
          livePath: livePathOf(chain),
          tag: el.tagName.toLowerCase(),
          role: el.getAttribute('role') || null,
          displayed: true,
          hasText: true,
          textSnippet: String(el.textContent || '').trim().slice(0, 60),
          computed,
          backgroundStack: bgStack(el),
          interactive: false, // never enters the CDP pseudo-state pass
          focusable: false,
          disabled: false,
          isImage: false,
          descriptor: { tag: el.tagName.toLowerCase(), role: el.getAttribute('role') || null, dataVisualId: el.getAttribute('data-visual-id') || null, ancestorPath: chain },
          declarations: [],
        });
        stats.emitted++;
      }
      fullDomStats = stats;
    }

    return { out, captured, fullDomStats };
  }, { surfaces, props, fullDom, fullDomNodeBudget, idPrefix });

  const budgetHits = raw.out.filter((n) => n.__budgetExceeded);
  const nodes = raw.out.filter((n) => !n.__budgetExceeded);
  for (const b of budgetHits) nodes.push({ __warning: `surface ${b.__budgetExceeded}: nodeBudget exceeded — some nodes unverified_due_to_budget` });
  return { nodes: nodes.filter((n) => !n.__warning), capturedSurfaces: new Set(raw.captured), fullDomStats: raw.fullDomStats };
}

/**
 * CDP pass over the captured nodes: (1) forcePseudoState per interactive node
 * (bounded by interactiveBudget) to read EFFECTIVE :hover/:focus styles, and (2) the
 * matched declarations (provenance) for EVERY contracted node. wine 50ad0f9a: the
 * declarations used to be collected only inside the interactive branch, so a tokened
 * colour on a div/span had no provenance and gated as `theme_unmapped_token`. Every
 * contracted node now carries `provenance: 'collected' | 'unavailable'`; the parity tier
 * never emits an unmapped-token finding for an `unavailable` node (unverified, not a
 * false literal).
 */
async function capturePseudoStates(context, page, nodes, surfaces) {
  const contracted = nodes.filter((n) => n.scope !== 'fullDom');
  for (const n of contracted) n.provenance = 'unavailable';
  let cdp;
  try {
    cdp = await context.newCDPSession(page);
    await cdp.send('DOM.enable');
    await cdp.send('CSS.enable');
  } catch { return; /* CDP unavailable → signifier tier + provenance degrade to unverified */ }

  const budgetById = new Map(surfaces.map((s) => [s.id, s.interactiveBudget || 120]));
  const remaining = new Map();
  try {
    // Document root only: DOM.querySelector resolves by selector without serialising the whole tree.
    const { root } = await cdp.send('DOM.getDocument', { depth: 0 });
    for (const node of contracted) {
      try {
        const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: `[data-va-instance="${node.auditInstanceId}"]` });
        if (!nodeId) continue;
        const wantsPseudo = node.interactive || node.focusable || node.disabled;
        const left = remaining.get(node.surfaceId) ?? budgetById.get(node.surfaceId) ?? 120;
        if (wantsPseudo && left > 0) {
          remaining.set(node.surfaceId, left - 1);
          node.pseudo = {};
          try {
            for (const [state, pseudo] of [['hover', ['hover']], ['focus', ['focus']], ['focusVisible', ['focus', 'focus-visible']]]) {
              await cdp.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: pseudo });
              node.pseudo[state] = await readComputed(page, node.auditInstanceId);
            }
          } finally {
            // Always release the forced state: a failed read must not leave this node
            // hovered/focused while later nodes' styles and declarations are collected.
            await cdp.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: [] }).catch(() => {});
          }
        }
        // Matched declarations for provenance (winning-declaration resolution).
        const decls = await collectDeclarations(cdp, nodeId);
        if (decls) { node.declarations = decls; node.provenance = 'collected'; }
      } catch { /* per-node failure → pseudo unset / provenance stays 'unavailable' (degrades, never crashes) */ }
    }
  } finally {
    await cdp.detach().catch(() => {});
  }
}

async function readComputed(page, instanceId) {
  return page.evaluate(({ id, props }) => {
    const el = document.querySelector(`[data-va-instance="${id}"]`);
    if (!el) return {};
    const cs = getComputedStyle(el);
    const o = {};
    for (const p of props) o[p] = cs.getPropertyValue(p);
    return o;
  }, { id: instanceId, props: ['outline-style', 'outline-width', 'outline-color', 'box-shadow', 'border-top-color', 'border-top-width', 'background-color', 'color', 'opacity', 'transform', 'text-decoration-line'] });
}

/** A CDP property the browser applied: a rejected or disabled one never wins the cascade. */
function paints(d) {
  return Boolean(d.name) && d.value != null && d.parsedOk !== false && !d.disabled;
}

/**
 * Rank of a rule's cascade layer, from Chromium's own layer tree (unlayered rules
 * rank highest). Asked only when a matched rule is layered, so most nodes cost nothing.
 */
async function collectLayerOrder(cdp, nodeId, matchedCSSRules) {
  if (!matchedCSSRules.some((m) => m.rule?.layers?.length)) return () => 0;
  const { rootLayer } = await cdp.send('CSS.getLayersForNode', { nodeId });
  const order = new Map();
  const walk = (layer, names) => {
    order.set(JSON.stringify(names), layer.order);
    for (const sub of layer.subLayers || []) walk(sub, [...names, sub.name]);
  };
  walk(rootLayer, []);
  return (rule) => order.get(JSON.stringify((rule?.layers || []).map((l) => l.text))) ?? 0;
}

/** Flatten CDP matched rules into RawDeclaration[] for provenance-resolver. */
async function collectDeclarations(cdp, nodeId) {
  try {
    const { matchedCSSRules = [], inlineStyle } = await cdp.send('CSS.getMatchedStylesForNode', { nodeId });
    const decls = [];
    const layerOrderOf = await collectLayerOrder(cdp, nodeId, matchedCSSRules);
    matchedCSSRules.forEach((entry, order) => {
      const rule = entry.rule;
      const origin = normalizeCdpOrigin(rule?.origin);
      if (origin === null) return; // `inspector` origin → ignore (never present headless)
      const spec = entry.matchingSelectors?.length ? selectorSpecificity(rule?.selectorList?.selectors, entry.matchingSelectors) : [0, 0, 0];
      for (const d of rule?.style?.cssProperties || []) {
        if (!paints(d)) continue;
        decls.push({ property: d.name.toLowerCase(), value: d.value, important: !!d.important, specificity: spec, sourceOrder: order, layerOrder: layerOrderOf(rule), origin });
      }
    });
    for (const d of inlineStyle?.cssProperties || []) {
      if (!paints(d)) continue;
      decls.push({ property: d.name.toLowerCase(), value: d.value, important: !!d.important, specificity: [1, 0, 0], sourceOrder: matchedCSSRules.length + 1, layerOrder: 0, origin: 'author', inline: true });
    }
    return decls;
  } catch { return []; }
}

/** CDP `CSS.RuleMatch.origin` → our normalized origin (theme-safety plan decision 9):
 *  user-agent → user-agent; regular/injected(+inline) → author; inspector → ignore. */
function normalizeCdpOrigin(o) {
  if (o === 'user-agent') return 'user-agent';
  if (o === 'inspector') return null;
  return 'author'; // regular | injected | undefined
}

/** Rough specificity from the matched selector text (a/b/c counts). */
function selectorSpecificity(selectors, matchingIdx) {
  const sel = selectors?.[matchingIdx[0]]?.text || '';
  const ids = (sel.match(/#[\w-]+/g) || []).length;
  const classes = (sel.match(/[.:[][\w-]+/g) || []).length;
  const types = (sel.match(/(^|[\s>+~])[a-z][\w-]*/gi) || []).length;
  return [ids, classes, types];
}

function resolveMatched(declarations) {
  if (!Array.isArray(declarations) || !declarations.length) return {};
  const matched = {};
  for (const p of ['color', 'background-color', 'border-top-color']) {
    const prov = resolveProvenance(declarations, p);
    if (prov) matched[p] = prov;
  }
  return matched;
}
