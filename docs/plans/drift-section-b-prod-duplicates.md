# Plan: drift section B (production duplicate clusters and their open debt)

- **Status**: Draft
- **Date**: 2026-12-13
- **Scope**: backend

## 1. Goal

Remove the 21 non-test duplicate clusters (32 pairs) `arch:drift` reports at `02509088`, giving each primitive one owner
module, and fix the open debt entries that cite the same files. No behaviour change except where a debt fix names one.
`tests/**` helpers, `store/runs-findings.mjs`, `store/arch/snapshots.mjs`, `audit/legacy-production-audit.mjs` and
`solo-control-audit.mjs` belong to sibling sessions and are not edited.

## 2. Owners (all `shared-lib` unless said; every importer's domain may already depend on it)

| Primitive | Owner | Replaces copies in |
|---|---|---|
| `sha256Hex(data)` | `canonical-hash.mjs` (content-hashing contract) | worktree-preflight, fleet/handover, fleet/handover-tasks, fleet/serial, telemetry/transcript-archive, audit/transcript-archive, audit/call-record (re-export `sha256`), test-evidence, upstream/export, audit/step-back-{replay (re-export), continuation, pilot-cli, pilot-freeze} |
| `isPlainObject` | `cli-io.mjs` (exists) | fleet/gh-facts, gate-provenance/classify, worktree-hydration |
| `escapeRegExp` | `cli-io.mjs` (exists) | code-analysis, friction/retro/registry, upstream/export. `env-setting.mjs` keeps its justified copy |
| `fmtPct(x)` | `cli-io.mjs`, beside `fmtMs` | audit-convergence, dashboard/sections/convergence |
| `compareCodeUnits(a, b)` | `text-normalize.mjs` | fleet/lease-turns, model-eval/matcher-calibration |
| `sleepSync(ms)` | `file-lock.mjs` (synchronisation primitives) | fleet/registry, fleet/serial, fleet/lease-model; fleet/remote-read re-exports |
| `atomicWriteJsonSync(file, value)` | `file-io.mjs` | fleet/registry, fleet/directives, audit/step-back-pilot-{cli,dispatch}, step-back-replay |
| `appendDurably(file, text)` | `file-io.mjs` | step-back-replay, step-back-pilot-cli (re-export) |
| `readTextOrNull(file)` | `file-io.mjs` | audit/change-record, audit/hunk-evidence |
| `dirExists(dir)` | `harness-paths.mjs` | memory-paths |
| `parseVectorLiteral` | `semantic-suppression.mjs` (exists, exported) | store/security (`stores -> shared-lib`, declared) |
| `conditionRow(id, ok, reason)` | `ship-preauth.mjs` | ship-record/authority (`ship -> shared-lib`, declared) |
| `unrecoverable(reason)` | `audit/step-back-snapshot.mjs` | audit/step-back-continuation (re-export) |
| `execFailed(res)` | `worktree-identity.mjs` | symbol-index/refresh-publish-guard (`arch-memory -> shared-lib`, declared) |

`docs/research/out-of-diff-noise-campaign/score2.mjs` (`tok`, `jac`, `load`) is a committed record of a finished
experiment: its scorer and `score.mjs` are frozen copies that produced the recorded numbers. Each of the three
declarations gets a `@duplicate-justification` pragma with that reason; no code change, no path exemption.

**Contracts** (identical across every replaced copy, checked by reading each): `sha256Hex(Buffer|string)` -> 64 hex
chars, strings as UTF-8;
`escapeRegExp` also applies `String()`, a no-op for the string arguments at these sites; `atomicWriteJsonSync` writes
two-space JSON plus one trailing newline through `atomicWriteFileSync` (creates the parent, throws on failure) - the one
non-atomic copy (step-back-replay) becomes atomic; `appendDurably` is the existing loop-and-fsync body; `readTextOrNull`
returns null on any read error; the others are byte-identical bodies. Existing export names stay (re-exports).

`audit/legacy-production-audit.mjs` and `solo-control-audit.mjs` are not edited: a symbol they define keeps its copy.

**Frozen, not consolidated:** `scripts/agents-md-ablation.mjs` and `scripts/lib/agents-md-ablation/**` are hashed into
the recorded campaign's contract digest (a changed file is a new epoch, and a pragma changes the hash too). Their
helper copies stay; `scripts/lib/agents-md-ablation/` is added to `drift-path-exemptions.mjs` with that reason.

## 3. Debt fixes

| Entry | Fix |
|---|---|
| d9e308606904, 11190cd2e78d | `collectMemory` lstats `configDir/projects`; a link is reported in `errors` (inventory not measured) and never traversed |
| 28c1d073196e | the outside-root test is one `isOutside(rel)` (`..` exactly or `..` + separator), used by both containment checks |
| 33463ae37725 | one `readRegularFile(p)`: lstat (refuse non-files), open with `O_NOFOLLOW \| O_NONBLOCK` where the platform defines them, fstat, refuse unless the opened descriptor is a regular file with the lstat'ed dev+ino, read from the descriptor. Used by `probeFile`, the inventory walk and the post-copy verify. Stated residual: a PARENT directory swapped mid-walk is not closable without `openat`, which Node does not expose; the debt entry is about the final component |
| a56469306d5e | `ok`/`refused`/`failed` move to dependency-free `fleet/result.mjs`; `commands.mjs` re-exports |
| fcc6ca6ba62e | the filesystem half of `handover.mjs` (path safety, probe, decision table, memory inventory) moves to `fleet/handover-fs.mjs`; `handover.mjs` re-exports the public names |
| 27c0cb72, 531e109514ba, 5a330e577694, 0ee78836e99b | `isSameFile(a, b)` in `file-io.mjs`: each path is canonicalised segment by segment: an existing segment through `realpath`, and a symlink (dangling ones too) through `readlink`, resolved recursively with a hop limit that throws; segments that do not exist are appended unchanged (so two not-yet-created paths through a linked parent compare equal), case-folded on win32; then `stat` dev+ino when both exist. Only ENOENT/ENOTDIR mean "not there"; any other stat or realpath error throws, so a guard that cannot tell refuses. Every output guard in step-back-replay uses it |
| b80d4ec5e113 | `fsyncDirSync(dir)` in `file-io.mjs`, called after the results file is created. Guarantee: the new directory entry is synced where the platform supports it. Skipped on win32 (a directory cannot be opened for fsync, so this platform keeps the file-only guarantee it has today, said in the doc comment); elsewhere only EINVAL/ENOTSUP/EISDIR (filesystem does not support it) are ignored, and EPERM, EACCES, EIO and the rest propagate |
| f466df24 | `score --pilot meta-ab` creates `pilot1-score.json` with the exclusive atomic write (`atomicWriteFileSync(..., {exclusive: true})`). EEXIST with identical bytes is a no-op and the run goes on to write the audit state, which is how a crash between the two writes is repaired (re-run the same command); EEXIST with different bytes refuses and names the file. Order stays score, then state. The score is a pure function of the results file, dataset, labels and worksheet key (no clock, no random: checked by a test that runs it twice and after a simulated failure of the state write) |
| 489e8031 | a store topic that maps to two different live topics is marked ambiguous and falls back to the store id, never last-write-wins |
| 8418212f | the report is a confusing silent wait, not a wrong outcome, and shortening the window would trade merge-observation safety for speed with no measured latency to size it. So the wait is unchanged and both merge loops print one stderr line when `gh pr merge` exits non-zero: the reason, and that they are still watching up to `T.mergeWait` in case the merge landed |
| a90edc98dfb6 | `endTurnWorkGone` returns `deferred: 'holds-slot' \| 'waiter'`; the release line says cleanup was deferred and names the repair command |
| 3bd6876f | already fixed: `worktree-hydration.mjs` tests `/\s/`; close |

**Left open, for Louis** (design decisions already recorded on the entries; not re-litigated here): ea5302b3abe0 (whether a
file removal in an audited diff is a reserved "deletion"), a07cf3086bd5 (a persisted work-gone intent was rejected as
over-built; the residual is bounded by the between-jobs gap, and a90's message now says it).

## 4. Recurrence

No new gate. `arch:drift` already scores exactly this and runs weekly; a second ratchet over the same fact would be a
duplicate oracle. The test-helper ratchet (`test-helper-dups.mjs`) covers the test side, which drifted per file.

## 5. Tests

New `tests/drift-section-b.test.mjs`: each new owner function; `isSameFile` through a hard link; `readRegularFile`
refuses a link and reads a regular file; the linked-`projects` inventory reports an error; the `..notes` path is inside;
the pilot-score overwrite refusal and identical re-run; a dangling-link alias pair; directory-fsync error propagation; the ambiguous store topic; the deferred lease line; (the stderr line on a failed merge is one print statement, left to the existing serial suite). Existing suites of every touched module stay green, plus `npm run bundle:deps:check`, the relocation tests,
`size:ratchet:gate` and `check`.

## 6. Acceptance criteria

- [ ] Each §2 primitive has exactly one definition in the listed owner (env-setting and the two sibling-owned files excepted).
- [ ] No new undeclared domain edge (`tests/arm-vocabulary-layering.test.mjs` green).
- [ ] Every §3 row is fixed or closed with `path:line` evidence; the two left-open rows are reported.
- [ ] `npm run arch:refresh` then `npm run arch:drift` on the branch: none of the 21 section-B clusters (listed in the
  group's triage note) remains, and no new production cluster appears. Clusters left to sibling sessions (tests) are
  out of this count.
- [ ] `npm test` and the pre-push `check` are green on the branch merged with current `origin/main`.
