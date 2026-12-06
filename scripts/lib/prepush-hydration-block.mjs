/**
 * @fileoverview The managed consumer pre-push hook's hydration step (hook v20; upstream report 26d0993a), kept as its own module so
 * `install-prepush-hook.mjs` (one line from the 1000-line size ratchet) only interpolates it.
 *
 * Runs BEFORE the audit and `.githooks/pre-push.local`: a push from an unhydrated linked worktree otherwise fails minutes into the
 * consumer's gate for environment reasons. The probe is `worktree-hydration-check.mjs`, run by PATH, with `--root` = the worktree being
 * pushed from (the hook's cwd), never the checkout the probe happens to live in.
 *
 * Where the probe comes from, in order: the synced tree of any worktree git lists, main checkout first, then the source checkout, then this worktree's own (never first: it is the tree being judged, and a stale one holds a probe that predates the staleness check; a fresh worktree's own
 * `scripts/.claude-skills/` is empty - the condition being detected), then `$CLAUDE_AUDIT_LOOP_DIR/scripts`. None found: a consumer worktree whose own synced tree is EMPTY is refused on that evidence alone (`npm run skills:hydrate`); otherwise said on stderr and the
 * push goes on (nothing here can judge it). Found but it did not answer 0 or the not-hydrated code: REFUSED - a probe that could not run is not a pass.
 * @module scripts/lib/prepush-hydration-block
 */
import { LAYOUT_CONSTANTS } from './sync-path-map.mjs';

export const HYDRATION_CHECK_CLI = 'worktree-hydration-check.mjs';
/** Distinct from 1, which node itself uses for an uncaught exception or a module-load failure: only a COMPLETED negative assessment exits this. */
export const HYDRATION_NOT_HYDRATED_EXIT = 7;

/** POSIX sh, spliced into the hook body inside a JS template literal (so `$` is literal here). */
export const HYDRATION_BLOCK = `
# ── Hydration (v20, upstream report 26d0993a): is the worktree being pushed from usable at all? ──────────────────────────────────────
# A fresh linked worktree has no node_modules, an empty ${LAYOUT_CONSTANTS.CONSUMER_TOOLING_DIR}/ and none of the consumer's generated inputs
# (.worktree-required-inputs.json), so the gate failed minutes in for ENVIRONMENT reasons. Judged on THIS worktree (cwd), before the audit and
# before .githooks/pre-push.local. The probe is found by path: a listed worktree's (main first), else the source checkout's, else this tree's.
HYDRATION_ROOT="$(pwd -W 2>/dev/null || pwd)"
# Looked at in order: every worktree git lists (the main checkout is its first entry, and the freshest copy), then the source checkout, then this worktree's own (git's own answer, never a path derived from the git dir). A --separate-git-dir repo makes git list its git dir as the main entry: its probe then comes from another worktree or the source.
HYDRATION_CLI=""
# -z: NUL-delimited, so a path with a quote or a non-ASCII character arrives raw, never C-quoted (git 2.36+; an older git lists nothing here and the source checkout is tried).
HYDRATION_WTS="$(git worktree list --porcelain -z 2>/dev/null | tr '\\0' '\\n' | sed -n 's/^worktree //p')"
while [ -z "$HYDRATION_CLI" ] && IFS= read -r hydration_wt; do
  # Never the worktree being judged: its copy is tried last (below). -ef compares the files themselves, so two spellings of one path agree.
  if [ "$hydration_wt" = "$HYDRATION_ROOT" ] || [ "$hydration_wt" -ef "$HYDRATION_ROOT" ] 2>/dev/null; then continue; fi
  [ -f "$hydration_wt/${LAYOUT_CONSTANTS.CONSUMER_TOOLING_DIR}/${HYDRATION_CHECK_CLI}" ] && HYDRATION_CLI="$hydration_wt/${LAYOUT_CONSTANTS.CONSUMER_TOOLING_DIR}/${HYDRATION_CHECK_CLI}"
done <<HYDRATION_WTS_EOF
$HYDRATION_WTS
HYDRATION_WTS_EOF
[ -z "$HYDRATION_CLI" ] && [ -f "$CLAUDE_AUDIT_LOOP_DIR/scripts/${HYDRATION_CHECK_CLI}" ] && HYDRATION_CLI="$CLAUDE_AUDIT_LOOP_DIR/scripts/${HYDRATION_CHECK_CLI}"
# Last resort, and never first: the worktree's OWN copy is the very tree being judged, and a stale one holds a probe that predates the staleness check.
[ -z "$HYDRATION_CLI" ] && [ -f "$HYDRATION_ROOT/${LAYOUT_CONSTANTS.CONSUMER_TOOLING_DIR}/${HYDRATION_CHECK_CLI}" ] && HYDRATION_CLI="$HYDRATION_ROOT/${LAYOUT_CONSTANTS.CONSUMER_TOOLING_DIR}/${HYDRATION_CHECK_CLI}"
if [ -n "$HYDRATION_CLI" ]; then
  prepush_trail "hydration check via $HYDRATION_CLI"
  node "$HYDRATION_CLI" --root "$HYDRATION_ROOT" >&2 </dev/null
  HYDRATION_RC=$?
  if [ "$HYDRATION_RC" -eq ${HYDRATION_NOT_HYDRATED_EXIT} ]; then exit 1; fi   # a DIAGNOSED refusal: the probe has already printed NOT RUN and the remedies
  if [ "$HYDRATION_RC" -ne 0 ]; then
    echo "✗  [prepush-hook] pre-push NOT RUN - the hydration probe could not run (exit $HYDRATION_RC): $HYDRATION_CLI - push BLOCKED (a probe that did not answer is not a pass)." >&2
    exit 1
  fi
elif [ -f "$HYDRATION_ROOT/${LAYOUT_CONSTANTS.HYDRATE_BOOTSTRAP_DEST}" ] && [ -z "$(ls -A "$HYDRATION_ROOT/${LAYOUT_CONSTANTS.CONSUMER_TOOLING_DIR}" 2>/dev/null | grep -v '^[.]' | head -n 1)" ]; then
  # No probe anywhere AND this consumer worktree's own synced tree is empty: that IS the unhydrated state, so it is refused on its own evidence
  # (whatever git version, path spelling or repo layout hid the probes elsewhere) - a gap in discovery never reads as a pass.
  echo "✗  [prepush-hook] pre-push NOT RUN - this worktree is not hydrated (environment, not your diff): $HYDRATION_ROOT" >&2
  echo "     - ${LAYOUT_CONSTANTS.CONSUMER_TOOLING_DIR}/ is missing or empty" >&2
  echo "   Fix, then push again (no gate was started, nothing was verified):" >&2
  echo "     npm run skills:hydrate" >&2
  exit 1
else
  echo "[prepush-hook] ▸ hydration check skipped: no ${HYDRATION_CHECK_CLI} found (sync this repo, then npm run skills:hydrate)" >&2
fi
`;
