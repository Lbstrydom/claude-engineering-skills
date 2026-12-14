---
summary: Step 6.7 - reading the final-review card: paging, the two ruling axes, stale shas, what each row offers.
---

# Step 6.7 - working the final-review card

Run the command in `SKILL.md` Step 6.7 first and print its stdout verbatim. Read this when the card lists items or an
`axisConflicts` line, or when you need more than its one page.

Omit `--render` to get the versioned JSON instead (`schemaVersion`, `state`,
`counts`, `items`) if you need it programmatically.

**Walking the whole queue** (JSON form) pages by a **keyset cursor** on
`nextCursor`, never an offset → `references/post-push-advisories.md` §6.7 — read
when you need more than the card's one page.

**A ruling on EITHER axis is a label** — `adjudication_outcome` (triage) or
`user_action` (this step's durable override). When the card prints a
`⚠ N finding(s) where the ship-time disposition and the triage ruling disagree
in direction` line (`axisConflicts`), reconcile those by hand; everything else
needs no special handling. Re-running the final reviewer does not erase prior
rulings (`references/post-push-advisories.md` §6.7).

**Advisory only — the reader always exits 0** across its three result states
(`ready` / `disabled` / `unavailable`), emitting empty output when cloud is off
or nothing is pending, and a single line carrying just a diagnostic CODE when
the store is unreachable. A missing label is not a reason to stop a ship.

Treat a stale sha as a reason to skip the card, not to re-render it: the
`--commit` value should be the commit you just made.

The card offers `accepted`/`dismissed` for unadjudicated findings, `accepted`
only for a fixed-but-unlabelled one (a shipped fix implies the finding was
real), and a complete `record-fix` line for an accepted-but-unfixed one. **You
choose which finding a commit fixed** — the card lists candidates and their
commands, and infers no attribution from "a file changed". Output is bounded
(10 items) with a pointer to `final-review-stats --worksheet` for the full
queue.
