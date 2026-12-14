---
summary: Step 4.5 — prove a new guard red-then-green: procedure, negative controls, vacuous-pass guard.
---

# Proving a new guard — Step 4.5

For each finding fixed **with a new test, assertion or contract**:

1. Revert the fix (the fix only — not the test).
2. Run → **confirm RED**, and read the failure text: it must name the actual
   defect, not fail for an unrelated reason.
3. Where the fix closes **independent** failure modes, revert them **one at a
   time**. Two defects on one line mask each other — that is how a container
   health check shipped broken for months, each bug making the other invisible.
4. Restore → confirm GREEN. Record that you ran it, and what the red said.

A before/after observation of a pre-existing defect is **not** a negative control.
An "expect empty" assertion needs a vacuous-pass guard (one assertion proving the
probe can find something it must find). When the check itself fails, suspect the
instrument first. A guard worth keeping past this session gets the
`examples/contract-test-scaffold.md` skeleton (disposition + retirement fields).
→ `references/verification-discipline.md` §3, §5.
