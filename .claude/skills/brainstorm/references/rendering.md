---
summary: Step 3 rendering - per-provider state table, warning and info lines, error UX, debate block pointer.
---

# Step 3 — Rendering

**Read-only/idempotent** (re-run after a compaction). The provider call behind it is **side-effecting** (paid): never re-run or skip on inference: if this session's own output does not show it completed, stop and report the observed state.

State-driven rendering (the helper guarantees one of these states per
provider):

| State | Render |
|---|---|
| `success` | `### <Provider> (<resolved-model>)`<br>`<text verbatim>` |
| `misconfigured` | `### <Provider>`<br>`⚠ Not called: <errorMessage>` |
| `timeout` | `### <Provider> (<resolved-model>)`<br>`⚠ Timeout after <latencyMs>ms. Try again or lower --max-tokens.` |
| `http_error` | `### <Provider> (<resolved-model>)`<br>`⚠ HTTP <httpStatus>: <errorMessage>` |
| `empty` | `### <Provider> (<resolved-model>)`<br>`⚠ Empty response (<errorMessage>).` |
| `truncated` | `### <Provider> (<resolved-model>)`<br>`⚠ INCOMPLETE — <errorMessage>`<br>then the partial `<text>` verbatim. The errorMessage names the ceiling, how much of it thinking spent (when the provider reports it), and the remedy for this tier — at `deep` that is `--max-tokens`, not `--depth`; don't substitute your own. **Render the warning ABOVE the text, never below** — a fragment read as a finished view is the bug this state exists to prevent. Treat it as a partial view in any synthesis, and say so. |
| `malformed` | `### <Provider> (<resolved-model>)`<br>`⚠ Malformed response: <errorMessage>` (path is in errorMessage) |
| `blocked` | `### <Provider> (<resolved-model>)`<br>`⚠ Blocked by safety filter: <errorMessage>` |

If the JSON's `redactionCount > 0`, prepend a single line above the blocks:
> ⚠ Redacted N secret pattern(s) from your topic before sending.

**Architecture-context lines** (driven purely by envelope fields — never
inspect argv):
- If `archContextAttached` is `true`, prepend an info line above the blocks:
  > ℹ Sent the repo's architecture summary (`archContextChars` chars) to the
  > external models — pass `--no-arch` for an unanchored view.
- If `artifactContext` is non-null, prepend `artifactContext.renderLine`
  word for word — it says per artifact whether it went whole or TRUNCATED.
  If it is absent, name each `truncated: true` path as TRUNCATED.
- If `artifactContext.refused` is non-empty, prepend a WARNING line per
  refusal. **Never silently drop one** — the user must not believe the
  models saw a file that was withheld:
  > ⚠ Artifact refused (`<reason>`): `<path>` — NOT sent to the providers.
- If `archContextWarning` is non-null, prepend it as a prominent warning
  line (this fires only when the user explicitly passed `--with-arch` but
  the section was unavailable):
  > ⚠ `<archContextWarning>`

**Error UX rule (§A8)**: when one provider fails (`misconfigured` /
`timeout` / `http_error` / `empty` / `malformed` / `blocked`), surface the
failure as a SINGLE LINE ABOVE the views — not as a peer-shaped block.
Example:

> ⚠ Gemini errored: HTTP 404 unknown-model — proceeding with OpenAI only.

Then render the providers that returned `success` **or `truncated`** — a
truncated response is a partial view, not a failure, so it gets a full block
(with its warning line) rather than being collapsed into a one-liner. If
BOTH genuinely failed, render the two error lines and STOP (no Claude take,
no synthesis prompt); `truncated` does NOT count as a failure for that test.

### Debate block (only when JSON has non-empty `debate` array or non-null `debateSkipped`)

Render a `### Debate round` block between the parallel views and Claude's take.
**If `debateSkipped` is non-null, say so — do not render nothing**: render a
`### Debate round — skipped` block with its `detail`. → `references/debate-round.md`
— read when the JSON has a non-empty `debate` array or a non-null `debateSkipped`,
for both templates and the per-`reason` wording.

## Kickoff card (Step 1)

Print a single-line kickoff (no resolution lookup — the helper resolves
sentinels and reports back). Include the SID — the user will need it for
`--continue-from` and `save` later.

```
═══════════════════════════════════════
  /brainstorm — Calling: openai[, gemini]
  Sentinels: openai=latest-gpt | gemini=latest-pro
  Session: <sid>            ← print so the user can resume / save later
  Topic: <first 80 chars>...
  Mode: round-1[ + debate][ continuing from <prev-sid>]
  Calling providers…
═══════════════════════════════════════
```
