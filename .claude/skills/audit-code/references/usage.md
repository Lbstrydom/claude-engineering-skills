---
summary: Flags.
---

# Usage

```
/audit-code <plan-file>              # audit code against plan (--scope diff default)
/audit-code <plan-file> --scope plan # only files mentioned in the plan
/audit-code <plan-file> --scope full # full repo audit
```

**Input**: the plan file path (the spec the code is being audited against). Optional flags:
`--scope diff|plan|full`, `--require <paths>` (must-read files; any not FULL withholds convergence).
