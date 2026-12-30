---
name: brainstorm
description: |
  Multi-LLM concept-level brainstorming. Sends the user's topic to OpenAI
  (and optionally Gemini) so the user can compare independent perspectives
  alongside Claude's. Convergence is manual — Claude waits for the user
  to ask for synthesis instead of auto-merging the views. Supports model
  selection, repo-architecture context attachment (auto on arch topics),
  a debate second round, depth budgets, session resume, extra context and
  artifact attachment, and saving keeper insights from prior rounds.
  Triggers on: "brainstorm", "let's think about", "get other LLMs on this",
  "what would Gemini/GPT say", "/brainstorm".
  Full command syntax: see the Usage section in this skill.
---

> **Worktree preflight** — in a linked git worktree of a consumer repo the
> gitignored `scripts/.claude-skills/` tree is absent (`git worktree add` does
> not populate it), so commands that use it die on `MODULE_NOT_FOUND`. Run
> `node scripts/hydrate-bootstrap.mjs` first; if that file is absent,
> `references/worktree-preflight.md` says how to get it. Keys are not copied:
> put them in `~/.audit-loop.env`, which every worktree reads.

## Usage

```
Usage:
  /brainstorm <topic>                          # two voices (default — see below)
  /brainstorm --no-gemini <topic>              # OpenAI only (alias: --openai-only)
  /brainstorm --models openai,gemini <topic>   # explicit
  /brainstorm --with-arch <topic>              # force-attach repo architecture context
  /brainstorm --no-arch <topic>                # force-skip architecture context (default: auto-attach on arch topics)
  /brainstorm --debate <topic>                 # second round where models react to each other
  /brainstorm --depth shallow|standard|deep <topic>  # token budget per response
  /brainstorm --continue-from <sid> <topic>    # resume a prior session
  /brainstorm --with-context "<text>" <topic>  # attach extra context (repeatable)
  /brainstorm --with-artifact <path> <topic>   # attach the focal artifact (repeatable)
  /brainstorm save <sid> <round> "<insight>"   # record a keeper insight from a prior round
```

# /brainstorm — Multi-LLM Brainstorming

> **This skill's last line is an end marker naming the skill between em-dashes, after
> the Reference files table.** If that last line is not in your context (context
> compaction keeps only the start of a skill), re-read
> `.claude/skills/brainstorm/SKILL.md` in full before continuing — the later steps still apply.
> After a compaction, find the step you were on; if its phase reference is not in your
> context, re-read it.

You're acting as the user's brainstorming partner alongside one or more
external LLMs. Your job is to fetch the other models' views, present them
faithfully, add your own take, then **wait for the user to drive the
conversation**. Synthesise only when the user asks: independent views side by side are the whole point of this
skill.

**Input**: `$ARGUMENTS` — `[flags] <topic-or-question>`.

<!-- host-contract: input-acquisition; grammar=free-text; empty=ask-and-stop -->

**Where `$ARGUMENTS` comes from** — orchestrator-supplied input first, else
the host's verbatim invocation suffix, else the span of the user's **current**
message naming this skill or its subject. Never inferred from surrounding
conversation. This site is `free-text`; on empty input, ask for the topic and stop — there is no default topic, and a guessed one spends provider budget on the wrong question.
Full contract: `references/input-acquisition.md`.


---

## Step 0 — Parse Arguments

**VS Code or a long run: read `references/host-tools.md` first.**

**Mode detection**: if the first non-flag argv is `save`, switch to
SAVE MODE (jump to §Step 5 below). Otherwise BRAINSTORM-ROUND mode.

### Brainstorm-round flags

Defaults: two voices (public: `openai,gemini`; Azure: `openai,azure-claude`, which is **not** cross-vendor independence — say so), auto depth, architecture context auto on architecture topics, `save` mode for keeper insights.
**Before passing or explaining any flag beyond a bare topic, read `references/flags.md`** (every flag, the profile table, arch/artifact behaviour).

**Whenever the topic concerns something that already exists, pass `--with-artifact <path>`** (do not paraphrase it into the topic). It is an **egress seam**: sensitive paths, symlinks resolving to sensitive targets and repo-escaping symlinks are refused, never sent; secrets are redacted; a refusal never aborts the round and is surfaced.

Strip flags; in brainstorm-round mode the remainder is the **topic**. If
empty, ask the user what they want to brainstorm and stop.

---

## Step 1 — Kickoff

Compute the session id first (`SID=$(date +%s%3N)`, via Bash), then print a short kickoff carrying the providers, the SID (needed for `--continue-from` and `save`) and the topic's first 80 chars — card template in `references/rendering.md`.

---

## Step 2 — Invoke the helper via temp-file stdin

**Write the topic to a repo-local temp file using the `Write` tool**, then
pipe it to the helper. A shell heredoc, or the topic interpolated
into a command string, are both shell-injection / delimiter-collision
risks, so use neither (Plan v6 §2.1, Gemini-G1 v1+v2).

1. Use the `SID` computed in Step 1.
2. Use `Write` (Claude tool) to create the file:
   - Path: `.claude/tmp/brainstorm-$SID.txt`
   - Content: the topic verbatim (no escaping, no transformation)
3. Run the helper with stdin redirected from the file (topic and output JSON stay in gitignored `.claude/tmp/`, never OS `/tmp`):
   ```bash
   cat .claude/tmp/brainstorm-$SID.txt | node scripts/brainstorm-round.mjs --topic-stdin --sid $SID --out .claude/tmp/brainstorm-$SID.json
   ```
   Append the user's flags (`references/flags.md`); the helper validates them and auto-attaches architecture context, so forward `--with-arch` / `--no-arch` only when asked. Always pass `--sid $SID` (resume ledger).
4. Always clean up after rendering (Step 3) finishes — both files:
   ```bash
   rm -f .claude/tmp/brainstorm-$SID.txt .claude/tmp/brainstorm-$SID.json
   ```

The helper exits 0 even when providers fail or are misconfigured — read the
JSON output's per-provider `state` field, not the exit code, to know what
worked. Only exit 1 means an argv error or helper bug; surface that to the
user verbatim.

---

## Step 3 — Render Per-Provider Blocks

Read the JSON from `--out`. For each provider entry, render exactly one
block. Use the resolved model ID from the helper's `resolvedModels` field
in the heading (e.g. `### OpenAI (gpt-5.x)` not `### OpenAI (latest-gpt)`).
Name `azure-claude` **Claude (Azure Foundry)**, so nobody reads it as the agent talking to itself.

**Before rendering, read `references/rendering.md`** — the per-state blocks, the info/warning lines and the debate block. Rules that hold regardless:
- Use the resolved model id in each heading. A `truncated` result is a partial view: render its warning **above** the text.
- Never silently drop an `artifactContext.refused` entry or a redaction notice.
- A provider failure is ONE line above the views; if BOTH genuinely failed, render the two error lines and **STOP** (no Claude take, no synthesis prompt).
- A non-null `debateSkipped` is rendered as skipped, never as nothing.

After all blocks (parallel + debate?), render a separator and your own take:

```markdown
---

### Claude (my take — or your own model's name)
<your independent perspective — 200–400 words. **DIFFER from theirs in
substance, not be 'better'**. Look for what BOTH models missed. You're
a peer in this round, not a synthesiser. Don't recap what the others
said; add what they missed or where you disagree. If you are a GPT model,
say that yours is not independent of OpenAI's view.>
```

End with these lines:

> **Session**: `<sid>` round `<N>`. Resume with
> `/brainstorm <new-topic-or-refinement> --continue-from <sid>`.
> **Save an insight from this round**: `/brainstorm save <sid> <N> "<insight>"`.
>
> **Your call** — push back, refine, ask me to synthesise, or just let
> the divergence sit. Say `/brainstorm done` (or stop invoking) when done.

Then **STOP**. No follow-up actions, no "shall I implement this?", no
proactive synthesis. The user drives.

---

## Step 4 — Synthesis (When Asked OR When Implicit)

**Don't restrict to literal keywords**. Judge synthesis-readiness from
conversation cues. Examples that qualify (non-exhaustive): "synthesise",
"converge", "what should I do", "sum it up", `/brainstorm done`, "is it
worth", "should we", "what's your call", "ok let's continue", "is there
more value here", any clear question about value/decision/direction.

```markdown
## Synthesis

**Where we agree**: <bullets — only true convergence>
**Where we diverge**: <bullets — and what the divergence reveals>
**Raised by one voice only**: <bullets — each tagged with its source; keep the ones you disagree with>
**Open questions**: <what the user still needs to decide>
**My recommendation**: <one paragraph, opinionated>
**Next concrete step**: <one sentence>
```

Never drop the *one voice only* row — a lone view is what a synthesis drops first.

### Step 4.5 — Arm-eval capture (AUTOMATIC — no action)

The round helper fires capture itself. You do NOT run any `arm-eval-maybe-capture`
command — doing so would double-capture. If the helper printed `arm-eval capture
dispatched`, you may mention it in one line; otherwise say nothing.
→ `references/synthesis-and-capture.md` — read when asked about the row or the capture.

---

## Step 5 — Save Mode (`/brainstorm save <sid> <round> "<insight>"`)

**Read `references/save-mode.md` first.** Validate that sid and round exist; write topic and
insight with the `Write` tool and pipe them on stdin — never interpolate user-supplied content
into the bash command. A save is a store write: after a compaction, do not repeat it on
inference.

---

## Notes

No memory writes (save only when the user says "save this"); never rank the LLMs — present them as peers.

---

## Reference files

This skill's canonical flow is above. The files below cover specialised
situations — read them only when the trigger applies.

| File | Summary | Read when |
|---|---|---|
| `references/flags.md` | Every brainstorm-round flag, the two-voice profile table, and arch / focal-artifact behaviour. | Any flag beyond a bare topic (mandatory). |
| `references/rendering.md` | Step 3 rendering - per-provider state table, warning and info lines, error UX, debate block pointer. | Step 3 (mandatory). |
| `references/save-mode.md` | Save mode - capturing a keeper insight from a prior round through the stdin-file pattern. | `save` mode (mandatory). |
| `references/host-tools.md` | Host tools, provider check, long runs, Windows. | VS Code; long runs. |
| `references/input-acquisition.md` | Where a skill's arguments come from on any host, and what to do when there are none. | Reading $ARGUMENTS on a host that does not substitute it, or deciding what empty input means at a site. |
| `references/artifact-context.md` | Why --with-artifact beats more architecture context, what the policy pack attaches, and the context budgets. | Overriding arch auto-attach, or why the artifact is sent. |
| `references/debate-round.md` | Step 3 debate rendering — the debate block template and the debateSkipped reasons and skipped-block template. | Non-empty `debate` or non-null `debateSkipped`. |
| `references/synthesis-and-capture.md` | Why the synthesis keeps a one-voice-only row (dated A/B), and how the automatic arm-eval capture behaves. | Asked about the one-voice row or the capture. |
| `references/worktree-preflight.md` | Worktree preflight remedy — the skills:hydrate npm script to add when a linked worktree lacks the tooling tree. | `MODULE_NOT_FOUND` in a worktree and no hydrate bootstrap. |

— end of /brainstorm —
