# Affected-only pre-push tests (`prepush-affected-tests.mjs`)

**What it is.** A synced CLI (`scripts/.claude-skills/prepush-affected-tests.mjs` in a consumer) that a consumer's
`.githooks/pre-push.local` calls instead of its full unit suite, when the repo's REQUIRED CI check runs the full suite
on the same host. It runs lint, then only the tests vitest's own module graph says the push affects
(`vitest list --changed <push base>`), and leaves the full suite to the required check. Plan and audit trail:
[docs/plans/prepush-affected-tests.md](../plans/prepush-affected-tests.md). Adoption:
[consumer-adoption.md](../runbooks/consumer-adoption.md) §Adopting affected-only pre-push tests.

**Declared, never guessed.** `.audit-loop/prepush-tests.json` (consumer-owned, committed):

| Key | Default | Meaning |
|---|---|---|
| `version` | required | `1` |
| `ciSameHost` | required | `true` is the declaration that a required CI check runs the full suite on this host; `false` = always full |
| `runner` | `vitest` | the only supported runner; anything else is exit 2 |
| `filters` | `[]` | vitest filters of the unit suite; the full run is `vitest run <vitestArgs> <filters>` |
| `vitestArgs` | `[]` | flags every invocation gets (`--config`, `--project`); CLI-owned flags (`--changed`, `--reporter`, `--passWithNoTests`, ...) and positionals are refused |
| `lintScript` | none | npm script run first, in every mode |
| `forceFullOn` | `[]` | globs (`**`, `*`, `?`) whose change always runs the full suite |
| `defaultBranches` | `["main"]` | a push to one of these is always full |

No file → exit 2 `NOT CONFIGURED`. An invalid file → exit 2.

**Decision (first match wins).** Every outcome but `affected` names its reason in the summary line:
`forced-full` (`PREPUSH_TESTS_FULL=1`) · `not-declared-same-host` · `no-push-range` · `unknown-target-ref` (no v19 hook,
a tag) · `pushes-default-branch` · `ref-count-not-one` · `head-not-checked-out` · `dirty-worktree` · `diff-failed` ·
`force-full-path` · `deleted-code` (a deleted or renamed-away code path: vitest `--changed` cannot see deletions) ·
`no-code-changed` (mode `none`: only Markdown or non-code files, no tests, `verdict=unmeasured`). After lint:
`lint-dirtied-tree`. After the selector: `selector-failed`, `nothing-selected`, `selection-too-large` → full. After the
run: `no-tests-executed` (exit 0 without a json report proving tests passed, or an executed set different from the
selection) → exit 1.

**Summary line** (stderr, last): `prepush-tests/v1 mode=<affected|full|none> reason=<id|-> selected=<n|-> verdict=<pass|fail|unmeasured> target=<head|checkout> head=<sha8|->`.
`target=head` only when the clean checkout equals the pushed head before and after lint; otherwise the run says it
tested the checkout.

**Exit codes.** 0 pass or unmeasured · 1 lint or tests failed, or no test proved to run · 2 not configured, invalid
config, vitest missing, or could not start.

**Known gap, by design.** A test that reads a changed file through `fs` or a dynamic import path is not in vitest's
graph. The required CI check runs the full suite on the same head, so this moves detection later, never removes it;
list such inputs in `forceFullOn`.
