---
summary: Symbol catalogue.
---

# Step 0.5 — Architectural-memory catalogue (--scope=full only)

When `--scope=full`, fetch the repo's symbol catalogue from architectural
memory (if populated) and inline a "Symbol catalogue" section into the
prompt context (POSIX shell only) — it lets the auditor catch cross-file duplication that
diff-scope cannot see.

```bash
# .audit/ is gitignored — a fresh checkout or new linked worktree lacks it, and the redirect fails first.
mkdir -p .audit
# Any failure below (a command, the JSON, or an {"ok":false} envelope such as RPC_ERROR — exit stays 0) ends as "no catalogue".
rm -f .audit/symbol-catalogue.json .audit/active-refresh.json
TOPN="${ARCH_AUDIT_FULL_TOPN:-200}"    # Read JSON with node, never jq (not in check-deps).
if node scripts/cross-skill.mjs resolve-repo-identity > .audit/repo-identity.json &&
   node scripts/cross-skill.mjs get-active-refresh-id --repo-uuid "$(node -p "require('./.audit/repo-identity.json').repoUuid")" > .audit/active-refresh.json &&
   REFRESH_ID=$(node -p "const r=require('./.audit/active-refresh.json');r.ok===false||r.cloud===false?'':(r.refreshId||'')") && [ -n "$REFRESH_ID" ] &&
   node scripts/cross-skill.mjs list-symbols-for-snapshot --json "{\"refreshId\":\"$REFRESH_ID\",\"limit\":$TOPN}" > .audit/symbol-catalogue.json &&
   node -e "process.exitCode=require('./.audit/symbol-catalogue.json').ok===false?1:0"
then :; else rm -f .audit/symbol-catalogue.json; echo "arch-memory: no catalogue (cloud off, no snapshot, or RPC_ERROR)" >&2; fi
```

Read `.audit/symbol-catalogue.json` and format the rows as a `## Symbol catalogue (top N by domain)` section
with `(domain alphabetical, symbol_name alphabetical)` ordering. Note
truncation in the section header if `count == limit`.

The recipe handles the skip states itself (no `.audit/symbol-catalogue.json` ⇒ omit the
section). Advisory — never fail the run.

This step is read-only/idempotent (it rewrites files under `.audit/` only).
