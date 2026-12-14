---
summary: Phases 0b-1b setup steps.
---

# Run setup (Phases 0b to 1b)

Setup is **read-only/idempotent** (re-run after a compaction) except the Phase 1b cache-bust and navigation, which are **side-effecting** once exploration has started: never re-run or skip on inference; if this session's own output does not show it completed, stop and report.

## Phase 0b — Parse Test Arguments

Parse `$ARGUMENTS`:

<!-- host-contract: input-acquisition; grammar=subcommand; empty=ask-and-stop -->
_This site: `subcommand` — persona and url are required; never substitute a previously-tested URL from earlier in the conversation._

1. **persona_input** — first quoted string or first unparsed token
2. **url** — URL in the remaining args (or `PERSONA_TEST_APP_URL` env)
3. **focus** — any remaining text after the URL (strip out flag tokens before assigning)
4. **device_override** — value of `--device <preset>` if present (must be one of:
   `desktop`, `desktop-large`, `tablet`, `mobile`, `mobile-small`).

### Pre-flight environment check

| Env var | Purpose |
|---|---|
| `AUDIT_DB_URL` | Cloud store on — saves sessions, reads history, and (with a repo name) cross-references audit findings. One Postgres store backs every feature post-M4. |
| `PERSONA_TEST_REPO_NAME` | Enables audit-loop cross-reference (`audit_link = true`) |

The consumer's `.env` is not loaded into the session, so `AUDIT_DB_URL` reads
unset there and the run silently goes stateless. Probe through the CLI, from
the consumer-repo root:

```bash
node scripts/cross-skill.mjs whoami
```

→ `references/run-loop-detail.md` §Pre-flight — read when the probe and the env disagree.

Set `memory_enabled = .cloud` from the probe's JSON output. When `cloud`
is false the skill runs in "stateless" mode — tests complete but nothing is
saved or cross-referenced. `audit_link` is NOT computed here — it needs
`repo_name`, which isn't resolved until Phase 0c.

## Phase 0c — Resolve Persona

If `persona_input` matches a registered persona name (for this `url`):
- `persona = matched.description`, `persona_id = matched.id`, `persona_name = matched.name`, `repo_name = matched.repo_name`

Otherwise treat `persona_input` as an ad-hoc persona description;
`persona_id = null`.

If `repo_name` is not on the persona, detect from `PERSONA_TEST_REPO_NAME` env,
or `git remote get-url origin`, or leave null.

With `repo_name` resolved (or null), compute
`audit_link = memory_enabled && repo_name` — cross-referencing needs both
cloud storage AND a resolved repo identity.

## Phase 1 — login-gated target

First check whether the MCP session is already authenticated; checking connects
the server, and `.mcp.json` / storage state are read **only at connect**. So if
it is not and this is a repeat session, ask whether a `--storage-state`
bootstrap exists, seed it, then **reconnect the MCP server** and check again: a
mid-session seed without a reconnect is never re-read. →
`references/run-loop-detail.md` §Phase 1 + `references/auth-bootstrap.md`.

## Phase 1a — Device Profile Resolution

<!-- host-contract: input-acquisition; grammar=subcommand; empty=default -->
_This site: `subcommand` — no explicit `--device` means the device is resolved from the persona description, never guessed from context._

### Step 1a.1 — Get the device contract (required)

Run from the consumer-repo root:

```bash
node scripts/lib/device-presets.mjs prep "the persona's description, or ad-hoc persona_input text"
```

Add `--device PRESET` only when `$ARGUMENTS` contained an explicit override preset (Phase 0b item 4).

The CLI returns a JSON contract (`device`, `expectedFirstMcpCall`,
`personaMentalModelTags`, `logLine`). **Echo the `logLine` verbatim to stderr**
— it is the audit trail of which preset was applied.

### Step 1a.2 — Execute `expectedFirstMcpCall` verbatim

Call `browser_resize` with the args from `expectedFirstMcpCall.args` —
**before Phase 1b's first `browser_navigate`**. Do not modify the args;
do not pick your own dimensions. If the contract said `{width: 390,
height: 844}`, that's what you call.

### Step 1a.3 — Apply `personaMentalModelTags` to Phase 2

When `device.isMobile === true`, apply the tags to Phase 2's mental model
**silently** — they shape Reflect scoring, never the Phase 5b persona voice.

→ `references/device-profile.md` — read when you need the full contract shape,
the tag semantics, what viewport-only emulation does not cover (UA, touch
events, DPR — use `--mode consistency` for those), or the pair-mode device rule.

## Phase 1b — Service-worker cache-bust

Service workers silently serve stale bundles, so a deployed fix reads as "not
deployed". → `references/run-loop-detail.md` §Phase 1b.

**Own apps only** (loopback or declared: `references/browser-tool-detection.md`
§Own-app short-circuit). The script deletes every Cache Storage entry on the
origin, offline user data included, so on any other origin skip it and log
`[cache-bust] skipped (not an own app); fresh assets not guaranteed`.
The script acts on whatever page is open: `browser_navigate({url})` first, and
put the target's origin in `TARGET`.

```js
// browser_evaluate
(async () => {
  const TARGET = 'https://the-app.example';   // origin of `url`
  if (location.origin !== TARGET) return { unregistered: 0, cachesDeleted: 0, failed: [`wrong-origin ${location.origin}`] };
  const failed = [];
  const list = (get, label) => get().catch(() => { failed.push(label); return []; });
  const remove = async (items, op, label) => (await Promise.all(items.map(async (item) => {
    const ok = await op(item).catch(() => false);
    if (!ok) failed.push(label(item));
    return ok;
  }))).filter(Boolean).length;
  // Undefined on non-secure origins, and reading either can THROW where storage is blocked.
  const read = (get, label) => { try { return get(); } catch { failed.push(label); return null; } };
  const sw = read(() => navigator.serviceWorker, 'sw-blocked');
  const store = read(() => globalThis.caches, 'caches-blocked');
  const regs = sw ? await list(() => sw.getRegistrations(), 'list-sw') : [];
  const keys = store ? await list(() => store.keys(), 'list-caches') : [];
  return {
    unregistered: await remove(regs, (r) => r.unregister(), (r) => `sw ${r.scope}`),
    cachesDeleted: await remove(keys, (k) => store.delete(k), (k) => `cache ${k}`),
    failed,
  };
})()
```

Then `browser_navigate({url})` again to force a fresh fetch. If the evaluate
returns zero counts and an empty `failed`, the page had no SW — proceed
without the reload. Log the result one-line:
`[cache-bust] unregistered <n> SW, cleared <n> caches`, adding
`, FAILED: <failed entries> (stale assets may remain)` when `failed` is not empty.

**Don't** treat a non-zero `cachesDeleted` as a finding — caches are normal.
The finding-worthy event is when a fix doesn't appear after cache-bust;
that's a real deploy failure, not a caching artefact — unless `failed` was not
empty, when stale assets are still a possible cause: say so.
