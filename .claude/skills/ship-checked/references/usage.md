---
summary: Flags and arguments.
---

# `/ship-checked` usage

**Effect: read-only/idempotent** — re-run after a compaction.

| `/ship-checked` + | Effect |
|---|---|
| (nothing) | sync docs + commit + push |
| `docs/plans/<name>.md` | also update that plan before committing |
| `--no-tests` | skip pre-push tests (override; logged in `ship_event`) |
| `--ignore-p0` | push despite an unresolved persona-test P0 finding |
| `--skip-ux-lock` | push despite an unlocked recent UI fix |
| `--train [--waive n,…] [--allow-unaudited n,…] [--end-of-day]` | land a batch of ship-ready PRs in one action (runbook: `train-mode.md`) |

The three override flags are honoured only when the **user** passes them; see
Step 0.5f's override handling. Never add one on the skill's own initiative to get
past a red gate — that is the gate working.

The arguments are an optional path to a plan file to update
(e.g., `docs/plans/<name>.md`). How they are read on any host:
`input-acquisition.md`; the empty-input rule is in SKILL.md §Usage.
