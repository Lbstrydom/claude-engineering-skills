---
summary: Why ADD and record-correlation payloads go through a Write-tool file, never a shell-quoted --json string.
---

# Shell-safe payloads — why a file, never a quoted argument

Applies to `/persona-test add` (the `add-persona --payload-file` recipe) and the
Phase 6b manual-repair `record-correlation --payload-file` recipe.

## ADD — why a file

> **Why a file.** `name` and `description` are free text the user typed. An
> apostrophe — *"Pieter's tasting notes"* — closes the surrounding `'…'` and the
> rest of the value is handed to the shell as command text; the same input can
> break the JSON quoting inside it. This is the identical class the ledger
> writer already documents ("write it with the `Write` tool, never as a shell
> string"), where the workaround people reached for was stripping apostrophes
> out of their own prose to satisfy a quoting rule. A file has no shell in the
> loop, so the value stays the value.
>
> Do not reach for `--name`/`--description`/`--url` instead — those put the
> same free text back on the command line and reintroduce exactly this defect.

`--payload-file` is used rather than `cat file | node …`: Windows PowerShell 5.1
decodes the file and re-encodes the pipe (ASCII by default), so a name such as
`José` arrives corrupted. The CLI reads the path as UTF-8 itself. One file per
invocation, so two concurrent sessions cannot submit each other's payload.

## Manual correlation repair — why a file

**Never inline free text into a shell-quoted `--json '...'` string** — `matchRationale`
and other text fields come from model-composed or persona-observed prose that
can contain quotes or shell metacharacters. Always write the payload to a JSON file with the **Write tool** — never a
shell heredoc (same convention as the `add-persona` recipe above) — and pass
its path via `--payload-file`. Session artifacts live
under `.audit/`, never `/tmp/` (the two disagree on Windows — see the `.audit/`
vs `/tmp/` note elsewhere in this repo).
