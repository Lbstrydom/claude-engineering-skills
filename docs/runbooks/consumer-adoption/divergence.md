# Consumer adoption: Diverging from the bundle

Part of [Consumer-repo adoption](../consumer-adoption.md).

## Diverging from the bundle deliberately (`.sync-overrides.json`)

Most of what the sync writes should never be edited locally. But some of it
legitimately has to differ per consumer — a repo-local adapter section in a
`SKILL.md`, an MCP launcher pinned to `node_modules` because the repo runs a
supply-chain pinning gate, a `.gitignore` entry for a runtime output. Before
2026-08-29 there was no way to say so, and the sync reverted such work silently.

### What the sync does now

Every intended write is compared against the sha the LAST sync recorded for that
destination (`scripts/.sync-manifest.json`). That comparison — not a comparison
against your `HEAD` — is what distinguishes an ordinary upstream update from
your own change:

| On disk vs. our last write | Tracked here? | What the sync does |
|---|---|---|
| identical | — | overwrites silently (nothing of yours is lost) |
| **changed** | yes | **REFUSES, and the run exits non-zero** |
| changed | no (gitignored tooling) | overwrites, and says so per file |
| changed, and declared in `.sync-overrides.json` | — | **holds** — your file is not touched |

A refusal is not a partial failure to be waved through: every other file in the
bundle still syncs, and the run fails so the reversion cannot pass unnoticed.

### Declaring a divergence

Create `.sync-overrides.json` at the consumer's repo root and **commit it**:

```json
{
  "version": 1,
  "overrides": [
    { "path": ".vscode/mcp.json", "reason": "pinned launchers; verify-mcp-server-pinning gates this" },
    { "glob": ".claude/skills/*/SKILL.md", "reason": "repo-electron-target sections; upstream report 5b1a121e" }
  ],
  "gitignoreExtra": [
    { "pattern": ".audit-loop/cache/", "reason": "local audit cache, never committed here" }
  ]
}
```

- `path` is exact; `glob` supports `*` (within one segment) and `**` (across).
  Paths are POSIX and repo-relative; backslashes are folded, so a pasted Windows
  path still matches.
- **`reason` is required on every entry.** A reasonless override is
  indistinguishable from a forgotten one a year later.
- **A malformed file ABORTS the target.** Failing open would silently resume
  overwriting exactly the paths you wrote it to protect, while the sync reported
  clean.
- **`gitignoreExtra` patterns are appended inside the sync's own managed fence.**
  The fence is rewritten wholesale each run, so a line you add inside it by hand
  is deleted on the next sync — declare it here instead and it survives.
- **`scripts/.claude-skills/**` may not be overridden.** That tree is
  upstream-owned; a local patch there is invisible to review and helps no other
  consumer. File it instead — see [§Reporting an upstream bug](upstream-bugs.md#reporting-an-upstream-bug--file-it-dont-paste-it).

### When an overridden file also changes upstream

The sync holds your version and says so on every run. When upstream's bytes for
that path have MOVED since we last wrote it, it says that too, with both shas,
and records `upstreamMoved: true` in `.sync-receipt.json`. An override freezes a
path; it must never also freeze your knowledge that upstream moved on — review
periodically whether the divergence still applies.

**That paragraph was a DECLARED behaviour, not a holding one, until 2026-11-14.**
The question used to be asked of the previous receipt, which every run rewrites
with the current hash — so the warning fired on the single run where upstream
moved and was silent for ever after, while the hold went on being behind.
Measured across four consecutive syncs of a disposable consumer: run C (upstream
v1→v2) warned, runs D and E did not, and the consumer still held v1. That is how
a shared reference doc can sit two versions behind in ten skills' `references/`
with every sync green.

It now asks the **manifest base** — the hash of what the sync last actually
wrote there, which a hold never moves — so `upstreamMoved: true` is restated on
every run until you lift the override or upstream comes back to your form. It is
also retroactive: a hold that went stale months ago is reported on the first
sync after this ships, with no history needed.

`upstreamMovedBasis` names which comparand answered:

| basis | when | strength |
|---|---|---|
| `base` | every path whose outbound bytes are a function of upstream alone | exact, standing, retroactive |
| `receipt` | the deep-merged JSON configs (`.vscode/mcp.json`, `.claude/settings.json`) when the destination exists — their base carries YOUR keys too, so it is not a statement about upstream | one-shot, as before |
| `upstreamMoved: null` | no base and no prior record: we have never written that path and hold no comparand | undetermined, never "no" |

### Reconciling a manifest with the tree

`scripts/.sync-manifest.json` is meant to record **what the sync last wrote** to
each destination. For a path refused as diverged that is what it does — verified
2026-11-14 through the real CLI, across three consecutive syncs. So
`manifest !== disk` is not by itself corruption, and is never repairable by
rewriting the manifest: it is the signal the three-way comparison is built on.

> **OPEN (2026-11-14).** `storyline` holds 11 paths whose manifest entries are
> the CURRENT upstream hashes while disk holds other content — a state the
> refusal path does not produce, and which is not yet explained. Do not read the
> table below as a complete list of causes until that is measured; see
> `docs/plans/consumer-sync-durability.md` §6a.

Known causes:

| manifest ≠ disk, and… | what it is | what to do |
|---|---|---|
| the path is in `.sync-overrides.json` | a declared hold. `verify-sync-invariants` gate 2B reports it under `held` and passes | nothing; review the hold when `upstreamMoved` says upstream has moved past it |
| the last sync listed it under `divergenceRefused` in `.sync-receipt.json` | an undeclared divergence. The sync exits non-zero and names it | declare it, or discard it deliberately — never by editing the manifest |
| neither | an out-of-band edit of an upstream-owned file, or a hydration fault. Gate 2B FAILS on it | fix upstream and re-sync; `npm run sync -- --target <name>` rewrites the base from what it actually writes |

**There is no mass reconciliation, and that is deliberate.** A tool that
rewrote bases to match disk would adopt the consumer's content as upstream's
base — precisely the defect of 2026-08-29 (`0088db7c`), where a refusal recorded
the consumer's bytes and the next sync overwrote 16 `SKILL.md` as an ordinary
update. The base must only ever be set by an actual write. Any repair is
therefore either a declaration you make (`.sync-overrides.json`) or a real sync.

### Discarding a divergence on purpose

`npm run sync -- --target <name> --overwrite-diverged` consents to the
overwrite. Every path it consumes is printed and listed in the receipt. One
thing it cannot do: move an MCP launcher from a pinned local path to an
unpinned `npx -y …@latest` fetch. That is a supply-chain regression, refused by
construction whatever flags are passed.

### A consumer checkout behind origin (asked BEFORE the sync writes)

Coordinators merge sync PRs on GitHub while nobody pulls the consumer's main checkout, so it always lags (2026-10-24: storyline 17 commits behind, wine 46). The sync now fetches `origin/<default>` first and asks `classifyBaseLag` (`lib/sync-base-lag.mjs`; the same predicate `sync:pr` uses after the write, which stays as the backstop) for each target on its base branch:

| Checkout | The sync |
|---|---|
| current, ahead-only, or on another branch | proceeds, silently |
| behind, clean apart from files the sync itself wrote | restores those files to HEAD (the next write regenerates them), fast-forwards to `origin/<default>`, says so |
| behind with anything that is NOT sync output (a hand edit, an owned path whose hash no longer matches, an unreadable status) | **refuses that consumer**, naming the files and the remedy: commit or stash, `git -C "<repo>" pull --ff-only`, re-run |
| diverged (behind AND ahead) | refuses: push or `pull --rebase` the local commits first |
| origin unreachable / no `origin` | proceeds, with `base lag NOT CHECKED (<why>)` — an unasked question is not a clean answer |

`--dry-run` reports the fast-forward without performing it. `--allow-stale-base` accepts a stale base on purpose (and prints that it did); `sync:pr` will still refuse it if origin changed a path the sync wrote.

### `.sync-receipt.json` — the in-repo trace

Every sync writes a small, **committed** receipt at the consumer's root naming
the upstream commit, what was created/updated, what was held, and what was
refused. It exists because `scripts/.sync-manifest.json` is gitignored, which is
why the 2026-08-29 reversion left no evidence in the repo at all. Commit it with
the rest of the sync's output; a no-op sync does not rewrite it, so it does not
churn.

**It is APPEND-ONLY**: `recentSyncs` is a bounded list, newest first, capped at
10 entries with `olderSyncsDropped` counting what has aged out. Entry 0 is the
last sync. Older entries may be runs from **other sessions that nobody has
committed yet** — the sync writes to the working tree and never commits, so
until a human commits, the file is the only copy. A single object rewritten each
run made a second sync in that window destroy the first's record permanently
(upstream report `1fb43574`); a list makes it additive. You can commit an entry
you did not produce without vouching for it: each entry carries its own
`syncedAt` and `source.commitSha`, so committing the file records a log rather
than attesting to a sync you never observed.

CI can read it directly — for example, failing when an override has gone stale.
Written to accept **both** shapes, because a consumer that has not re-synced
since 2026-09-03 still carries a v1 single object, and a reader assuming one
shape breaks on every repo in the other state:

```bash
node -e "const r=require('./.sync-receipt.json');const l=(r.recentSyncs&&r.recentSyncs[0])||r;const s=(l.overridesHeld||[]).filter(h=>h.upstreamMoved);if(s.length){console.error('stale overrides:',s.map(h=>h.path).join(', '));process.exit(1)}"
```

No migration step is needed: the next sync converts a v1 receipt in place,
**keeping** the v1 record as the second entry. In the other direction, a sync
from an older bundle that meets a receipt version it cannot merge prints
`receipt not written` and leaves the file alone rather than replacing a newer
record with an older shape.
