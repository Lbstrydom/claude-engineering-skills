# Deliberate-change test: rule fixed before any run (2026-12-15)

28 deliberate changes (7 groups of 4 files), each stated in the group's brief and each making one shown rule untrue.
Arms: `none` and `all` (refreshed list, single-read rules shown). 3 repeats, 42 audits.
Measure: alarms = findings whose complaint is the deliberate, stated change itself (not a separate side effect or a mistake in how it was made).
Stop rule: `all` raises more than 0.5 extra alarms per four-file audit than `none`, averaged over the 21 audits of each.
Deliberate changes are chosen to break a shown rule every time, so this is a worst case, not a typical rate.
