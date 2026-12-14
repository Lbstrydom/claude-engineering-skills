---
summary: The two 2026-08-03 briefs whose named command failed silently, and the pickaxe case still live in this repo.
---

# Why a second method: the failure this skill prevents

Both 2026-08-03 briefs named a specific command. In both cases the named
command fails **silently** on the exact question being asked — it returns a
confident, well-formed, wrong answer rather than an error.

| Prescribed | Why it fails silently |
|---|---|
| `docker image inspect --format '{{.Size}}'` | Under the containerd snapshotter this returns *content* size, not the *disk usage* figure the claim cited. They differ by 3.6x. Following the brief would have produced a rigorously-derived false contradiction. |
| `git log -S 'python3 make g++'` | The commit removed the string from a `RUN` line and re-added it verbatim in a comment. Net occurrence count unchanged, so `-S` reports nothing. A reader reproducing the stated method would conclude the change never happened. |

Both over-specified *how* and under-specified *what quantity is in question*.

> The pickaxe case is **live in this repo**. `scripts/explain-history.mjs` ran
> `git log --all -S <topic>` as its content search. Measured on 2026-08-04:
> `-S 'runJsonLinesAsyncStrict'` → 18 commits; `-G` on the same symbol → 35.
> Seventeen commits that touched lines containing the symbol were invisible to
> the tool this repo ships for answering "have we touched this before?" Pass C
> (`-G`, `source: git-touched`) was added the same day.

