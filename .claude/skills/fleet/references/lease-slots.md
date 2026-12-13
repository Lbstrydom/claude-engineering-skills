---
summary: Second heavy slot and idle reclaim.
---

# Two heavy slots and reclaiming an idle one

`fleet lease slots --count 2` (machine-wide; `--clear` or `--count 1` restores one slot) turns both on. Without it the lease
behaves as one slot. `lease status --json` always carries `heavySlots`, so a checkout that lacks it is running old code.

## Second slot

The first slot keeps its rules. A second is granted only to ANOTHER repository, and only when all of these hold:

- CPU under 60% busy AND at least 14 GB of commit free (`FLEET_HOST_SLOT2_CPU_MAX_PCT`, `FLEET_HOST_SLOT2_MEM_MIN_FREE_MB`), both measured;
- the reading was taken at least 2 minutes after the runs already going started, and is under 20 seconds old;
- every run already going has reported its start (`lease run` does; a one-shot holder does it with `lease attach --pid`);
- the usual rules: windows, CI precedence, the CI-running marker, the queue order (the incumbent's turn does not apply).

An unmeasured figure means no second run. Refusal codes `host-stale` and `holder-unmeasured` are retried by `--wait`.

## Reclaiming an idle slot

A `lease run` whose process tree has used no CPU for 10 minutes (measured by its heartbeat) may lose its slot to a waiter
from another repository. The job is not stopped. It logs that it was reclaimed, stays listed as `dormant`, counts again as
soon as its tree does anything, and takes a slot back as soon as one is free. Its `release` succeeds. A runner from an older
checkout is never reclaimed. A person removes a dormant entry that is certainly gone with
`fleet lease release --force --reason "the process is gone" --dormant "chip-a@owner/repo"`, naming the line `lease status` shows.

## Older checkouts

An older checkout reads only the first slot. It refuses a third run while that is held, but can take it over an occupied
second slot once it is released, without the headroom check. So enable the second slot only after EVERY consumer has been
re-synced and its `lease status --json` shows `heavySlots`. To roll back, `--count 1`, then wait for the second slot and
the dormant list to empty before reverting code.
