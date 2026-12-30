---
summary: Every /fleet verb with its flags - the full command syntax behind the SKILL.md synopsis.
---

# /fleet command syntax

```
Usage:
  /fleet status [--json] [--all] [--fetch]       # morning view; read-only
  /fleet start --task "..." [--paths a,b] [--task "..." [--paths c]]...
  /fleet claim --id <id> --intent "..." --paths "a/**,b.mjs" [--base <branch>] [--worktree <path>] [--override] [--host-session <id>]
  /fleet add <branch|#PR> | --all [--id <id>]    # adopt work that already exists
  /fleet ready | touch [--id <id>]               # mark ready at HEAD / renew lease
  /fleet next [--id <id>]                        # what this session should do now
  /fleet watch [--after <cursor>] [--id <worker>]... [--minutes <1-240>] [--json]  # needs the coordinator; --after waits
  /fleet release [--id <id>] [--abandoned]       # retire a claim now
  /fleet archive-check [<id|branch|path>]        # what removal would lose
  /fleet prune [--apply [--remote] [--include-fresh]]  # removable with nothing lost
  /fleet archive <worktree|branch|id> [--apply] [--discard-ignored] [--include-fresh]  # snapshot to an archive/* tag, remove
  /fleet handover winddown [--repo <path>]... [--scheduler-snapshot <file>]  # BEFORE prepare
  /fleet handover prepare [--repo <path>]... [--scheduler-checked] [--winddown-waived "<why>"]  # to another account
  /fleet handover receive --from <json> [--dry-run] [--allow-older]  # in the NEW account
  /fleet directive --to <id|all> --kind <k> --reason <r> [--ref] [--note] | --list | --ack <id> --outcome done|declined
  /fleet decision record --scope <s> [--to <id>] --words-file - | revoke <id> --words-file - | list  # user's words, stdin
  /fleet propose --what "..." --where "..." --why "..." [--evidence "..."] [--theme <slug>] [--blocked-by <#PR|branch>]
  /fleet proposal <id> --folded <session> | --queued <reason> | --declined <reason> | --done <PR>  # set its outcome
  /fleet proposals [--all]                       # the findings queue by theme
  /fleet lease acquire [--kind <k>] [--for <1-180>] [--pid <n>] [--token <t>] [--note "..."]  # a heavy slot
  /fleet lease attach --pid <n> | release [--end-turn] [--force --reason "..."] | status | log | wait
  /fleet lease announce --kind quiet|ci --until <iso|+Nm> [--over-held] | --clear-window | peak --hours "..."
  /fleet lease grant --window <id> --until <t> [--to <r>] | turn --minutes <n> | run [--wait <m>] -- <cmd>
  /fleet hold on [--reason "..."] [--notify] | off [--note "..."]
  /fleet repair --quarantine <file>
  /fleet land [--select a,b] [--dry-run [--tier <t>]] [--include-stale]  # one test run
  /fleet land --approve <trainId> [--accept-rerun] [--accept-guard <dec>] [--serial]
  /fleet land --ship-batch | --approve|--resume <trainId> --ship-batch
  /fleet land --rollup [--hold a,b] | --approve|--resume <trainId> --rollup  # ONE PR per batch
  /fleet land --confirm|--reconcile|--resume|--abandon <trainId>
  /fleet restack [<branch>] [--onto <ref>] [--from <oid>] [--replace]
```

