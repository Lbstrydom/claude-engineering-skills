---
summary: Every brainstorm-round flag, the two-voice profile table, and arch / focal-artifact behaviour.
---

# Brainstorm-round flags

**Read-only/idempotent** (re-run after a compaction).

| Flag | Default | Meaning |
|---|---|---|
| `--with-gemini` | — | Force the Gemini leg in; a no-op on the public default, meaningful on Azure |
| `--no-gemini` / `--openai-only` | off | Just the OpenAI voice — on Azure this also drops `azure-claude` |
| `--models <csv>` | profile-dependent (below) | Explicit list, honoured verbatim; `--no-gemini` still reduces it to `openai` |
| `--openai-model <id>` | `latest-gpt` | OpenAI sentinel or concrete ID |
| `--gemini-model <id>` | `latest-pro` | Gemini sentinel or concrete ID |
| — | — | `azure-claude` has no model flag: it calls the deployment in `AZURE_FOUNDRY_CLAUDE_DEPLOYMENT` |
| `--debate` | off | Run a SECOND round where each model reacts to the other's response. Doubles cost (~$0.05) and ~10s. Only meaningful when 2 providers AND both succeed in round 1. |
| `--depth <tier>` | auto | Prose length asked for: `shallow` (150–250 words) / `standard` (250–500) / `deep` (600–1000). The output ceiling is derived from that plus reasoning headroom. Auto-promote to `deep` when topic mentions architecture/schema/migration/refactor/design/"how should we structure"/"what's the best approach". |
| `--continue-from <sid>` | — | Resume from prior session id (assembles prior rounds as context per token budget). |
| `--with-context "<text>"` | — | Additional context (repeatable; max 8000 chars per flag, 24000 total). |
| `--with-arch` | auto | Force-attach the repo's `AGENTS.md` `## Architecture` section so the external LLMs share Claude's codebase grounding. |
| `--no-arch` | auto | Force-skip architecture context — unanchored greenfield ideation. |
| `--with-artifact <path>` | — | Attach the **focal artifact** — the plan/diff/module the topic is actually about; secrets redacted, cut to a shared ~3K-token budget. Repeatable. Auto-attaches the policy pack. Sensitive paths are refused, never sent. |
| `--no-policy` | off | Suppress the auto-attached policy pack (artifact only). |

**Which two voices you get depends on the profile** — the default is "two
independent views", and which two is not a constant:

| Profile | Default `--models` | Why |
|---|---|---|
| Public (`OPENAI_API_KEY` etc.) | `openai,gemini` | Two vendors, genuinely independent |
| Azure work profile (`AZURE_OPENAI_ENDPOINT` set) | `openai,azure-claude` | There is no Gemini in an Azure tenant; Foundry Claude is the substitute, the same one the final reviewer makes |

On Azure, say plainly in the synthesis that the second voice is Claude on
Foundry: it has no conversation history and its own system prompt, so it is a
separate view — but it is **not** the cross-vendor independence the public pair
gives, and you should not present it as one.

**Architecture context** auto-attaches on architecture-intent topics; `--with-arch`
/ `--no-arch` force it on/off and are mutually exclusive (the helper errors if both
are passed). → `references/artifact-context.md` §Architecture context — read when
deciding whether to override the auto-attach.

**Focal artifact (`--with-artifact`) — reach for this first.** **Whenever the topic
concerns something that already exists, pass `--with-artifact <path>`.** Do not
paraphrase it into the topic; point at it. This is the single highest-value flag in
the skill. It also auto-attaches the repo **policy pack** (`--no-policy` suppresses
it). → `references/artifact-context.md` §Why the focal artifact comes first /
§The policy pack / §Budgets — read when the user questions why the artifact (not more
architecture) is attached, or what the policy pack and budgets contain.

`--with-artifact` is an **egress seam** — it reads an operator-supplied
path and sends it to the selected providers (public: OpenAI and Gemini; Azure: OpenAI and Foundry Claude). Sensitive paths, symlinks resolving
to sensitive targets, and symlinks escaping the repo are refused and
reported, never sent; secrets inside a permitted file are redacted. A
refusal never aborts the round — the other artifacts still go, and the
refusal is surfaced (contract: `tests/brainstorm-artifact-context.test.mjs`).

## Save mode

`/brainstorm save <sid> <round> "<insight-text>"` — record a keeper insight
from a prior round into `.brainstorm/insights/<topic-slug>/`. Required:
sid + round (which the skill prints in §Step 3). Procedure: §Step 5.

## Notes (repo binding and cost)

- **Repo-bound in v1** — this skill works only when invoked from a repo
  that has the synced helper bundle (audit-loop, wine-cellar, ai-organiser).
  Standalone install is a v2 task.
- **Cost** — kickoff message includes a pre-call ceiling; final cost is
  in the JSON's `totalCostUsd`. Typical round: $0.001–$0.05.
- **No memory writes** — brainstorming is conversational scaffolding, not
  durable state. Don't save to memory unless the user explicitly says
  "save this".
- **Anti-pattern**: do not rank the LLMs ("Gemini gave the best answer").
  Present them as peers; the user judges.
