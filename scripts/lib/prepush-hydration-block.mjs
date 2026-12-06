/**
 * @fileoverview The managed consumer pre-push hook's hydration step (hook v20; upstream report 26d0993a), kept as its own module so
 * `install-prepush-hook.mjs` (one line from the 1000-line size ratchet) only interpolates it.
 *
 * Runs BEFORE the audit and `.githooks/pre-push.local`: a push from an unhydrated linked worktree otherwise fails minutes into the
 * consumer's gate for environment reasons. The probe is `worktree-hydration-check.mjs`, run by PATH, with `--root` = the worktree being
 * pushed from (the hook's cwd), never the checkout the probe happens to live in.
 *
 * Where the probe comes from, in order: this worktree's synced tree, the MAIN checkout's synced tree (a fresh worktree's own
 * `scripts/.claude-skills/` is empty - the condition being detected), then `$CLAUDE_AUDIT_LOOP_DIR/scripts`. None found: said on stderr, the
 * push goes on (nothing here can judge it). Found but it did not answer 0 or 1: REFUSED - a probe that could not run is not a pass.
 * @module scripts/lib/prepush-hydration-block
 */
import { LAYOUT_CONSTANTS } from './sync-path-map.mjs';

export const HYDRATION_CHECK_CLI = 'worktree-hydration-check.mjs';

/** POSIX sh, spliced into the hook body inside a JS template literal (so `$` is literal here). */
export const HYDRATION_BLOCK = `
# ── Hydration (v20, upstream report 26d0993a): is the worktree being pushed from usable at all? ──────────────────────────────────────
# A fresh linked worktree has no node_modules, an empty ${LAYOUT_CONSTANTS.CONSUMER_TOOLING_DIR}/ and none of the consumer's generated inputs
# (.worktree-required-inputs.json), so the gate failed minutes in for ENVIRONMENT reasons. Judged on THIS worktree (cwd), before the audit and
# before .githooks/pre-push.local. The probe is found by path: this tree, else the main checkout's, else the source checkout's.
HYDRATION_ROOT="$(pwd -W 2>/dev/null || pwd)"
HYDRATION_CLI=""
HYDRATION_MAIN="$(cd "$(git rev-parse --git-common-dir 2>/dev/null)/.." 2>/dev/null && { pwd -W 2>/dev/null || pwd; })"
for hydration_cand in "$HYDRATION_ROOT/${LAYOUT_CONSTANTS.CONSUMER_TOOLING_DIR}/${HYDRATION_CHECK_CLI}" "$HYDRATION_MAIN/${LAYOUT_CONSTANTS.CONSUMER_TOOLING_DIR}/${HYDRATION_CHECK_CLI}" "$CLAUDE_AUDIT_LOOP_DIR/scripts/${HYDRATION_CHECK_CLI}"; do
  [ -f "$hydration_cand" ] && { HYDRATION_CLI="$hydration_cand"; break; }
done
if [ -n "$HYDRATION_CLI" ]; then
  prepush_trail "hydration check via $HYDRATION_CLI"
  node "$HYDRATION_CLI" --root "$HYDRATION_ROOT" >&2 </dev/null
  HYDRATION_RC=$?
  if [ "$HYDRATION_RC" -eq 1 ]; then exit 1; fi
  if [ "$HYDRATION_RC" -ne 0 ]; then
    echo "✗  [prepush-hook] pre-push NOT RUN - the hydration probe could not run (exit $HYDRATION_RC): $HYDRATION_CLI - push BLOCKED (a probe that did not answer is not a pass)." >&2
    exit 1
  fi
else
  echo "[prepush-hook] ▸ hydration check skipped: no ${HYDRATION_CHECK_CLI} found (sync this repo, then npm run skills:hydrate)" >&2
fi
`;
