---
summary: Deciding a prior finding is resolved - fixed, still_broken or inconclusive, and the three things that never prove a fix.
---

# Is it fixed?

A prior finding ends a round in one of three states, printed as
`[lifecycle] verdicts: n fixed · m still broken · k inconclusive`:

| Verdict | Meaning |
|---|---|
| `still_broken` | the round raised it again |
| `fixed` | not raised again, **and** its pass re-read every affected file whole this round |
| `inconclusive` | anything else: the pass failed or was partial, a file was cut, windowed or omitted, moved or deleted. It stays open |

**Never proof of a fix**: a missing line, a closed ticket, or an unrelated passing
test. If code moved, follow it (the reason names the new location) and check it there.
When you close a finding by hand, use the same three words.
