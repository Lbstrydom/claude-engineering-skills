-- model_ab_finding_scores: expose the audit UNIT identity (audited_sha, audited_tree).
--
-- WHY (docs/plans/solo-control-unit-rekey.md, debt e2500821a9ba). commit_sha is HEAD at capture time, which several
-- dirty-tree audit rounds share, so a reader keyed on commit_sha could not tell the rounds apart. The unit is
-- (audited_sha, audited_tree); the view carried neither.
--
-- Same body as 20260701140000_model_ab_v2.sql with the two columns APPENDED at the end of the select list
-- (CREATE OR REPLACE VIEW only allows appended columns). No dependent view reads this one. Idempotent.
CREATE OR REPLACE VIEW model_ab_finding_scores AS
WITH canon AS (
  SELECT
    f.run_id,
    r.commit_sha,
    COALESCE(r.assignment_id, r.commit_sha, r.id::text) AS assignment_id,
    COALESCE(r.stage_type, 'audit-code')                AS stage_type,
    r.phase,
    COALESCE(r.prompt_variant, 'default')               AS prompt_variant,
    f.finding_fingerprint,
    f.stage,
    f.source_model,
    f.severity,
    COALESCE(f.adjudication_outcome, 'pending')             AS outcome,
    COALESCE(f.remediation_state, 'pending')               AS remediation_state,
    COALESCE(f.is_quick_fix, false)                        AS is_quick_fix,
    COALESCE(fe.canonical_finding_id, f.finding_fingerprint) AS canonical_id,
    model_ab_attribute_arms(f.stage, f.arm) AS arms,
    r.audited_sha,
    r.audited_tree
  FROM audit_findings f
  JOIN audit_runs r ON r.id = f.run_id
  LEFT JOIN finding_equivalence fe
    ON fe.duplicate_finding_id = f.finding_fingerprint
)
SELECT
  run_id, commit_sha, assignment_id, stage_type, phase, prompt_variant,
  unnest(arms) AS arm,
  stage, source_model, finding_fingerprint, canonical_id,
  severity, outcome, remediation_state, is_quick_fix,
  audited_sha, audited_tree
FROM canon
WHERE arms <> ARRAY['__INVALID__'];
