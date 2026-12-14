---
summary: The list and add sub-commands.
---

# Sub-commands: LIST and ADD

LIST is **read-only/idempotent** (re-run after a compaction). ADD's
`add-persona` is **side-effecting**: never re-run or skip on inference; if this
session's own output does not show it completed, stop and report.

## Sub-command: LIST

**Usage**: `list [url]`

Resolve the URL in order: positional argument → `PERSONA_TEST_APP_URL` env →
ask the user.

**Validate the URL before it reaches a shell.** It is user- or env-derived, and
double quotes do **not** neutralise `$(…)` or backticks — the same defect class
as the ADD payload below. Parse it with `new URL(value)` and reject it outright
if the parse fails or the string contains any of `` $ ` " \ ; | & < > ( ) ``, a
space or a newline. Only a value that survived that check is substituted below:

```bash
node scripts/cross-skill.mjs list-personas --url "<validated url>"
```

Response `{"ok": true, "cloud": true|false, "rows": [/* persona_dashboard rows */]}`
(graceful no-op when cloud is off). Render a `PERSONA ROSTER — <app_name or url>`
table (NAME · LAST TESTED · VERDICT · SESSIONS) sorted **never-tested first,
then oldest last-tested**, then one `SUGGESTION:` line naming who to run next.

STOP — do not proceed to the test phases.

---

## Sub-command: ADD

**Usage**: `add "<name>" "<description>" <url> [app name]`

Parse from `$ARGUMENTS` after `add`:

<!-- host-contract: input-acquisition; grammar=subcommand; empty=ask-and-stop -->
_This site: `subcommand` — name, description and url are required; a missing one prints usage and stops rather than registering a partial persona._

1. **name** — first quoted string
2. **description** — second quoted string
3. **url** — URL following the quoted strings
4. **app_name** — everything after the URL (optional)

If name, description, or url is missing, output usage and STOP.

Upsert (idempotent on `name + app_url`). **Write the payload to a file with the
editor, then pass the file — never interpolate the user's strings into a shell
argument:**

```bash
# 1. With the Write tool (NOT a shell heredoc), write a NEW file per invocation,
#    .audit/add-persona-SUFFIX.json, SUFFIX being 8 random hex characters, so a
#    concurrent ADD in this worktree cannot overwrite it:
#    {"name":"…","description":"…","appUrl":"…","appName":null}
# 2. Pass the PATH. Do not pipe the file: Windows PowerShell 5.1 re-encodes a
#    pipe to a native command and corrupts non-ASCII text.
node scripts/cross-skill.mjs add-persona --payload-file .audit/add-persona-SUFFIX.json
```

Delete the file once the command reports success.

Do not substitute `--name`/`--description`/`--url` flags — they put the free
text back on the command line. → `references/shell-safe-payloads.md` §ADD — read
when asked why a file, or tempted to inline the strings.

Response `{"ok": true, "cloud": ..., "personaId": ..., "existed": bool}`.
Report success with `personaId`. STOP.

