---
summary: Save mode - capturing a keeper insight from a prior round through the stdin-file pattern.
---

# Step 5 — Save Mode (`/brainstorm save <sid> <round> "<insight>"`)

A save is **side-effecting**: after a compaction, never re-run or skip on inference: if this session's own output does not show it completed, stop and report the observed state.

User wants to capture a keeper insight from a prior round. Validate the
sid and round exist (the helper checks too) then invoke the helper's
`save` subcommand using the same stdin-file pattern as Step 2 (per
§16.A — never interpolate user-supplied content into the bash command):

1. `SID=$(date +%s%3N)` — fresh tmp ID for the save invocation files
2. Use `Write` to create three files in `.claude/tmp/`:
   - `save-$SID-topic.txt` — the original topic from the round you're saving from (look it up in the rendered-history or pass through verbatim)
   - `save-$SID-insight.txt` — the user's insight text verbatim
3. Build the combined stdin file with the `---END-TOPIC---` delimiter:
   ```bash
   cat .claude/tmp/save-$SID-topic.txt > .claude/tmp/save-$SID-combined.txt
   printf '\n---END-TOPIC---\n' >> .claude/tmp/save-$SID-combined.txt   # own line even if the topic has no final newline
   cat .claude/tmp/save-$SID-insight.txt >> .claude/tmp/save-$SID-combined.txt
   ```
4. Invoke the helper — `$ROUND_SID`/`$ROUND_NUM` are the sid/round of the
   *existing* brainstorm round you're saving from, not the fresh tmp `$SID`
   above; `--tags` is optional, a comma-separated list:
   ```bash
   cat .claude/tmp/save-$SID-combined.txt | node scripts/brainstorm-round.mjs save --sid $ROUND_SID --round $ROUND_NUM --topic-stdin --insight-stdin
   ```
5. Clean up: `rm -f .claude/tmp/save-$SID-*`
6. Report the result path to the user (`{ok:true, path, slugUsed}` JSON
   from the helper) — include the slug so they know where the file lives.
