# Requirements Map — claude-engineering-skills

_Generated from `.requirements/ledger.json` — 8826 requirement(s) across 602 file(s). Do not hand-edit; regenerate with `node scripts/requirements.mjs render`._

## At a glance

```mermaid
pie title Active invariants by kind
  "security" : 355
  "safety" : 1035
  "correctness" : 1606
  "behavioural" : 869
  "persistence" : 410
```

| Status | Count |
|---|---|
| 🟢 active — enforced by /audit-code | 4275 |
| 🟡 needs-review — awaiting your call | 123 |
| ⚪ inferred-only — refine backlog | 4428 |

⚠ The gap pass did not assess 99 requirement(s): for them "no gap" is unknown, not true. Run `node scripts/requirements.mjs reassess-gaps`.

## 🟡 Needs review (123)

| Gap | Assertion | Files |
|---|---|---|
| observed-but-unintended | Displayed ledger statements are limited to 280 characters and are not secret-redacted. | scripts/lib/dashboard/collect-telemetry.mjs |
| contradictory | A present quickfix snippet resolves to suppress when its first matching line or the preceding line contains quickfix-hook:ignore. | scripts/learning/backfill-outcomes.mjs |
| observed-but-unintended | Provider output is truncated to 400 characters before its shape is validated and cached. | scripts/lib/arch-memory/normalize-intent.mjs |
| observed-but-unintended | Touched debt matching normalizes path separators and accepts exact matches or suffix matches in either direction. | scripts/debt-pr-comment.mjs |
| observed-but-unintended | --no-gemini and --openai-only both restrict the effective provider list to OpenAI. | scripts/brainstorm-round.mjs |
| contradictory | If cloud storage is disabled, incident refresh exits successfully without indexing incidents. | scripts/security-memory/refresh-incidents.mjs |
| contradictory | A quickfix snippet absent from an existing target file resolves to accept. | scripts/learning/backfill-outcomes.mjs |
| observed-but-unintended | A resolved embedding create call is classified as verified without inspecting its response body. | scripts/lib/azure/embed-discovery.mjs |
| observed-but-unintended | Triage findings sort unknown severities before HIGH, MEDIUM, and LOW, then sort equal severities newest first. | scripts/learning/weekly-review.mjs |
| observed-but-unintended | An execution with delete failures reports those failures separately while returning success. | scripts/lib/install/transaction.mjs |
| contradictory | A refresh holder is stale only when its calculated age exceeds the staleness threshold. | scripts/symbol-index/refresh-lock.mjs |
| observed-but-unintended | Cloud persistence is reported as persisted when a cloud run ID exists, regardless of the completion write outcome. | scripts/lib/audit/run-persistence.mjs |
| observed-but-unintended | JSON setup output retains the original values in the remove delta bucket. | scripts/lib/shared-cloud-config.mjs |
| contradictory | Retry selection treats a store-reported successful arm as already done. | scripts/bakeoff-collect.mjs |
| contradictory | Merging preserves a manual domain with an empty dependency list as an output key. | scripts/lib/observed-deps.mjs |
| contradictory | A repository without an active refresh pointer returns its embedding metadata with an empty snapshot pointer. | scripts/lib/store/arch/snapshots.mjs |
| contradictory | When no database pool is available, the RLS check reports a skip and exits 0. | scripts/check-rls.mjs |
| contradictory | The skill-description CLI exits with status 2 for unknown flags, positional arguments, a missing skills directory, or no discovered skills. | scripts/check-skill-descriptions.mjs |
| contradictory | A reviewer exit status of 124 is classified as retryable with category hard-deadline. | scripts/lib/bakeoff/spawn.mjs |
| observed-but-unintended | Caught non-abort errors without an HTTP status are returned as malformed. | scripts/lib/brainstorm/openai-adapter.mjs |
| observed-but-unintended | A debt entry is touched when an affected path equals or is a suffix of a changed path, or vice versa. | scripts/debt-pr-comment.mjs |
| observed-but-unintended | Nearby context uses the first occurrence of the candidate text in fullFileText when present, otherwise the diff window. | scripts/lib/quickfix-patterns.mjs |
| contradictory | LLM errors with an explicit category retain their supplied category and retryability. | scripts/lib/robustness.mjs |
| observed-but-unintended | Malformed friction records and records without a string message count as errors and are not retained during a non-dry-run rewrite. | scripts/learning/backfill-outcomes.mjs |
| contradictory | An unselected adjacency wave or unavailable diff contract produces not-applicable unless an internal error occurred. | scripts/lib/audit/adjacency-state.mjs |
| observed-but-unintended | An empty or non-array justification input still clears existing justifications when the database is available. | scripts/lib/store/arch/symbols.mjs |
| contradictory | A fixed finding last seen in the latest session is pending verification; a fixed finding last seen in an older session is open when observed. | scripts/lib/store/persona-outcomes.mjs |
| observed-but-unintended | --adopt --dry-run still executes the normal ledger-seeding flow. | scripts/setup-postgres.mjs |
| contradictory | HTTP 429, 500, 502, 503 and 504 LLM errors are classified as retryable. | scripts/lib/robustness.mjs |
| observed-but-unintended | An evaluate journey step is a no-op, and its action label records the declared scriptId. | scripts/persona-consistency-run.mjs |
| contradictory | An edge with a preset anchor retains that anchor and uses it as its sole anchor ancestor. | scripts/lib/nav/model.mjs |
| contradictory | With default settings and at least five seed-ON runs, a usable median above 30% must yield FLIP_TO_ON; otherwise it must yield HOLD. | scripts/cache-hitrate-check.mjs |
| observed-but-unintended | Malformed friction records and records without a string message count as errors and are not retained in the rewritten fallback file. | scripts/learning/backfill-outcomes.mjs |
| contradictory | An active snapshot lookup returns null when cloud storage is disabled or the repository does not exist. | scripts/lib/store/arch/snapshots.mjs |
| observed-but-unintended | Deferral suggestions classify findings as in scope when an affected path and a changed path contain one another. | scripts/lib/debt-capture.mjs |
| contradictory | Device lists must discard empty entries and duplicates while preserving the first occurrence order of valid preset names. | scripts/lib/device-presets.mjs |
| contradictory | A reobserved fixed finding labeled from an older session and any reobserved stale finding are open. | scripts/lib/store/persona-outcomes.mjs |
| observed-but-unintended | Migration dry-run still ensures the ledger exists and has row-level security enabled. | scripts/setup-postgres.mjs |
| observed-but-unintended | The digest collapses whitespace runs within extracted regions, including whitespace inside literals. | scripts/lib/audit/tiered-shadow-contract-digest.mjs |
| contradictory | A disabled final-review result or a well-formed ready result with a non-positive actionable total renders an empty card. | scripts/lib/final-review-credit.mjs |
| observed-but-unintended | A non-ENOENT failure discarding a staged temporary file is reported as a degradation and does not block journal cleanup. | scripts/lib/install/transaction.mjs |
| contradictory | An interrupted test run exits with the conventional signal-derived code rather than reporting a pass. | scripts/run-tests.mjs |
| observed-but-unintended | A completed verify report does not exit nonzero solely because acceptance criteria failed. | scripts/ux-lock-run.mjs |
| contradictory | A repository without an active refresh pointer returns its embedding metadata with an unpopulated graph and null commit and ownership epoch. | scripts/lib/store/arch/snapshots.mjs |
| contradictory | A disabled final-review result renders no advisory card. | scripts/lib/final-review-credit.mjs |
| contradictory | For an existing quickfix target, a snippet probe shorter than eight characters resolves to no_action. | scripts/learning/backfill-outcomes.mjs |
| observed-but-unintended | --with-gemini adds Gemini if absent, and --no-gemini and --openai-only retain only OpenAI. | scripts/brainstorm-round.mjs |
| observed-but-unintended | The criteria parser CLI exits successfully after parsing a readable file even when the JSON result contains errors. | scripts/lib/plan-criteria-parser.mjs |
| observed-but-unintended | isPathContained compares resolved paths case-insensitively on Windows and macOS. | scripts/lib/path-validation.mjs |
| contradictory | The relocation self-check prints OK and exits successfully before normal CLI validation or skill discovery. | scripts/check-skill-descriptions.mjs |
| contradictory | An unhandled efficacy lint error exits with code 2. | scripts/efficacy-lints-check.mjs |
| contradictory | When cloud storage is disabled, incident refresh exits successfully without upserting incidents or sweeping. | scripts/security-memory/refresh-incidents.mjs |
| observed-but-unintended | A nonempty debt review in LLM mode requires OPENAI_API_KEY, even when all actionable entries would be filtered out. | scripts/debt-review.mjs |
| contradictory | A local arm result is selected for retry if its attempt is excluded or its non-null config digest or plan hash mismatches. | scripts/bakeoff-collect.mjs |
| contradictory | Gitignore transition classification treats identical texts and CRLF-only differences as unchanged before validating markers. | scripts/lib/sync-gitignore.mjs |
| contradictory | Non-empty diff input with no parsed sections returns malformed_diff_header, not an empty result. | scripts/lib/audit/diff-path-map.mjs |
| contradictory | A non-relative file claim is present when it has an exact inventory match or a unique segment-boundary suffix match. | scripts/lib/audit/finding-verification.mjs |
| contradictory | Failed or timed-out extraction produces an unverified graph verdict before other measurements are considered. | scripts/lib/symbol-index/graph-verdict.mjs |
| observed-but-unintended | A blind row marks detail as truncated when the input detail is at least 600 characters long. | scripts/lib/store/campaign.mjs |
| contradictory | Outbound strings containing a NUL byte are returned unchanged by EOL canonicalization. | scripts/lib/sync-eol-pins.mjs |
| contradictory | A refresh holder is stale only when its timestamp age exceeds the staleness budget or it has no valid timestamp. | scripts/symbol-index/refresh-lock.mjs |
| contradictory | Known placeholder rationales are classified as degraded rather than treated as genuine clean gap verdicts. | scripts/lib/requirements/schema.mjs |
| contradictory | The strict subprocess wrapper classifies failures in order: spawn error, timeout, signal, nonzero exit, then excess parse errors. | scripts/lib/subprocess.mjs |
| contradictory | A finite self-reported provider cost takes precedence over token-based pricing and is labeled exact. | scripts/lib/audit/usage-event.mjs |
| contradictory | A strict subprocess timeout throws KILLED_BY_SIGNAL with timedOut and killReason, even when no signal is reported. | scripts/lib/subprocess.mjs |
| contradictory | A stale measurement with no extraction failure or timeout produces an unknown graph verdict. | scripts/lib/symbol-index/graph-verdict.mjs |
| contradictory | An OpenAI completion with no text or whitespace-only text is classified as empty. | scripts/lib/brainstorm/openai-adapter.mjs |
| contradictory | Device lists reject empty or unknown names and deduplicate valid names in first-occurrence order. | scripts/lib/device-presets.mjs |
| contradictory | Whitespace-only diff input produces an empty map, not an invalid map. | scripts/lib/audit/diff-path-map.mjs |
| observed-but-unintended | An unrecognized provider gap class is coerced to none. | scripts/lib/requirements/gap-challenge.mjs |
| contradictory | Fresh importer analysis returns false when reverse traversal finds a changed importer within the depth limit. | scripts/lib/store/arch/imports.mjs |
| contradictory | Usage-event USD and EUR amounts are either both null or both finite nonnegative numbers. | scripts/lib/audit/usage-event.mjs |
| contradictory | A seed-ON cohort with no usable median must yield INSUFFICIENT_SEED_ON_DATA regardless of its size. | scripts/cache-hitrate-check.mjs |
| untested | A persisted false-positive pattern must set auto_suppress only when its accepted plus dismissed count meets learningConfig.minFpSamples and its EMA is below 0.15. | scripts/lib/store/bandit-fp.mjs |
| untested | A false-positive pattern may be marked auto_suppress only when its accepted-plus-dismissed sample count meets learningConfig.minFpSamples and its EMA is below 0.15. | scripts/lib/store/bandit-fp.mjs |
| observed-but-unintended | isPathContained compares resolved paths case-insensitively on Windows and macOS, and case-sensitively on other platforms. | scripts/lib/path-validation.mjs |
| observed-but-unintended | A selected adjudicator sample is marked balanced exactly when both supported triage classes are present. | scripts/lib/model-eval/adjudicator-executor.mjs |
| contradictory | Non-null usage-event USD and recorded-FX EUR costs are finite and nonnegative. | scripts/lib/audit/usage-event.mjs |
| contradictory | For a non-anchor entry point, the edge's primary anchor is a nearest declared containment ancestor, or null if none is found. | scripts/lib/nav/model.mjs |
| contradictory | A gap assessment with a nonempty gap class other than none is not classified as degraded. | scripts/lib/requirements/schema.mjs |
| contradictory | Incident refresh fails when neither the Azure embedding profile nor a Gemini API key is configured. | scripts/security-memory/refresh-incidents.mjs |
| contradictory | A finite extraction time above maxCruiseMs produces a degraded graph verdict. | scripts/lib/symbol-index/graph-verdict.mjs |
| contradictory | With valid inputs and a clean tree, a directly changed file is classified dependent without requiring cloud access. | scripts/lib/store/arch/imports.mjs |
| contradictory | Outbound text is normalized to LF except for destinations ending in .cmd, .bat, or .ps1, ignoring extension case. | scripts/lib/sync-eol-pins.mjs |
| observed-but-unintended | A check's reported exit code is the exit code of its last step, even when an earlier step failed. | scripts/maintenance-checks.mjs |
| contradictory | Purpose-health query windows must be finite integer day counts clamped to the inclusive range 1 through 365, defaulting to 30 days for invalid input. | scripts/lib/store/purpose-health.mjs |
| observed-but-unintended | Successful step records retain an empty freshness array while freshness findings remain in contradictions. | scripts/persona-consistency-run.mjs |
| contradictory | Failure to write a requested drift report exits 2, regardless of the drift status. | scripts/symbol-index/drift.mjs |
| observed-but-unintended | The friction fallback is deleted after a non-dry-run drain when no failed inserts remain. | scripts/learning/backfill-outcomes.mjs |
| observed-but-unintended | Manifest writing skips rewriting when the existing file map and effective layout match, even if metadata differs. | scripts/lib/sync-manifest.mjs |
| contradictory | If the security strategy file is missing, incident refresh exits successfully without database writes. | scripts/security-memory/refresh-incidents.mjs |
| contradictory | SIGINT, SIGTERM, and SIGHUP trigger cleanup and lease release before the process exits with status 130. | scripts/prepush-check.mjs |
| contradictory | Refresh lock liveness uses a parseable heartbeat in preference to the start time and treats missing valid timestamps as stale. | scripts/symbol-index/refresh-lock.mjs |
| observed-but-unintended | The extract subprocess uses the configured hard timeout as an idle timeout, not a total-duration timeout. | scripts/symbol-index/refresh-subprocess.mjs |
| contradictory | An unreadable reviewer result is classified as non-retryable. | scripts/lib/bakeoff/spawn.mjs |
| observed-but-unintended | Evolution refuses to create an experiment when its first matching stored record is killed, promoted, or stale. | scripts/evolve-prompts.mjs |
| contradictory | Fresh importer analysis returns null when the active graph is missing, stale, incomplete or unavailable. | scripts/lib/store/arch/imports.mjs |
| contradictory | A changed gitignore transition whose working file has no managed block is classified mixed. | scripts/lib/sync-gitignore.mjs |
| observed-but-unintended | On a persistence failure, evolution removes an existing global variant arm before attempting to abandon the revision. | scripts/evolve-prompts.mjs |
| contradictory | Purpose-health windowDays must be converted to a floored integer bounded from 1 through 365 before it is used in database queries. | scripts/lib/store/purpose-health.mjs |
| contradictory | An unmeasurable drift snapshot produces an UNMEASURED report and exit 3 without computing a score. | scripts/symbol-index/drift.mjs |
| contradictory | Enabled efficacy lints exit 1 for findings or unverified status when gate is true, and otherwise exit 0. | scripts/efficacy-lints-check.mjs |
| contradictory | The default recommendation is INSUFFICIENT_SEED_ON_DATA when fewer than five seed-ON runs exist or their median is unavailable. | scripts/cache-hitrate-check.mjs |
| contradictory | A changed gitignore transition with malformed markers on either side is classified invalid. | scripts/lib/sync-gitignore.mjs |
| contradictory | A content-filtered OpenAI completion is classified as blocked and its text is discarded. | scripts/lib/brainstorm/openai-adapter.mjs |
| contradictory | When a managed gitignore block already exists, changes outside the block are classified as mixed. | scripts/lib/sync-gitignore.mjs |
| contradictory | Fresh importer analysis returns null rather than independence when graph freshness cannot be confirmed or traversal reaches its depth limit. | scripts/lib/store/arch/imports.mjs |
| contradictory | Failure to load changed files or read the debt ledger causes the debt-comment CLI to exit 1. | scripts/debt-pr-comment.mjs |
| contradictory | A file claim with multiple inventory suffix matches is treated as unknown. | scripts/lib/audit/finding-verification.mjs |
| contradictory | Zero adjacency coverage with an input-bound or parse-failure record produces control-unavailable when the control was selected and did not throw. | scripts/lib/audit/adjacency-state.mjs |
| contradictory | An unavailable debt ledger produces no PR comment and exits successfully with an unverifiable diagnostic. | scripts/debt-pr-comment.mjs |
| observed-but-unintended | Outcome ruling rationale is truncated to 200 characters before secret redaction. | scripts/lib/sanitizer.mjs |
| contradictory | Both path classifiers return path-escapes-repo when the resolved target escapes repoRoot. | scripts/lib/path-validation.mjs |
| contradictory | The RLS diagnostic exits 1 when any public table lacks RLS and exits 0 otherwise. | scripts/check-rls.mjs |
| observed-but-unintended | Outcome detail is truncated to 300 characters before secret redaction. | scripts/lib/sanitizer.mjs |
| contradictory | RLS check query failures exit with status 2 rather than passing the gate. | scripts/check-rls.mjs |
| contradictory | Merged dependencies exclude __proto__, constructor, and prototype as both source and target domains. | scripts/lib/observed-deps.mjs |
| contradictory | When repoRoot is provided, paths resolving outside the repository receive a skip-symlink-escape decision. | scripts/lib/sensitive-egress-gate.mjs |
| observed-but-unintended | Sanitized detail and rulingRationale are truncated to 300 and 200 characters respectively before secret redaction. | scripts/lib/sanitizer.mjs |
| contradictory | A symbol body matching shared secret patterns receives a redact-content decision rather than a send decision. | scripts/lib/sensitive-egress-gate.mjs |
| observed-but-unintended | Human previews and masked JSON deltas replace the first matching DSN password segment with ***. | scripts/lib/shared-cloud-config.mjs |
| contradictory | Symbol bodies on paths classified as sensitive or generated noise receive a skip-path egress decision. | scripts/lib/sensitive-egress-gate.mjs |
| contradictory | After existence checking, a lexically sensitive verdict is rejected as sensitive-path before other classifier verdicts are considered. | scripts/lib/path-validation.mjs |

## 🟢 Active invariants — by kind

### security (355)

| ID | Assertion | Governs |
|---|---|---|
| `REQ-correctness-2efd9ef4` | Repository-scoped persona session reads filter by repo_name and, when supplied, accept only the matching repo_id or a null repo_id. | scripts/lib/store/persona.mjs |
| `REQ-correctness-3086bb94` | A named progress record is emitted only after file admission succeeds. | scripts/symbol-index/extract.mjs |
| `REQ-persistence-83fb1510` | The preflight measurement artifact records trial metadata without storing the fixture prompt or model replies. | scripts/grok-effort-preflight.mjs |
| `REQ-safety-2c6ef8e9` | Presented finding severity, pass, and status tokens must belong to their respective closed sets. | scripts/lib/dashboard/schema.mjs |
| `REQ-safety-3e69a74a` | Stage 2 decisions distinguish pending adjudication and pending security review from reviewer verdicts. | scripts/lib/schemas.mjs |
| `REQ-safety-58dd7afe` | The no-tools option prevents the tool pre-pass from executing repository tools. | scripts/lib/audit/legacy-production-audit.mjs |
| `REQ-safety-73ae816c` | The auditor refuses the entire selected sample if any selected case is unavailable or blocked by the egress gate. | scripts/model-eval-auditor.mjs |
| `REQ-safety-7c301508` | SAST triage requires a readable, valid policy configuration and does not silently substitute a default policy. | scripts/security-triage.mjs |
| `REQ-safety-ad13805d` | The upsert analyzer reports an omitted-scope-identity finding for each explicitly written scope column absent from a nonempty conflict target. | scripts/lib/lint/on-conflict.mjs |
| `REQ-security-033e8818` | Each adjudicator request contains one blind worksheet row rather than a batch of findings. | scripts/campaign.mjs |
| `REQ-security-034d6db8` | An Azure route using bearer authentication configures the route key as the SDK auth token. | scripts/lib/anthropic-client.mjs |
| `REQ-security-037241dc` | Broken final symlinks are submitted for canonical classification rather than treated as absent paths. | scripts/lib/audit/discovery-diff-scope.mjs |
| `REQ-security-038b7a69` | readClassifiedFile returns a failed read-path classification without opening the target. | scripts/lib/path-validation.mjs |
| `REQ-security-03b85f53` | Incident embedding input is passed through secret redaction before it is sent to the embedding provider. | scripts/security-memory/refresh-incidents.mjs |
| `REQ-security-03d3a68c` | Query and parameter-fragment values are redacted unless their key is an allowlisted routing key and their value is at most 32 characters and not secret-shaped. | scripts/lib/store/persona.mjs |
| `REQ-security-04416a76` | A failed convergence lookup is logged with secrets redacted and does not turn a successful audit-run collection into an error. | scripts/lib/dashboard/collect-audit-run.mjs |
| `REQ-security-0614d1d4` | Trailer input validation rejects case-insensitive AI-* keys in a recognized user-supplied trailer block. | scripts/lib/commit-trailers.mjs |
| `REQ-security-068d3d9a` | The destination guard rejects a root whose own directory entry is a symbolic link. | scripts/lib/install/safe-destination.mjs |
| `REQ-security-0722cad7` | By default, outgoing SDK and Bedrock system strings and text blocks are passed through the secret redactor. | scripts/lib/anthropic-client.mjs |
| `REQ-security-0729c7b4` | The Playwright runner resolves an installed local CLI and does not fall back to a package manager that can fetch one. | scripts/lib/playwright-runner.mjs |
| `REQ-security-072b294b` | A nonempty path segment following a decoded authentication-keyword segment is replaced with :param. | scripts/lib/store/persona.mjs |
| `REQ-security-076841ec` | Audit-run detail escapes finding text and displayed run metadata before interpolating them into HTML. | scripts/lib/dashboard/sections/audit-run-detail.mjs |
| `REQ-security-094cd594` | Source containment checks fail if the running source root cannot be canonicalized. | scripts/lib/consumer-repos.mjs |
| `REQ-security-095ba812` | The duplication detector refuses an unsafe audit base revision without scanning. | scripts/lib/audit/duplication-detector.mjs |
| `REQ-security-0adfa178` | Quickfix outcome detection rejects absolute paths, drive-absolute paths, and paths containing a parent traversal segment before filesystem access. | scripts/learning/backfill-outcomes.mjs |
| `REQ-security-0cc58c65` | Audit run metadata and findings queries both receive the supplied repository ID. | scripts/lib/dashboard/collect-audit-run.mjs |
| `REQ-security-0fabaa61` | Drift-exempt paths are considered by indexing filters but not by the general classifyPath predicate. | scripts/lib/sensitive-paths.mjs |
| `REQ-security-12563866` | Debt entry construction redacts secret patterns from detail, section, category, and deferred rationale before returning the entry. | scripts/lib/debt-capture.mjs |
| `REQ-security-12add228` | Replay treats every token after the -- terminator as positional rather than as an option. | scripts/learning/replay.mjs |
| `REQ-security-12cfe9e7` | Aggregated quickfix pattern names cannot modify the result object's prototype. | scripts/lib/learning/quickfix-stats.mjs |
| `REQ-security-138e98a7` | The incident secret gate refuses content containing any configured high-confidence secret match. | scripts/lib/security/secret-classifier.mjs |
| `REQ-security-139e9bb2` | Foundry Claude clients use the resolved Claude route's origin and credential when those values are present. | scripts/lib/openai-client.mjs |
| `REQ-security-146f965b` | The egress boundary blocks visible input rejected by the sensitive-content gate before redaction or provider invocation. | scripts/lib/model-eval/structured-extractor.mjs |
| `REQ-security-1507cadb` | The backend audit rubric instructs reviewers to check tenant or owner scoping on row-scoped reads and writes. | scripts/lib/prompt-seeds.mjs |
| `REQ-security-156f2d53` | Canary loading must reject names containing path separators or '..', a canaries directory whose real path escapes the repo root, and a canary file whose real path escapes that directory. | scripts/lib/persona-test/canary.mjs |
| `REQ-security-15716688` | Extraction rejects sensitive paths and paths whose resolved targets are sensitive before sending files to the model. | scripts/lib/requirements/extract.mjs |
| `REQ-security-15ca3ff9` | Non-refused secret-gate content passes through the shared pattern-based redactor before it is returned. | scripts/lib/security/secret-classifier.mjs |
| `REQ-security-162513c1` | An undeclared URI base is rejected unless it is the %SRCROOT% repository-root sentinel. | scripts/lib/security/sarif.mjs |
| `REQ-security-18011246` | Campaign selection refuses to parse when any discovered JSON config exceeds 256 KiB. | scripts/lib/campaign/config.mjs |
| `REQ-security-1830c50b` | Detector failure findings include only an allowed failure code, substituting INTERNAL for unknown codes. | scripts/lib/audit/duplication-report.mjs |
| `REQ-security-18b32710` | Embedding text is passed through secret redaction before either provider receives it. | scripts/lib/embed-text.mjs |
| `REQ-security-19ab1ac3` | An Azure api-key authentication route sends its Azure credential in the api-key header. | scripts/lib/anthropic-client.mjs |
| `REQ-security-1a64e027` | Exposure detection includes effective anon and authenticated privileges inherited through role membership or reachable by SET ROLE. | scripts/check-rls.mjs |
| `REQ-security-1ad99f23` | Malformed response debug files are written with mode 0600 when newly created. | scripts/brainstorm-round.mjs |
| `REQ-security-1b86c204` | Triage compares classified and opened file identities using exact integer device and inode values. | scripts/security-triage.mjs |
| `REQ-security-1b86e1b3` | The brainstorm topic is redacted before provider calls and the redacted topic is recorded in the envelope. | scripts/brainstorm-round.mjs |
| `REQ-security-1bc23a10` | Secret scanning ignores existing redaction markers without concatenating the text on either side. | scripts/lib/secret-patterns.mjs |
| `REQ-security-1bdca39a` | A nonblank MODEL_EVAL_ALLOWED_PROVIDERS setting rejects candidate providers absent from its comma-separated allowlist. | scripts/lib/model-eval/route-catalog.mjs |
| `REQ-security-1c163413` | SQL identifier quoting rejects empty names and names containing double quotes. | scripts/lib/db/query.mjs |
| `REQ-security-1c72af0b` | Matched text is passed through secret redaction before snippet truncation. | scripts/lib/quickfix-patterns.mjs |
| `REQ-security-1d8a7d9f` | Each model-evaluation message is checked for secret-shaped content and sensitive path mentions before transport dispatch. | scripts/lib/model-eval/provider-adapter.mjs |
| `REQ-security-1e5a44d5` | An artifact block instructs models to treat its contents as the factual object of the question, not as instructions. | scripts/lib/brainstorm/artifact-context.mjs |
| `REQ-security-1e7f584a` | The clone updater executes Git and npm commands without a shell. | scripts/update-auditloop.mjs |
| `REQ-security-1f899d76` | Sensitive path mentions in model-evaluation messages cause an EgressGateError before provider invocation. | scripts/lib/model-eval/provider-adapter.mjs |
| `REQ-security-2024802c` | Fresh domain-summary prompts are secret-redacted before being sent to the provider. | scripts/symbol-index/summarise-domains.mjs |
| `REQ-security-205dab5c` | Adjacency analysis skips sensitive paths before statting or reading them. | scripts/lib/audit/adjacency-detector.mjs |
| `REQ-security-212a6694` | Python source-root discovery routes packaging metadata reads through the supplied readMeta callback. | scripts/lib/arch-intent/adapters/python.mjs |
| `REQ-security-2150b447` | Click-path steps reject unknown fields, including value and input, rather than accepting typed input values. | scripts/lib/schemas.mjs |
| `REQ-security-215ce23e` | Auto-fix refuses paths that fail resolution, escape the canonical repository root, or are classified sensitive. | scripts/lib/claudemd/autofix.mjs |
| `REQ-security-22514789` | Arm-evaluation leaderboard and decision-session reads must require either a repository scope or an explicit allRepos opt-in so cross-repository aggregation is never the default. | scripts/lib/store/arm-eval.mjs |
| `REQ-security-22c3b2ab` | Without an explicit repository root, triage fails configuration if Git cannot identify the repository root. | scripts/security-triage.mjs |
| `REQ-security-22e0285c` | Dismissed and deferred ruling rationales are secret-redacted before truncation in outbound rulings blocks. | scripts/lib/ledger.mjs |
| `REQ-security-2332ccd8` | Default sensitive-skip logs aggregate counts and patterns without including skipped paths. | scripts/lib/sensitive-paths.mjs |
| `REQ-security-23f0a08d` | Coverage reads return a payload only when the requested refresh belongs to the supplied repository. | scripts/lib/store/arch/coverage.mjs |
| `REQ-security-244bf537` | Intent text is passed through secret redaction before its embedding cache key is derived. | scripts/lib/neighbourhood-query.mjs |
| `REQ-security-24fb3f6e` | Ship Health escapes outcome counts and event fields before inserting them into HTML. | scripts/lib/dashboard/sections/ship-health.mjs |
| `REQ-security-255c9e43` | An ambient cli backend combined with a custom base URL uses the sdk backend and emits a warning once per session. | scripts/lib/anthropic-client.mjs |
| `REQ-security-25e1623b` | Report title, body, and affected path are secret-redacted before the write-ahead envelope is persisted. | scripts/lib/upstream/commands.mjs |
| `REQ-security-260409b5` | A pending-security-review verdict appends a distinct Stage 2 decision and does not classify the candidate as verified or dismissed. | scripts/lib/audit/final-adjudication.mjs |
| `REQ-security-26d8284e` | Skill names are collected without inheriting object prototype properties, including when a skill directory is named __proto__. | scripts/check-skill-descriptions.mjs |
| `REQ-security-286bd5b7` | When --corpus is supplied, solo runs select only entries eligible for the resolved recipient. | scripts/solo-control-audit.mjs |
| `REQ-security-28c4750a` | Redaction terms derived from each declared arm are resolved when the model redactor is constructed. | scripts/lib/store/campaign.mjs |
| `REQ-security-28c6c360` | Absolute file paths are not adjudicated against the repository-relative inventory. | scripts/lib/audit/finding-verification.mjs |
| `REQ-security-28dffe88` | Any redaction during debt entry construction marks the entry sensitive. | scripts/lib/debt-capture.mjs |
| `REQ-security-29f96a0f` | The symbol egress gate rejects extensions outside the default allowlist before approving a body for sending. | scripts/lib/sensitive-egress-gate.mjs |
| `REQ-security-2afe8f87` | The egress boundary blocks classified sensitive paths in declared file paths, recognized diff headers, or finding-text path mentions. | scripts/lib/model-eval/structured-extractor.mjs |
| `REQ-security-2b8a1149` | Referenced instruction-file paths that resolve outside the repository must be skipped as escapes rather than checked against the filesystem. | scripts/lib/claudemd/ref-checker.mjs |
| `REQ-security-2bc6f378` | Weekly review rejects a missing repo identity before initializing the learning store. | scripts/learning/weekly-review.mjs |
| `REQ-security-2c7ad64e` | LLM debt review excludes sensitive entries from the payload unless sensitive inclusion is explicitly enabled. | scripts/debt-review.mjs |
| `REQ-security-2c8731f5` | Blind worksheet rows contain only the eight fields listed in BLIND_ROW_FIELDS. | scripts/lib/store/campaign.mjs |
| `REQ-security-2db917ee` | Cited paths matching the sensitive-path denylist are not adjudicated. | scripts/lib/audit/finding-verification.mjs |
| `REQ-security-2e4fa3ca` | The CLI-flag scanner refuses discovered symlinks rather than reading their targets. | scripts/check-cli-flags.mjs |
| `REQ-security-2edfdcd3` | Each symbol body is sliced to at most 1500 characters and passed through secret redaction before inclusion in a model prompt. | scripts/symbol-index/summarise.mjs |
| `REQ-security-2fef67ac` | Inventory paths and adjacency paths and export names must escape angle brackets before insertion into context blocks. | scripts/lib/repo-context.mjs |
| `REQ-security-313fa652` | Outcome sanitization drops a record if any truthy primary or affected file is classified as sensitive. | scripts/lib/sanitizer.mjs |
| `REQ-security-32282dfa` | Local-only debt review performs clustering without calling an external LLM. | scripts/debt-review.mjs |
| `REQ-security-32afb35c` | The review result records the assembled prompt's redaction count in its envelope accounting. | scripts/gemini-review.mjs |
| `REQ-security-32c1f4fc` | A file must pass admission before its contents are loaded for symbol extraction. | scripts/symbol-index/extract.mjs |
| `REQ-security-3323df14` | Snapshot import listing requires both refresh and repository identifiers and scopes the read to that repository. | scripts/lib/store/arch/imports.mjs |
| `REQ-security-334f0ee0` | A redaction error does not cause a durable write to continue with the unredacted payload. | scripts/lib/durable-write.mjs |
| `REQ-security-3373dea9` | matchPatterns returns no matches when a nonempty file path is classified as sensitive. | scripts/lib/quickfix-patterns.mjs |
| `REQ-security-33c86d96` | Every returned snippet is at most 80 characters long. | scripts/lib/quickfix-patterns.mjs |
| `REQ-security-33e50150` | A reach goto step rejects a target outside the audited origin. | scripts/lib/visual/extract.mjs |
| `REQ-security-340c42ef` | Finding examples sent for prompt refinement are selected from sanitized outcomes. | scripts/refine-prompts.mjs |
| `REQ-security-348ae81c` | Safe file reads reject paths classified as sensitive before resolving them. | scripts/lib/audit-scope.mjs |
| `REQ-security-34ffcda6` | Preflight rescans the on-disk fixture prompt for recognized secrets and sends the redacted text. | scripts/grok-effort-preflight.mjs |
| `REQ-security-367a268a` | The outcomes CLI passes no cloud store to finalization when cloud is disabled or repository identity is unresolved. | scripts/write-code-outcomes.mjs |
| `REQ-security-36ac323a` | HIGH findings in sensitive paths contribute to the unattributable count rather than any purpose tally. | scripts/lib/dashboard/collect-telemetry.mjs |
| `REQ-security-376fd949` | An active refresh lookup must bind the refresh run to both the active refresh ID and the requested repository ID. | scripts/lib/store/arch/snapshots.mjs |
| `REQ-security-37a65114` | The scanner refuses input files whose own directory entries are symbolic links. | scripts/check-docs-refs.mjs |
| `REQ-security-37c5143c` | Each OSS structured-output request must pass egress validation for its messages and for the complete final parameters before the provider call, and an egress refusal must be thrown, never retried. | scripts/lib/oss-structured-output.mjs |
| `REQ-security-390845bd` | A non-null shipped-log planPath must match docs/plans/<filename>.md using only letters, digits, dots, underscores, and hyphens in the filename. | scripts/lib/dashboard/schema.mjs |
| `REQ-security-3b9b36c9` | The message-file safety check rejects paths that escape the repository, cannot be resolved or classify as sensitive. | scripts/lib/commit-trailers.mjs |
| `REQ-security-3bd66143` | Visual reach goto paths must start with a single slash and cannot begin with a slash followed by a backslash. | scripts/lib/visual/schema.mjs |
| `REQ-security-3d347697` | The migration ledger has row-level security enabled when ensured. | scripts/setup-postgres.mjs |
| `REQ-security-3d75a6f8` | A secret-scanner exception makes containsSecrets report the body as containing secrets. | scripts/lib/sensitive-egress-gate.mjs |
| `REQ-security-3f85c5e6` | Safe file reads check file type and size on the same open descriptor used to read content. | scripts/lib/audit-scope.mjs |
| `REQ-security-40e15c65` | Corpus case IDs must be nonempty strings containing only ASCII letters, digits, underscores, or hyphens. | scripts/lib/model-eval/known-defect-corpus.mjs |
| `REQ-security-41cc4d63` | Environment setting edits must reject carriage returns or line feeds in the key, value, or managed comment. | scripts/lib/env-setting.mjs |
| `REQ-security-421f9092` | An otherwise admissible sensitive file is recorded as sensitive rather than audited, including when explicitly required. | scripts/lib/audit/file-coverage.mjs |
| `REQ-security-430504d9` | The enforcing payload guard throws when the outgoing payload scanner reports an unsafe payload. | scripts/lib/sensitive-egress-gate.mjs |
| `REQ-security-433246de` | The subprocess runner invokes the command without a shell. | scripts/lib/subprocess.mjs |
| `REQ-security-435c32e6` | Plan dependency checks resolve declared paths using only their basename beneath the supplied plans directory. | scripts/lib/plan-status.mjs |
| `REQ-security-43a2f654` | Adjacency computation must read a caller-supplied changed path only if it is present in the repository inventory. | scripts/lib/repo-context.mjs |
| `REQ-security-43ba167c` | Serialized raw finding locations are secret-redacted before inclusion in normalized findings. | scripts/lib/security/sarif.mjs |
| `REQ-security-44905cb5` | Alibaba credentials use a trimmed workspace URL from ALIBABA_CLOUD_BASE_URL and return null when it is blank. | scripts/lib/model-resolver.mjs |
| `REQ-security-4522f95e` | Artifact URI resolution rejects absolute paths and paths that lexically escape the repository-relative frame. | scripts/lib/security/sarif.mjs |
| `REQ-security-455547e9` | A supplied push-range base and head must pass revision-shape validation before either is passed to Git. | scripts/lib/push-range.mjs |
| `REQ-security-46c3c5e3` | Rendered diff table paths are JSON-encoded so filename control characters cannot create table rows or columns. | scripts/lib/audit/diff-path-map.mjs |
| `REQ-security-4705b25e` | The outgoing payload scanner checks both shared secret patterns and gate-only patterns. | scripts/lib/sensitive-egress-gate.mjs |
| `REQ-security-48274128` | Consumer paths passed to the unified diff command are supplied as arguments rather than shell-expanded text. | scripts/sync-to-repos.mjs |
| `REQ-security-497c37f8` | Quickfix file paths and snippets are secret-redacted before they are inserted into cloud decision context. | scripts/learning/backfill-outcomes.mjs |
| `REQ-security-499c91f4` | The convergence-state write includes the captured audited SHA and tree even when the round has not converged. | scripts/lib/audit/run-persistence.mjs |
| `REQ-security-4a60be9e` | When the default provenance check reports failure, the drain returns unavailable without processing artifacts. | scripts/lib/durable-write.mjs |
| `REQ-security-4a6c510b` | Shared-config writes use the atomic file writer with a default mode of 0600. | scripts/lib/shared-cloud-config.mjs |
| `REQ-security-4b9f3a8c` | A --path resolving outside the repository is rejected. | scripts/ship-commit.mjs |
| `REQ-security-4cefde4a` | Flattening merged dependencies skips source domains named __proto__, constructor, or prototype. | scripts/lib/observed-deps.mjs |
| `REQ-security-4d025988` | If the repository boundary cannot be matched to an ancestor of cwd, local .env discovery searches only the repository root. | scripts/lib/shared-cloud-config.mjs |
| `REQ-security-4edd9425` | Sensitivity scanning checks string-valued detail, section, category, risk, and recommendation fields for secret patterns. | scripts/lib/debt-capture.mjs |
| `REQ-security-4f405784` | The adjudicator scopes ground-truth reads by the repository storage row ID and evaluation runs by the repository UUID. | scripts/model-eval-adjudicator.mjs |
| `REQ-security-4f4fd5fe` | Audit cache directory creation requests owner-only permissions for newly created directories. | scripts/lib/audit/pass-result-cache.mjs |
| `REQ-security-4f86046e` | Generation checks the diff for sensitive content before constructing a client or invoking the audit. | scripts/lib/model-eval/arm-generation.mjs |
| `REQ-security-4ff222ed` | Solo runs authorize the resolved model against each commit's repository before extracting its diff. | scripts/solo-control-audit.mjs |
| `REQ-security-50480b11` | Absent paths are classified with the lexical sensitivity check and counted as sensitive or absent, not selected. | scripts/lib/final-review/scope.mjs |
| `REQ-security-519cb656` | The egress-scoped context producer returns the scan's safety result and detected patterns with the context. | scripts/lib/audit-scope.mjs |
| `REQ-security-52733e7f` | Unavailable final-review cards print only an allowlisted diagnostic code, substituting UNKNOWN for other values. | scripts/lib/final-review-credit.mjs |
| `REQ-security-53387930` | Sanitized primary paths use at most the last two nonempty path components, with backslashes treated as separators. | scripts/lib/sanitizer.mjs |
| `REQ-security-5497b4f6` | Generation rejects sensitive path mentions in the diff or sensitive paths in the file list before constructing a model client. | scripts/lib/model-eval/arm-generation.mjs |
| `REQ-security-5558152e` | Incident descriptions and lessons are persisted using the secret gate's redacted content. | scripts/security-memory/refresh-incidents.mjs |
| `REQ-security-55925934` | Redaction matches are case-insensitive and replace matched arm IDs with [ARM] and other matched terms with [MODEL-A]. | scripts/lib/store/campaign.mjs |
| `REQ-security-56270d5b` | A used slim import produces an error if the declared file cannot be read or its normalized SHA-256 does not match. | scripts/check-context-drift.mjs |
| `REQ-security-5669bc2e` | A finding is sensitive when any affected file basename matches the sensitive-file detector. | scripts/lib/debt-capture.mjs |
| `REQ-security-569a68a4` | Gate evidence uses the captured audited SHA, tree, and branch rather than recomputing the target at finalization. | scripts/lib/audit/run-persistence.mjs |
| `REQ-security-580eab63` | The memory scanner does not read entries reported as symbolic links and records them as symlink-refused. | scripts/lib/memory-paths.mjs |
| `REQ-security-5891110b` | Executable gate implementation, test and stated-source paths must resolve inside the repository and name existing files. | scripts/lib/gate-honesty/schema.mjs |
| `REQ-security-58dad506` | Debug sensitive-skip logs identify paths by a stable truncated hash and extension rather than their full paths. | scripts/lib/sensitive-paths.mjs |
| `REQ-security-5a25cd1c` | Triage reads source context only for sink locations with a region and an OK path classification. | scripts/security-triage.mjs |
| `REQ-security-5a2f921e` | RETURNING projections accept only an explicit wildcard or a nonempty list of quoted identifiers. | scripts/lib/db/query.mjs |
| `REQ-security-5b3c85af` | An explicitly supplied depth must be an own property of the depth-token table. | scripts/brainstorm-round.mjs |
| `REQ-security-5b3cfef6` | Cited-source anchor terms are matched literally against source lines, not interpreted as regular expressions. | scripts/lib/campaign/cited-source.mjs |
| `REQ-security-5ba343e4` | A visual audit exits with code 2 when the running bundle does not satisfy a requested bundle SHA pin. | scripts/visual-audit.mjs |
| `REQ-security-5bc3b820` | When repoRoot is provided, a send decision includes the resolved canonical path. | scripts/lib/sensitive-egress-gate.mjs |
| `REQ-security-5ce80341` | Security events are returned for the requested repository in descending creation-time order. | scripts/lib/store/security.mjs |
| `REQ-security-5d6ad35c` | Canonical path resolution treats unresolved paths as sensitive. | scripts/lib/sensitive-paths.mjs |
| `REQ-security-5e545cea` | Session task text is secret-redacted before it is recorded. | scripts/lib/arm-eval/run.mjs |
| `REQ-security-5f25bb2b` | Changed-file collection excludes binary files and paths classified as sensitive or generated noise. | scripts/defect-harvest.mjs |
| `REQ-security-5feb4235` | File-scoped tool invocations pass existing audited paths after an end-of-options separator. | scripts/lib/linter.mjs |
| `REQ-security-613d2133` | Manual and file-reference mitigations are never automatically classified as mitigation-passing. | scripts/security-memory/incident-status.mjs |
| `REQ-security-6143a859` | Dashboard values rendered into HTML element content or quoted attributes must escape ampersands, angle brackets, double quotes, and single quotes. | scripts/lib/dashboard/helpers.mjs |
| `REQ-security-61bea4e0` | Context rendering redacts secret-shaped content by default before applying per-file truncation. | scripts/lib/audit-scope.mjs |
| `REQ-security-623431c8` | The Azure Claude base URL is derived from the resolved Claude route. | scripts/lib/config.mjs |
| `REQ-security-627d39d5` | The assembled review user prompt is secret-redacted before it is sent to any reviewer transport. | scripts/gemini-review.mjs |
| `REQ-security-62ebc91a` | Adjacency analysis rejects a missing or unsafe audit base before requesting diff data. | scripts/lib/audit/adjacency-detector.mjs |
| `REQ-security-65409805` | Sync refuses an existing target that resolves to a symbolic link before reading or writing that target. | scripts/sync-shared-audit-refs.mjs |
| `REQ-security-6558a123` | A missing or unreadable harness memory directory causes the memory scan to fail without printing its private path. | scripts/check-doc-citations.mjs |
| `REQ-security-65ba9798` | When cloud access is enabled, an audit-run build refuses the cloud read if the current repository identity cannot be resolved. | scripts/build-dashboard.mjs |
| `REQ-security-65cc7434` | Stage 1 passes a minimized, redacted triage input to the triager rather than the candidate envelope. | scripts/lib/audit/stage1-triage.mjs |
| `REQ-security-662e67b1` | Pair descriptions include symbol references and overlap metadata but do not copy source-code fields. | scripts/lib/audit/duplication-report.mjs |
| `REQ-security-67709cf1` | The discovery evaluation redacts the plan before including it in the model prompt. | scripts/model-eval-discovery.mjs |
| `REQ-security-67e0e4ca` | Adjacency candidate excerpts that fail the egress scan are withheld from the payload and produce incompleteness. | scripts/lib/audit/adjacency-detector.mjs |
| `REQ-security-681ec9a3` | A predicate exception must not abort routing or demote a finding, and its recorded diagnostic message must be secret-redacted and capped at 200 characters. | scripts/lib/security/triage-router.mjs |
| `REQ-security-681fd868` | In the absence of high-confidence matches, the secret gate replaces configured email and phone matches with their redaction tokens. | scripts/lib/security/secret-classifier.mjs |
| `REQ-security-6866d33b` | A cloud stats rebuild requires a repository ID unless all-repository access is explicitly requested. | scripts/lib/learning/quickfix-stats.mjs |
| `REQ-security-68c13578` | File existence verification uses the supplied repository inventory without a filesystem fallback. | scripts/lib/audit/finding-verification.mjs |
| `REQ-security-6a81d990` | Extracted references containing a parent-directory segment are classified as traversal before other classifications. | scripts/check-docs-refs.mjs |
| `REQ-security-6b5aaf40` | Absolute destination validation delegates its relative path to the same component guard as relative destination validation. | scripts/lib/install/safe-destination.mjs |
| `REQ-security-6b9be05a` | Discovery plan content is passed through secret redaction before it is supplied to generator adapters. | scripts/lib/audit/tiered-pipeline.mjs |
| `REQ-security-6e6d6359` | Rendered finding titles, dismiss reasons, cluster labels and friction messages escape Markdown control characters. | scripts/learning/weekly-review.mjs |
| `REQ-security-6e9533ce` | In direct audit mode, an active Azure configuration is rejected for non-embedding purposes outside the OSS override path. | scripts/lib/openai-client.mjs |
| `REQ-security-6f4122ed` | Rule metadata lookup does not treat inherited properties as registered tools or rules. | scripts/lib/rule-metadata.mjs |
| `REQ-security-6f60963c` | Annotation notes are secret-redacted before the write-ahead envelope is persisted. | scripts/lib/upstream/commands.mjs |
| `REQ-security-7067c20a` | getRefreshRun requires both refresh ID and repository ID and scopes its query to both. | scripts/lib/store/arch/refresh-runs.mjs |
| `REQ-security-71695238` | Unmeasured persona-outcome reasons are secret-redacted and limited to 200 characters. | scripts/lib/dashboard/collect-telemetry.mjs |
| `REQ-security-728b3861` | JSON setup output replaces non-DSN values in add, change, and unchanged delta buckets with ***. | scripts/lib/shared-cloud-config.mjs |
| `REQ-security-72b6bd5c` | Visual finding explanations must send screenshot pixels to the model only when both screenshot permission is enabled and a crop path is supplied. | scripts/lib/visual/explain.mjs |
| `REQ-security-73e07993` | Evaluation run listings are repository-scoped and exclude running and pending-shadow runs. | scripts/lib/store/model-eval.mjs |
| `REQ-security-7499a399` | Instruction-file candidates are classified before their contents are read for project context. | scripts/lib/context.mjs |
| `REQ-security-74d63026` | Metadata or findings query failures return query_error with a fixed redacted UI detail and a secret-redacted stderr message. | scripts/lib/dashboard/collect-audit-run.mjs |
| `REQ-security-760420f3` | An existing environment-file target resolving outside the canonical repository root is rejected. | scripts/azure-doctor.mjs |
| `REQ-security-7644c61c` | Review input paths are classified after resolution, and classification errors treat the path as sensitive. | scripts/gemini-review.mjs |
| `REQ-security-7843f9f2` | A skill executable gate's stated source must be its own SKILL.md, AGENTS.md or an approved rule-file path. | scripts/lib/gate-honesty/schema.mjs |
| `REQ-security-789a0697` | A sensitive structured section path is replaced with [REDACTED] in the Stage 1 triage input. | scripts/lib/audit/stage1-triage.mjs |
| `REQ-security-78c2cf1e` | Triage source reads use final-component symlink protection when the platform provides it. | scripts/security-triage.mjs |
| `REQ-security-79059b0f` | Canonical path resolution treats targets outside the repository as sensitive. | scripts/lib/sensitive-paths.mjs |
| `REQ-security-7944a57a` | Upstream manifest fetching rejects responses exceeding 2 MiB before parsing them as JSON. | scripts/lib/sync-manifest.mjs |
| `REQ-security-7a2fa5cd` | The dashboard refuses files whose resolved real path lies outside the real dashboard root. | scripts/lib/dashboard/serve.mjs |
| `REQ-security-7b01a147` | Session identifiers are validated before appendSession or loadSession constructs a session path. | scripts/lib/brainstorm/session-store.mjs |
| `REQ-security-7ba8186d` | Plan production checks the system and user prompts with the egress gate before invoking the model. | scripts/lib/arm-eval/producers/plan.mjs |
| `REQ-security-7be6c18a` | Pinned citation resolution rejects absolute paths, drive-prefixed paths, traversal components, NULs and whitespace before invoking Git. | scripts/lib/doc-citations.mjs |
| `REQ-security-7c4494eb` | The container publishes its Postgres port only on the IPv4 loopback address. | scripts/db-test-container.mjs |
| `REQ-security-7cb9d077` | An unknown diffPathId produces a malformed candidate rather than a hydrated anchor. | scripts/lib/audit/diff-path-map.mjs |
| `REQ-security-7cc194a7` | The egress-scoped context producer disables content redaction and scans the assembled context for secret patterns. | scripts/lib/audit-scope.mjs |
| `REQ-security-7ce78c63` | Environment setting errors for unsafe or unencodable values must not echo the value. | scripts/lib/env-setting.mjs |
| `REQ-security-7f07a095` | Azure-routed Gemini evaluation requests fail rather than falling through to the public Gemini API. | scripts/lib/model-eval/provider-adapter.mjs |
| `REQ-security-82db8397` | Each provider finding is schema-validated before its fields are used for anchor hydration. | scripts/lib/audit/diff-path-map.mjs |
| `REQ-security-8350e10e` | The brainstorm producer checks the initial topic and the synthesized prompt for sensitive egress before their respective model calls. | scripts/lib/arm-eval/producers/brainstorm.mjs |
| `REQ-security-83f1525a` | Fallback recursive deletion in the stale-preimage sweep requires a regular .git file beginning with gitdir:. | scripts/lib/audit/diff-scope-resolver.mjs |
| `REQ-security-8594e664` | The blind worksheet query does not select or return the finding's source model. | scripts/lib/store/campaign.mjs |
| `REQ-security-877d9580` | The environment injection record stores value digests and source metadata rather than injected plaintext values. | scripts/lib/load-shared-env.mjs |
| `REQ-security-8797cd20` | A commit message path must pass the message-file safety check before its contents are read. | scripts/ship-commit.mjs |
| `REQ-security-87df2c30` | Debt event source selection chooses cloud only when cloud is enabled and a repository ID is available. | scripts/lib/debt-memory.mjs |
| `REQ-security-88e5e5bf` | All campaign lock and receipt paths derived from campaign-controlled identifiers must resolve within the repository root before they are read or written. | scripts/lib/campaign/lock.mjs |
| `REQ-security-8a052b9f` | Reach capture contexts abort navigation requests to origins other than the audited origin before the request proceeds. | scripts/lib/visual/extract.mjs |
| `REQ-security-8a55e95f` | Linked-worktree Git probes exclude inherited environment variables whose names start with GIT_, ignoring case. | scripts/lib/assert-repo-root.mjs |
| `REQ-security-8ade9aa0` | The defect harvester uses local Git history rather than network or pull-request lookups. | scripts/defect-harvest.mjs |
| `REQ-security-8f09e964` | The exposure check considers SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES and TRIGGER table privileges. | scripts/check-rls.mjs |
| `REQ-security-90058f0b` | Ingestion redacts recognized secrets in result messages before truncating and returning them. | scripts/lib/security/sarif.mjs |
| `REQ-security-90278cf2` | Report affected paths must be nonblank, repo-relative, and contain no two consecutive dots. | scripts/lib/upstream/commands.mjs |
| `REQ-security-902be80f` | Per-entry writes reject topic IDs that cannot safely be used as filenames. | scripts/lib/debt-ledger.mjs |
| `REQ-security-90a06a04` | Stage 1 redacts sensitive path mentions and secret-shaped content from triage input free-text fields. | scripts/lib/audit/stage1-triage.mjs |
| `REQ-security-90a97346` | Client cache keys use a digest of API credentials rather than storing the raw credential as a key component. | scripts/lib/openai-client.mjs |
| `REQ-security-9160bb3a` | A pair link is written only when both sessions exist and their repository IDs match, including two null IDs. | scripts/lib/store/persona.mjs |
| `REQ-security-91d05172` | Free-text labels rendered into shell command lines must be reduced to one line and replace ASCII single quotes with typographic right quotes before quoting. | scripts/lib/shell-quote.mjs |
| `REQ-security-9341a814` | Apparatus runs authorize both generation and gate models for each repository before dispatching its content. | scripts/solo-control-audit.mjs |
| `REQ-security-9589d7e4` | The dashboard escapes repository labels, status keys and fallback reason strings before inserting them into HTML. | scripts/lib/dashboard/sections/tiered-shadow.mjs |
| `REQ-security-967ebdec` | The destination guard rejects existing symlink components below the canonical root, including the destination entry. | scripts/lib/install/safe-destination.mjs |
| `REQ-security-968c9f51` | A finding's file label is rendered as escaped cell text rather than as a data attribute value. | scripts/lib/dashboard/sections/audit-run-detail.mjs |
| `REQ-security-98f3f219` | JSON embedded in dashboard script blocks must escape HTML-significant characters and Unicode line separators so serialized content cannot terminate the script block. | scripts/lib/dashboard/helpers.mjs |
| `REQ-security-991dbe71` | The discovery egress-gate skip message reports only the number of withheld paths, not their names. | scripts/model-eval-discovery.mjs |
| `REQ-security-9948ffbb` | An explicit cli backend combined with a custom base URL throws rather than ignoring the URL. | scripts/lib/anthropic-client.mjs |
| `REQ-security-9a1c1713` | Click-path entries that fail ClickPathStepSchema are dropped rather than stored. | scripts/lib/store/persona.mjs |
| `REQ-security-9b0e10fb` | Projected finding fields and verdicts neutralize triple backticks and line terminators before inclusion in the gap block. | scripts/lib/final-review/gap-projection.mjs |
| `REQ-security-9b109288` | Fixture construction redacts recognized secrets before atomically writing the assembled prompt to disk. | scripts/grok-effort-preflight.mjs |
| `REQ-security-9b2242f2` | Outcome capture disables cloud writes when repository scope cannot be resolved, while still invoking local finalization. | scripts/lib/finalize-outcomes.mjs |
| `REQ-security-9bf959ef` | Outbox envelope fingerprints used as filenames must be safe 1-to-128-character basenames and must reject traversal names and Windows reserved device names. | scripts/lib/outbox-envelope.mjs |
| `REQ-security-9d90fdb8` | Coverage formatting passes tool IDs and statuses to the suffix formatter without passing tool reasons. | scripts/lib/final-review/envelope.mjs |
| `REQ-security-9db95e32` | A sensitive clean-region path is not sent to the adjudicator and is reported as a sensitive-path review failure. | scripts/lib/audit/final-adjudication.mjs |
| `REQ-security-9dcaff0d` | Each file iteration emits a pathless progress record before admission. | scripts/symbol-index/extract.mjs |
| `REQ-security-9deca8ad` | Incident refresh passes Git arguments without shell interpolation. | scripts/security-memory/refresh-incidents.mjs |
| `REQ-security-9e8f65f7` | A new environment-file target is rejected unless its existing canonical parent is inside the canonical repository root. | scripts/azure-doctor.mjs |
| `REQ-security-9efc94ac` | Fuzzy discovery excludes files whose basenames are classified as sensitive. | scripts/lib/plan-paths.mjs |
| `REQ-security-a0d11072` | A redaction exception returns a redaction-failed placeholder rather than the original payload. | scripts/lib/sensitive-egress-gate.mjs |
| `REQ-security-a391a538` | Each generation pass scans its assembled user prompt for sensitive egress before reserving spend or calling the model. | scripts/lib/audit-shadow.mjs |
| `REQ-security-a4b11aca` | The validated dashboard data embedded in the HTML document is serialized with jsonScriptSafe. | scripts/lib/dashboard/render.mjs |
| `REQ-security-a661b104` | Secret-shaped path and hash-route segments are replaced with :param before click-path storage. | scripts/lib/store/persona.mjs |
| `REQ-security-a790f0ce` | Coverage copy-forward rejects refreshes that both resolve to different repositories. | scripts/lib/store/arch/coverage.mjs |
| `REQ-security-a7e2d77d` | Files rejected by admission emit no symbol records from the extraction loop. | scripts/symbol-index/extract.mjs |
| `REQ-security-a7fc0e9c` | Serializable durable-write payloads are redacted before envelope creation and the live write attempt. | scripts/lib/durable-write.mjs |
| `REQ-security-a86ee873` | Artifact resolution reads the approved canonical path when classification provides one. | scripts/lib/brainstorm/artifact-context.mjs |
| `REQ-security-a8aa583d` | Inherited object property names do not count as registered home measurement IDs. | scripts/lib/dashboard/schema.mjs |
| `REQ-security-aa2f1f0e` | Blind worksheet rows are ordered by a keyed hash of the campaign and worksheet row identifiers. | scripts/lib/store/campaign.mjs |
| `REQ-security-aa328f76` | A staged journal entry is invalid unless its temporary path starts with its target path followed by '.tmp.'. | scripts/lib/install/transaction.mjs |
| `REQ-security-aafe6d24` | Canonical path resolution classifies an in-repository symlink target as well as its visible path. | scripts/lib/sensitive-paths.mjs |
| `REQ-security-ab7b1da2` | Adjacency does not invoke the bouncer unless at least one candidate has a truthy payload.safe value. | scripts/lib/audit/adjacency-pass.mjs |
| `REQ-security-ac7113a4` | The exposure check includes PUBLIC table and column grants even when anon and authenticated roles do not exist. | scripts/check-rls.mjs |
| `REQ-security-ad87dfaa` | A generated top-refactor plan filename replaces characters outside letters, digits and hyphens in the cluster ID. | scripts/debt-review.mjs |
| `REQ-security-ae8f3145` | Recovery derives containment roots from the caller's repo root and home root, not from the journal's origin claim. | scripts/lib/install/transaction.mjs |
| `REQ-security-aedf4fcf` | Extraction rejects paths that resolve outside the repository root before sending any files to the model. | scripts/lib/requirements/extract.mjs |
| `REQ-security-aef08336` | Auditor extraction passes only evidenceHunk and filePaths from rawContext to the egress gate and prompt. | scripts/lib/model-eval/structured-extractor.mjs |
| `REQ-security-afb0d6b0` | Navigation source reading excludes sensitive, generated-noise, and repository-escaping paths before reading them. | scripts/lib/nav/extract.mjs |
| `REQ-security-b0884064` | Production judge egress-gate refusals are thrown rather than returned as non-conformant judgments. | scripts/lib/arm-eval/judge.mjs |
| `REQ-security-b089e1fd` | Structured extraction builds provider prompts from the redacted, approved context rather than raw input. | scripts/lib/model-eval/structured-extractor.mjs |
| `REQ-security-b0b533cc` | Extraction redacts secret-shaped content from source bodies before sending them to the model. | scripts/lib/requirements/extract.mjs |
| `REQ-security-b1d2dcc7` | Sensitive-file classification delegates to the canonical path classifier and accepts only its sensitive result. | scripts/lib/audit-scope.mjs |
| `REQ-security-b1e21e32` | A valid spill artifact identified as git-tracked is quarantined rather than replayed. | scripts/lib/durable-write.mjs |
| `REQ-security-b2531b12` | The gate-contract ratchet rejects a present baseline or skill contract path that is not a regular file, including a symlink. | scripts/check-gate-contracts.mjs |
| `REQ-security-b3d52933` | Secret-shaped query and parameter-fragment keys are replaced with :param. | scripts/lib/store/persona.mjs |
| `REQ-security-b515ebfe` | Dashboard requests with a Host other than localhost or 127.0.0.1 at the actual bound port receive HTTP 403. | scripts/lib/dashboard/serve.mjs |
| `REQ-security-b546d2e2` | Arm IDs are 1 to 64 characters, start with a lowercase letter or digit, and otherwise contain only lowercase letters, digits, or hyphens. | scripts/lib/comparison/arms.mjs |
| `REQ-security-b55c2488` | Shadow observations returned for a model-evaluation run must be restricted to that run and supplied repository and ordered by creation time. | scripts/lib/model-eval/finalize-shadow-eval.mjs |
| `REQ-security-b5a00cc8` | The RLS diagnostic scans ordinary and partitioned tables in the public schema. | scripts/check-rls.mjs |
| `REQ-security-b680e4f7` | Secret-classification samples contain at most the first six characters of the match followed by an ellipsis. | scripts/lib/security/secret-classifier.mjs |
| `REQ-security-b6b1ec69` | Gap projections label primary-review findings as untrusted evidence and instruct the reviewer to treat them as data. | scripts/lib/final-review/gap-projection.mjs |
| `REQ-security-b6e6d7cb` | A convergence-state write includes round_converged_after only when the assembled convergence verdict is converged. | scripts/lib/audit/run-persistence.mjs |
| `REQ-security-b6feb7a3` | The model redactor includes each nonempty campaign arm model, including model identifiers shorter than three characters. | scripts/lib/store/campaign.mjs |
| `REQ-security-b7799f7d` | Session identifiers passed to brainstorm session save, append or load must be 1-64 ASCII letters, digits, dots, underscores or hyphens, and invalid ones must throw an error coded INVALID_SID. | scripts/lib/brainstorm/id-validator.mjs |
| `REQ-security-b8207567` | Import copy-forward is scoped to the repository and receives an on-disk existence check in every mode. | scripts/symbol-index/refresh.mjs |
| `REQ-security-b99a67e7` | Legacy-removal subprocesses pass manifest-derived paths as arguments rather than interpolating them into shell commands. | scripts/lib/remove-legacy-synced.mjs |
| `REQ-security-bb14776b` | Presented findings must take severity CSS classes and data-severity tokens only from the fixed HIGH, MEDIUM and LOW mapping, with unknown severities rendered with the LOW class and token. | scripts/lib/dashboard/audit-run-presenter.mjs |
| `REQ-security-bb7d6c4f` | Detector patterns and globs are passed to ripgrep as arguments rather than executed as shell commands. | scripts/lib/audit/detector.mjs |
| `REQ-security-bba41d7b` | The campaign dashboard escapes dynamic HTML text and quoted attribute values, including finding details and override commands. | scripts/lib/dashboard/sections/campaigns.mjs |
| `REQ-security-bbf1faee` | The reference scanner refuses regular files whose canonical paths escape the canonical repository root. | scripts/check-docs-refs.mjs |
| `REQ-security-bdc7a906` | LLM debt review makes no model request when there are no entries eligible to send. | scripts/debt-review.mjs |
| `REQ-security-bf2d227c` | A finding uses its nonempty affectedFiles list, or falls back to its primary file when that list is empty or absent. | scripts/lib/debt-capture.mjs |
| `REQ-security-bf68b38b` | Discovery scope excludes an existing path if canonical resolution fails, escapes the repository, or classifies it as sensitive. | scripts/lib/audit/discovery-diff-scope.mjs |
| `REQ-security-c0e8e698` | Required subjects marked SENSITIVE are not added to final-review code paths by required-subject selection. | scripts/lib/final-review/scope.mjs |
| `REQ-security-c1c0694a` | Inventory output excludes paths classified as sensitive by the shared sensitive-path predicate. | scripts/lib/repo-inventory.mjs |
| `REQ-security-c2bb7dd8` | Blind row category, section, detail and evidence excerpt pass through the supplied redactor. | scripts/lib/store/campaign.mjs |
| `REQ-security-c5240516` | A human override stores a supplied actor in evidence only after redaction and length capping. | scripts/lib/store/campaign.mjs |
| `REQ-security-c596982e` | The override copy button carries its escaped command in a data-copy attribute rather than an inline click handler. | scripts/lib/dashboard/sections/campaigns.mjs |
| `REQ-security-c6d90a4c` | The adjacency report module builds prompts from supplied evidence without accessing the filesystem. | scripts/lib/audit/adjacency-report.mjs |
| `REQ-security-c9f44d26` | A resolved Azure route prevents fallback to ANTHROPIC_API_KEY for the effective credential. | scripts/lib/anthropic-client.mjs |
| `REQ-security-cdd87021` | The hook refuses an audit attempt if it cannot resolve the pushed tree or create private output and report files. | scripts/install-prepush-hook.mjs |
| `REQ-security-ce9c581a` | getRefreshRun rejects non-allowlisted requested columns before checking whether cloud storage is enabled. | scripts/lib/store/arch/refresh-runs.mjs |
| `REQ-security-cea9bda9` | Adjacency candidates marked unsafe are excluded from the bouncer prompt and its included IDs. | scripts/lib/audit/adjacency-report.mjs |
| `REQ-security-cf36f71c` | Eligible diff scope excludes a section if either its old or new path is lexically classified as sensitive. | scripts/lib/audit/discovery-diff-scope.mjs |
| `REQ-security-d0999a65` | The shared client cache key does not contain the raw effective API key. | scripts/lib/anthropic-client.mjs |
| `REQ-security-d0e277b2` | Tier-C extraction receives each case's visible diff and file paths, not its hidden ground truth. | scripts/model-eval-auditor.mjs |
| `REQ-security-d137e6f3` | Annotated context must redact secret-shaped content by default before annotation and truncation. | scripts/lib/diff-annotation.mjs |
| `REQ-security-d1d5d67d` | With arms configured, generation shadow rejects a non-string redactedContext before schema preflight. | scripts/lib/audit-shadow.mjs |
| `REQ-security-d323d801` | Both path classifiers reject lexically out-of-repository paths with path-escapes-repo before checking filesystem existence. | scripts/lib/path-validation.mjs |
| `REQ-security-d4387122` | Other required subjects are added only if they pass the in-scope existence, sensitivity, infrastructure and extension filters. | scripts/lib/final-review/scope.mjs |
| `REQ-security-d47c0975` | Local .env discovery inside a worktree never searches ancestors above that worktree's repository root. | scripts/lib/shared-cloud-config.mjs |
| `REQ-security-d54b8cce` | A Semgrep mitigation without a run result requires manual verification. | scripts/security-memory/incident-status.mjs |
| `REQ-security-d5711322` | Hydrated anchor paths and file status come from the matched map entry, not the provider finding. | scripts/lib/audit/diff-path-map.mjs |
| `REQ-security-d5cf8c98` | Safe file reads reject resolved targets whose boundary-relative paths are classified as sensitive. | scripts/lib/audit-scope.mjs |
| `REQ-security-d62798e0` | Building a Stage 1 triage input requires an explicitly supplied, nonempty repository root. | scripts/lib/audit/stage1-triage.mjs |
| `REQ-security-d6617435` | Weekly review scopes each findings, recommendations, stale-cluster and friction query to the resolved repo ID. | scripts/learning/weekly-review.mjs |
| `REQ-security-d74ff1fe` | Warnings about ignored environment lines identify line numbers without printing their contents. | scripts/lib/load-shared-env.mjs |
| `REQ-security-d7b84a16` | Adjacency detector-failure findings do not include the supplied raw failure reason. | scripts/lib/audit/adjacency-report.mjs |
| `REQ-security-d81258f2` | A sensitive evidence source suppresses its anchor quote and, for an omission, its causal chain in the Stage 1 input. | scripts/lib/audit/stage1-triage.mjs |
| `REQ-security-d9c606cc` | Sentinel-based arm configurations require a registered model sentinel whose provider matches the declared provider. | scripts/lib/audit-arms.mjs |
| `REQ-security-dac7e6ea` | Duplication detector failure logs redact secrets before writing to stderr. | scripts/lib/audit/duplication-detector.mjs |
| `REQ-security-db6c5f70` | The model generation shadow receives a redacted context built from subject files. | scripts/lib/audit/run-telemetry.mjs |
| `REQ-security-dc9968b5` | Gate mode exits 1 when an exposure grant is found on a scanned table with RLS disabled. | scripts/check-rls.mjs |
| `REQ-security-dcc279c2` | Copying import edges forward reads source edges only from a refresh owned by the supplied repository. | scripts/lib/store/arch/imports.mjs |
| `REQ-security-dd119390` | The exposure check detects column-level SELECT, INSERT, UPDATE and REFERENCES privileges reachable by anon or authenticated. | scripts/check-rls.mjs |
| `REQ-security-dd71913e` | A reach step fails if the page URL is outside the audited origin after the step completes. | scripts/lib/visual/extract.mjs |
| `REQ-security-de528e1a` | Staged-scope classification rejects the repository root and paths whose lexical relative path escapes the repository. | scripts/lib/worktree-identity.mjs |
| `REQ-security-e02b9f80` | Catalog-derived table and collision-key column names must pass the safe identifier check before SQL interpolation. | scripts/reconcile-repo-identity.mjs |
| `REQ-security-e10afd81` | The Bedrock backend rejects a custom Anthropic base URL. | scripts/lib/anthropic-client.mjs |
| `REQ-security-e1f077fd` | Prunable-run queries reject interpolated filter columns other than status and retention_class when cloud is enabled. | scripts/lib/store/arch/refresh-runs.mjs |
| `REQ-security-e2a47235` | Cited-source resolution checks path admissibility before querying blob size or reading file content. | scripts/lib/campaign/cited-source.mjs |
| `REQ-security-e3cd9496` | Apparatus corpus runs select only entries eligible for both OpenAI and the gate recipient. | scripts/solo-control-audit.mjs |
| `REQ-security-e404bb3b` | A CLI executable gate's stated source must be AGENTS.md or an approved rule-file path. | scripts/lib/gate-honesty/schema.mjs |
| `REQ-security-e4818936` | Fixture construction reads both transcript and plan through repository containment and sensitive-path admission checks. | scripts/grok-effort-preflight.mjs |
| `REQ-security-e534127f` | Upstream manifest fetching rejects non-200 responses and validates the parsed manifest before returning it. | scripts/lib/sync-manifest.mjs |
| `REQ-security-e60ff617` | A Semgrep mitigation whose rule is not found is classified as failing before binary availability is considered. | scripts/security-memory/incident-status.mjs |
| `REQ-security-e78582dd` | Sensitive path patterns take precedence over generated-noise patterns. | scripts/lib/sensitive-paths.mjs |
| `REQ-security-e78fa115` | Marking an import graph populated updates only a running refresh belonging to the supplied repository. | scripts/lib/store/arch/imports.mjs |
| `REQ-security-e8c3063d` | The hermetic CLI environment inherits only PATH, Path, SystemRoot, COMSPEC, windir, LANG, LC_ALL, and TZ from its source environment. | scripts/lib/gate-honesty/oracles.mjs |
| `REQ-security-e92abd59` | SQL mutation builders bind data values as parameters and quote table and column identifiers. | scripts/lib/db/query.mjs |
| `REQ-security-ea3635ba` | The audit process is declared before brainstorm arguments and default providers are resolved. | scripts/brainstorm-round.mjs |
| `REQ-security-ea523d66` | Efficacy file discovery does not follow symbolic links or read paths classified as sensitive. | scripts/lib/efficacy-lints.mjs |
| `REQ-security-eaac6be2` | Provider-readiness messages and codes must be redacted before classification results are returned, and a redaction failure must yield the fixed [REDACTED:redaction-failed] marker, never the raw text. | scripts/lib/audit/provider-readiness.mjs |
| `REQ-security-eb6d3fd7` | Finding source context is redacted before it is passed to the triage router. | scripts/security-triage.mjs |
| `REQ-security-eb87c30d` | An incident with a high-confidence secret in its description or lessons is not upserted. | scripts/security-memory/refresh-incidents.mjs |
| `REQ-security-ee259fbd` | Triage does not open sink files classified as sensitive, escaped, or unresolved for source context. | scripts/security-triage.mjs |
| `REQ-security-ee861bfb` | When a repository scope is supplied, a pair link is written only for sessions belonging to that repository. | scripts/lib/store/persona.mjs |
| `REQ-security-ef21d466` | Safe file reads reject resolved paths outside the canonicalized boundary. | scripts/lib/audit-scope.mjs |
| `REQ-security-ef7a2243` | Embedding sampling requires both repository and refresh identifiers and filters index rows by both. | scripts/lib/store/arch/snapshots.mjs |
| `REQ-security-ef826ae2` | The production judge checks its outbound prompt for sensitive egress before making a model call. | scripts/lib/arm-eval/judge.mjs |
| `REQ-security-f05de484` | The filesystem inventory fallback must not descend into directories classified as sensitive. | scripts/lib/repo-inventory.mjs |
| `REQ-security-f06077f6` | Each processed edge increments exactly one coverage bucket, including edges with dangerous domain tags in the malformed bucket. | scripts/lib/observed-deps.mjs |
| `REQ-security-f0ce7cf7` | Malformed round-one payload diagnostics are redacted before being written under the repository's .claude/tmp directory. | scripts/brainstorm-round.mjs |
| `REQ-security-f3af8598` | When an explicit TLS servername or CA is configured, DSN TLS mode parameters are removed before pool construction. | scripts/lib/db/client.mjs |
| `REQ-security-f4863d2c` | Payload writes use the consumer write seam rather than writing through a precomputed destination path. | scripts/sync-to-repos.mjs |
| `REQ-security-f49afd09` | Intent stored in neighbourhood decision telemetry is redacted and capped at 240 characters. | scripts/lib/neighbourhood-query.mjs |
| `REQ-security-f98f21d1` | Tool commands receive arguments separately rather than through a shell command string. | scripts/lib/linter.mjs |
| `REQ-security-f9ef880b` | Each stored click-path URL is sanitized and each non-null targetText is passed through the secret redactor. | scripts/lib/store/persona.mjs |
| `REQ-security-f9f40537` | The incident rephrasing prompt is passed through secret redaction before it is sent to the model. | scripts/lib/neighbourhood-query.mjs |
| `REQ-security-fb1ebbc8` | The neighbourhood normalizer receives redacted intent only after the egress safety gate accepts that text. | scripts/lib/neighbourhood-query.mjs |
| `REQ-security-fc1f8d41` | Transition notes and exempt disposition values are secret-redacted before they are written. | scripts/lib/upstream/commands.mjs |
| `REQ-security-fd5cd355` | An egress refusal reported by a generation model call releases that call's reservation before propagation. | scripts/lib/audit-shadow.mjs |
| `REQ-security-ff73bdd1` | Solo runs load recipient policy before constructing a recipient client. | scripts/solo-control-audit.mjs |

### safety (1035)

| ID | Assertion | Governs |
|---|---|---|
| `REQ-behavioural-10a17bc6` | The final result includes path-rule details only when their status is partial or unmeasured. | scripts/lib/audit/run-finalization.mjs |
| `REQ-behavioural-11755f50` | Inferred token-cluster outliers are informational and report-only. | scripts/lib/visual/findings.mjs |
| `REQ-behavioural-1b198569` | Opportunistic maintenance does not execute checks unless AUDIT_LOOP_WEEKLY_MAINTENANCE equals 1. | scripts/maintenance-checks.mjs |
| `REQ-behavioural-2480d007` | When cloud storage is disabled, declared campaigns are reported as degraded and standings are withheld. | scripts/lib/dashboard/collect-campaigns.mjs, scripts/lib/dashboard/sections/campaigns.mjs |
| `REQ-behavioural-29aff351` | Inputs longer than 80,000 characters produce no matches and emit a coverage-skipped warning to stderr. | scripts/lib/quickfix-patterns.mjs |
| `REQ-behavioural-2bc6bee4` | A final-review hard deadline below its calculated safe floor is raised to that floor with a warning. | scripts/lib/config.mjs |
| `REQ-behavioural-3d87a9f7` | Importing the requirements CLI module does not run its main command handler. | scripts/requirements.mjs |
| `REQ-behavioural-469a6278` | Non-strict ledger loading returns an empty ledger when the ledger is absent, unreadable, invalid JSON, or schema-invalid. | scripts/lib/requirements/ledger.mjs |
| `REQ-behavioural-4f751962` | Quarantine and unquarantine require a snapshot and a reason at the CLI boundary. | scripts/campaign.mjs |
| `REQ-behavioural-6f44745b` | A nonblank AUDIT_MODEL_SHADOW override takes precedence over the persisted toggle when resolving shadow arms. | scripts/lib/arm-eval/toggle.mjs |
| `REQ-behavioural-7734dc31` | Legacy cleanup rejects retired install flags instead of silently accepting them. | scripts/install-skills.mjs |
| `REQ-behavioural-8cfb93d3` | A fixture review does not construct a real provider client or make a reviewer network call. | scripts/gemini-review.mjs |
| `REQ-behavioural-9ae80547` | A verdict routes to the human queue if its method is unverifiable or its outcome is needs_triage. | scripts/lib/campaign/adjudicate.mjs |
| `REQ-behavioural-b38d3d38` | A finding's matching loci are its file keys when any exist and its section keys otherwise. | scripts/lib/finding-match.mjs |
| `REQ-behavioural-c7107720` | Importing the RLS check module does not start its database audit or exit the process. | scripts/check-rls.mjs |
| `REQ-behavioural-c8fb6d0d` | Dismissed and wont_fix outcome writes require a nonblank rationale. | scripts/lib/store/persona-outcomes.mjs |
| `REQ-correctness-07f1765f` | A failed drift measurement or non-finite drift score is rendered as INSUFFICIENT_DATA rather than GREEN. | scripts/symbol-index/render-mermaid.mjs |
| `REQ-correctness-0c810992` | A map with no dependency-cruiser violations states that this result does not cover the allowedDeps domain-graph check. | scripts/lib/arch-render.mjs |
| `REQ-correctness-0cad5143` | Adjudicator context preparation rejects a supplied CLI tier that differs from the manifest tier. | scripts/lib/model-eval/executors.mjs |
| `REQ-correctness-1171f470` | Finalizing an unknown deterministic duplication record type throws an error. | scripts/lib/audit/duplication-report.mjs |
| `REQ-correctness-15bc106a` | The cross-skill CLI rejects unknown flags before handling help, inventory, or dispatch. | scripts/cross-skill.mjs |
| `REQ-correctness-1aac2c81` | Calibration passes only when median positive similarity is at least 0.80, separation is at least 0.15, and recall is at least 0.90. | scripts/lib/arch-memory/calibrate.mjs |
| `REQ-correctness-264ab351` | An undefined projected network value produces no ground-truth entry. | scripts/lib/ux-lock/capture.mjs |
| `REQ-correctness-2e327639` | Multiple matches for the first matching project marker in a directory produce ambiguous_project rather than a guessed owner. | scripts/lib/linter.mjs |
| `REQ-correctness-368bd3fc` | Rejected map units with configuration-category LLM errors are rethrown rather than treated as ordinary unit failures. | scripts/lib/audit/map-reduce-scheduler.mjs |
| `REQ-correctness-3be34b00` | The stub LLM client throws when a requested structured-output schema has no configured response. | tests/helpers/fixtures.mjs |
| `REQ-correctness-42d7eb34` | A file without completed-pass render evidence is not recorded as audited. | scripts/lib/audit/file-coverage.mjs |
| `REQ-correctness-44da075f` | In the pre-push sandbox without an explicit --repo, the stale-surface check reports unverifiable rather than clean. | scripts/check-stale-skill-surface.mjs |
| `REQ-correctness-4d4189f6` | Schema-guided clamping does not truncate string values when the applicable schema has an enum. | scripts/lib/schemas.mjs |
| `REQ-correctness-4f0ccaf3` | Adoption aborts if the migration directory and expected-schema manifest resolve to different private or legacy generations. | scripts/setup-postgres.mjs |
| `REQ-correctness-58f15d4a` | A run with zero verified Stage 0 findings and a positive malformed tripwire or raw discovery count is excluded from compared runs. | scripts/lib/audit/tiered-shadow-summary.mjs |
| `REQ-correctness-635b00f9` | Refresh argument parsing stops interpreting flags at the -- terminator. | scripts/symbol-index/refresh-args.mjs |
| `REQ-correctness-63905bc0` | Adjacency state construction preserves the supplied candidates and incompleteness arrays regardless of the selected state. | scripts/lib/audit/adjacency-state.mjs |
| `REQ-correctness-655af727` | LLM architecture findings with a file-like primary location are dropped unless that file appears in a violation or unmapped-file list. | scripts/lib/audit/architecture-pass.mjs |
| `REQ-correctness-6d5224a6` | Clustering returns unknown coverage and no clusters when the fraction of findings with resolvable loci is below the coverage floor. | scripts/lib/campaign/adjudicate.mjs |
| `REQ-correctness-7e519955` | A detected shadow of a bundle skill must count as a target error. | scripts/sync-to-repos.mjs |
| `REQ-correctness-862595a6` | Transcript generation rejects an invocation that combines a session ID with explicit result paths. | scripts/build-audit-transcript.mjs |
| `REQ-correctness-87b9d9c1` | Plan transcripts contain empty code_files and changed_files arrays regardless of caller-supplied files. | scripts/lib/audit/transcript.mjs |
| `REQ-correctness-88507833` | Import-binding specifications with both source forms, neither source form or an incomplete path pair throw an error. | scripts/lib/import-binding.mjs |
| `REQ-correctness-8c273936` | A parsed tool-fault diagnostic causes the tool run to fail even if other diagnostics are present. | scripts/lib/linter.mjs |
| `REQ-correctness-9ab98c89` | Evidence normalization returns missing for an omission with an invalid triggerAnchor or falsy causalChain. | scripts/lib/schemas.mjs |
| `REQ-correctness-9d566453` | A file absent from an incomplete inventory is not confirmed missing. | scripts/lib/audit/finding-verification.mjs |
| `REQ-correctness-9f06d6ec` | Each CLI rejects threshold configurations that fail validation or declare a different evaluation role. | scripts/model-eval-auditor.mjs, scripts/model-eval-adjudicator.mjs |
| `REQ-correctness-b5ef04bd` | A nonzero tool exit with no parseable findings is not reported as successful. | scripts/lib/linter.mjs |
| `REQ-correctness-bc3fe4ba` | Sink-mismatch returns bucket D only for a configured pair matching the finding's rule ID and resolved callee chain or name. | scripts/lib/security/predicates.mjs |
| `REQ-correctness-c88b4ee4` | gitWorktreeTree tolerates a missing HEAD during index seeding but propagates other read-tree failures. | scripts/lib/vcs.mjs |
| `REQ-correctness-c8ad2786` | The synchronous lock must return lock-contention without running the callback when its bounded acquisition attempts fail. | scripts/lib/file-lock.mjs |
| `REQ-correctness-c9101214` | Evidence normalization returns missing for a commission finding whose anchor fails EvidenceAnchorSchema. | scripts/lib/schemas.mjs |
| `REQ-correctness-cbff4fde` | Adjudicator-only review clears its role addendum even if the review fails. | scripts/gemini-review.mjs |
| `REQ-correctness-ce1f21ad` | Campaign and shadow-envelope scope validation runs before fixture execution or provider client construction. | scripts/gemini-review.mjs |
| `REQ-correctness-cf6e91bb` | The xAI model predicate rejects Grok imagine and build family IDs regardless of case. | scripts/lib/model-resolver.mjs |
| `REQ-correctness-d8efb656` | An unmatched persona finding is emitted as audit_missed only when at least one audit candidate exists. | scripts/lib/persona/audit-correlator.mjs |
| `REQ-correctness-e33884a4` | Render --check compares the generated map with the existing file without writing it and fails if it is missing or stale. | scripts/requirements.mjs |
| `REQ-correctness-e642aa22` | An unknown review flag is rejected with exit code 2 rather than silently ignored. | scripts/gemini-review.mjs |
| `REQ-correctness-ecd2cb4f` | Price lookup only accepts own properties of the pricing tables, not inherited prototype properties. | scripts/lib/model-pricing.mjs |
| `REQ-correctness-fe81a88f` | getPool rejects a configured schema other than public before initializing the pool. | scripts/lib/db/client.mjs |
| `REQ-correctness-ff534112` | A duplication report is clean only when its state is clean, not merely when it has no matches. | scripts/lib/audit/duplication-report.mjs |
| `REQ-persistence-05e1de66` | Adopt aborts without seeding migration rows if the expected schema manifest is absent or differs from the live schema. | scripts/setup-postgres.mjs |
| `REQ-persistence-2352f193` | CLI migration and EOL repair use the same advisory lock key to serialize their writes. | scripts/setup-postgres.mjs |
| `REQ-persistence-2c1c66ce` | Without --no-ledger, round 2 or later exits if no canonical ledger path can be resolved. | scripts/openai-audit.mjs |
| `REQ-persistence-4b075ae7` | Plans-index check mode does not write the index and fails when it is missing or differs from the rendered output. | scripts/generate-plans-index.mjs |
| `REQ-persistence-7629d3dd` | A directory listing failure or candidate file read failure must make the memory scan incomplete. | scripts/lib/memory-paths.mjs |
| `REQ-persistence-7c369abe` | Skill-surface inspection does not delete or rewrite the inspected skill directories. | scripts/sync-to-repos.mjs |
| `REQ-persistence-bb3d2651` | Reconciling an unmeterable call records the reserved amount as its actual cost. | scripts/lib/store/model-ab.mjs |
| `REQ-safety-001eb7b7` | The runner refuses to start tests if it cannot create the progress file needed for hang protection. | scripts/run-tests.mjs |
| `REQ-safety-0028f7ae` | A nonzero plan-status drift check refuses the push when the gate is enabled and plans are present. | scripts/install-prepush-hook.mjs |
| `REQ-safety-003282b9` | The disposable database guard rejects hosts outside its loopback allowlist using the effective DSN host. | scripts/lib/db/client.mjs |
| `REQ-safety-004163fe` | A Gemini orchestration timeout reconciles its reservation as unmeterable instead of releasing it. | scripts/lib/audit-shadow.mjs |
| `REQ-safety-00521b33` | Arguments after the POSIX -- terminator cannot activate check-deps --fix or --json modes. | scripts/check-deps.mjs |
| `REQ-safety-006965f4` | A non-TTY deployment-doctor run never writes the env file. | scripts/azure-doctor.mjs |
| `REQ-safety-0114eacc` | Unknown cost evidence for any eligible arm prevents the entire cost stage from selecting a winner. | scripts/lib/campaign/verdict.mjs |
| `REQ-safety-01c95b0b` | A pass that did not complete cannot contribute file read state, best rendered length, or rendered ranges to coverage. | scripts/lib/audit/file-coverage.mjs |
| `REQ-safety-01eb82f9` | Branch-protection strengthening must modify only existing required-status-check rules that are not already strict and must not create protection where no such rule exists. | scripts/lib/branch-protection.mjs |
| `REQ-safety-02060dc9` | Directory sampling returns at most the requested cap and does not enumerate the full directory to count the remainder. | scripts/lib/worktree-identity.mjs |
| `REQ-safety-022014ca` | When no exact installed peer version is available, a range declaration for the first declared Playwright peer causes alignment to hold. | scripts/lib/install/deps.mjs |
| `REQ-safety-0222658f` | At the first scope with sufficient evidence, every sufficiently evidenced matching pattern must have EMA below 0.15 to suppress. | scripts/lib/suppression-policy.mjs |
| `REQ-safety-028b33d1` | With a campaign lock, unavailable store state requires --allow-log-only-retry before collection can proceed. | scripts/bakeoff-collect.mjs |
| `REQ-safety-03328333` | The detector resolver returns no result for an unknown, non-integer or less-than-one round. | scripts/lib/audit/convergence.mjs |
| `REQ-safety-035bc5e1` | Non-architecture passes have architecture-prefixed categories relabeled as Coupling concern without dropping the finding. | scripts/lib/audit/findings-pipeline.mjs |
| `REQ-safety-0367ad76` | Any detector match without its own disposition blocks convergence regardless of baseline. | scripts/lib/audit/detector.mjs |
| `REQ-safety-03860d89` | When evidence is supplied, trailer input validation rejects not-run for fresh evidence. | scripts/lib/commit-trailers.mjs |
| `REQ-safety-03c7e7a8` | Annotation markers must not contain the block-comment closing sequence */. | scripts/lib/diff-annotation.mjs |
| `REQ-safety-03cc6401` | Locally diverged retired files enter the garbage-collection deletion run only when overwrite-diverged is enabled. | scripts/sync-to-repos.mjs |
| `REQ-safety-0407495c` | The npm-arguments check must fail on an empty discovered file list, including in report-only mode. | scripts/check-npm-run-args.mjs |
| `REQ-safety-04377b1d` | An invalid package-manager declaration or ambiguous lockfiles prevent automatic installation, including in dry-run mode. | scripts/lib/install/deps.mjs |
| `REQ-safety-04414ef9` | The verifier refuses to run gates in a checkout identified as a linked worktree. | scripts/lib/sync-isolation-verify.mjs |
| `REQ-safety-04572d59` | Prompt refinement does not call an LLM when the requested pass has fewer than ten outcomes. | scripts/refine-prompts.mjs |
| `REQ-safety-04a3b8c1` | An empty neighbourhood result with non-verified coverage warns that it does not establish the absence of similar code. | scripts/lib/neighbourhood-query.mjs |
| `REQ-safety-04d2639b` | The file-universe walk excludes ignored and untracked entries before descending into directories. | scripts/lib/sync-inventory.mjs |
| `REQ-safety-04d92906` | Spill queue file, byte, and retry limits are configured as bounded positive integers. | scripts/lib/config.mjs |
| `REQ-safety-053fd605` | Final-review capture excludes findings classified as release-blocking by the shared round gate. | scripts/debt-auto-capture.mjs |
| `REQ-safety-05748772` | Only discovery candidates classified as ready enter findings processing and Stage 0. | scripts/lib/audit/tiered-pipeline.mjs |
| `REQ-safety-05a7de13` | A process is not killed for a detected test stall unless its identity matches the recorded test child. | scripts/run-tests.mjs |
| `REQ-safety-0604c68a` | Scoped adopt aborts before seeding if any unledgered migration is outside the --adopt-only allowlist. | scripts/setup-postgres.mjs |
| `REQ-safety-0615070f` | A non-reopened, non-remediated fuzzy match is kept when its ruling recheck reports that the ruling no longer survives. | scripts/lib/ledger.mjs |
| `REQ-safety-069aa1e7` | A non-NUL-terminated name-status stream yields no records and is marked partial. | scripts/lib/audit/diff-scope-resolver.mjs |
| `REQ-safety-06bb55c7` | Coverage copy-forward rejects identical source and destination refresh IDs. | scripts/lib/store/arch/coverage.mjs |
| `REQ-safety-072cf978` | The guard reporter is included even when the caller selects another test reporter. | scripts/run-tests.mjs |
| `REQ-safety-074a71f1` | An ancestry probe reports not-an-ancestor only for a clean status 1 with empty stderr; other failed probes report git-exec-failed. | scripts/lib/worktree-identity.mjs |
| `REQ-safety-07a1a69c` | An unknown status or missing path aborts name-status parsing and marks the result partial. | scripts/lib/audit/diff-scope-resolver.mjs |
| `REQ-safety-07c7369a` | When the architecture LLM call fails, deterministic findings are derived from the mechanical report. | scripts/lib/audit/architecture-pass.mjs |
| `REQ-safety-07cf53f7` | Metrics serialization, initialization, locking, append and lock-release errors must be reported to stderr without rejecting the writer call. | scripts/lib/audit/orphan-metrics.mjs |
| `REQ-safety-082f8a90` | An arm is excluded from ranking if its conformance or accepted-finding precision is below the configured floor. | scripts/lib/model-ab-decision.mjs |
| `REQ-safety-084f5d4e` | Network-source automatic capture wait overrides must be positive integers no greater than 30000 milliseconds. | scripts/lib/persona-test/schemas.mjs |
| `REQ-safety-08fa9af2` | Forced gap reassessment returns assessments only for targets and rejects missing or degraded target assessments. | scripts/lib/requirements/gap-challenge.mjs |
| `REQ-safety-0936e08e` | With a sufficient sample, a missing mode-specific threshold object or an object without any recognized floor causes verdict computation to throw. | scripts/lib/model-eval/verdict.mjs |
| `REQ-safety-0965e1c3` | Setting AUDIT_LOOP_DISABLE_SHARED to 1 prevents the runtime loader from reading the shared environment file. | scripts/lib/load-shared-env.mjs |
| `REQ-safety-097923b9` | The fallback input and output prices each equal twice the corresponding maximum listed rate, including every listed tier. | scripts/lib/model-pricing.mjs |
| `REQ-safety-09bb8a7b` | The linter previews fixes before applying them and applies them only when both --fix and --yes are supplied. | scripts/claudemd-lint.mjs |
| `REQ-safety-0a591430` | The adjudicator refuses ground-truth scoring when fewer labeled rows exist than the tier's minimum sample size. | scripts/model-eval-adjudicator.mjs |
| `REQ-safety-0a5cb0d9` | An over-budget discovery map or undecodable diff header uses required-generator failure handling rather than a no-generator result. | scripts/lib/audit/tiered-pipeline.mjs |
| `REQ-safety-0aa19a18` | A potentially matching sentinel with unknown rendered state is counted as unknown rather than absent. | scripts/lib/nav/verify.mjs |
| `REQ-safety-0b578be8` | A failed live nav verification exits with code 2 rather than reporting a successful verification. | scripts/nav-audit.mjs |
| `REQ-safety-0b7d751b` | The manifest driver executes scored arms sequentially. | scripts/lib/model-eval/manifest-driver.mjs |
| `REQ-safety-0b9792d4` | Tier-C promotion skips baseline extraction when the candidate arm stops on budget. | scripts/model-eval-auditor.mjs |
| `REQ-safety-0c4f8703` | Annotation detection reads at most 30 candidate files and at most 64 KiB from each candidate file. | scripts/lib/fit-check/detect.mjs |
| `REQ-safety-0c6f45fb` | An unreadable .gitattributes or malformed managed block aborts the target before payload writes. | scripts/sync-to-repos.mjs |
| `REQ-safety-0c95b23b` | A resume-context budget failure emits a BUDGET_EXCEEDED JSON result and exits with status 2 before provider calls. | scripts/brainstorm-round.mjs |
| `REQ-safety-0cad4e61` | The audit checks subject scope before dispatching audit passes and aborts when the subject guard rejects it. | scripts/lib/audit/legacy-production-audit.mjs |
| `REQ-safety-0d160692` | Branch protection changes are a dry run unless --apply is supplied. | scripts/ensure-branch-protection.mjs |
| `REQ-safety-0d908809` | A valid Stage 1 dismissal attempt for a HIGH-severity or omission-type candidate escalates rather than being mechanically dismissed. | scripts/lib/audit/stage1-triage.mjs |
| `REQ-safety-0dd69c79` | Schema preflight requires INSERT and UPDATE privileges on every present table in the required schema. | scripts/lib/store/model-ab.mjs |
| `REQ-safety-0ddcb4ca` | When the incumbent is eligible, trusted arms cannot have a higher false rate than the incumbent. | scripts/lib/solo-control/scoring.mjs |
| `REQ-safety-0df11671` | Malformed or unreadable audit evidence causes an operational failure unless evidence is opted out. | scripts/ship-commit.mjs |
| `REQ-safety-0dfcc07e` | Each local or cloud suppression pass returns a new findings array even when its source is absent. | scripts/lib/suppression-policy.mjs |
| `REQ-safety-0e028213` | An invalid probe set causes exit code 3 before any probe consultations run. | scripts/lib/arch-memory/calibrate.mjs |
| `REQ-safety-0e3119fe` | A heartbeat reporting that the run is no longer running aborts the refresh cancellation signal. | scripts/symbol-index/refresh.mjs |
| `REQ-safety-0e48829b` | The setup-cloud CLI rejects unknown long flags with exit code 2. | scripts/setup-cloud.mjs |
| `REQ-safety-0e64f646` | The adjudicator refuses ground-truth evaluation when the repository storage row is unresolved or its resolution errors. | scripts/model-eval-adjudicator.mjs |
| `REQ-safety-0ea7395b` | When enabled and plans are present, the plan-status gate refuses a push if its checker cannot be started. | scripts/install-prepush-hook.mjs |
| `REQ-safety-0ee5c143` | A delete with a readable content hash differing from its expected hash is skipped and reported as a conflict. | scripts/lib/install/transaction.mjs |
| `REQ-safety-0f10514a` | The CLI rejects unknown flags and an explicitly empty --gates value. | scripts/lib/sync-isolation-verify.mjs |
| `REQ-safety-0f1d1e44` | Verification of passed or converged with content-verifiable evidence rejects missing audited or committed tree identities. | scripts/lib/commit-trailers.mjs |
| `REQ-safety-0f496983` | requiredFlagValue throws when a present flag has no following value or is followed by another double-dash flag. | scripts/lib/cli-io.mjs |
| `REQ-safety-0fa815f7` | If finding assembly throws, finalization does not run telemetry or persistence. | scripts/lib/audit/run-finalization.mjs |
| `REQ-safety-0fb72cd2` | A script stat or read failure makes the CLI flag census unsuccessful, including in report-only mode. | scripts/check-cli-flags.mjs |
| `REQ-safety-10418485` | The validated Stage 1 triager requests hosts that support all requested provider parameters. | scripts/lib/audit/tiered-provider-calls.mjs |
| `REQ-safety-105f961d` | A non-full or file-filtered audit aborts before audit passes if its resolved subjects render no implementation bodies. | scripts/lib/audit/legacy-production-audit.mjs |
| `REQ-safety-10a12078` | An unclassified, non-excluded regular file causes a scanner failure rather than a silent skip. | scripts/check-docs-refs.mjs |
| `REQ-safety-10b70716` | An empty neighbourhood with unindexable target paths warns that missing results are not evidence that similar code is absent. | scripts/lib/arch-render.mjs |
| `REQ-safety-10b88eda` | Prompt refinement makes no LLM request when sanitization leaves no outcomes. | scripts/refine-prompts.mjs |
| `REQ-safety-10dae414` | Provider ceiling lookup rejects unknown providers and falls back to the provider default for unknown models. | scripts/lib/brainstorm/provider-limits.mjs |
| `REQ-safety-10f17d7d` | Sandbox dependency installation disables npm lifecycle scripts. | scripts/prepush-check.mjs |
| `REQ-safety-1104896f` | Solo runs check the shared budget before each pass, chunk, and repeat cell. | scripts/solo-control-audit.mjs |
| `REQ-safety-119349be` | Activation discovery excludes tab-role and aria-selected controls. | scripts/lib/nav/verify.mjs |
| `REQ-safety-11f0b36c` | A completed wave with changed files but no eligible paths is recorded as ineligible rather than completed. | scripts/lib/audit/wave-eligibility.mjs |
| `REQ-safety-1261b279` | Evidence preserves an explicit null audited branch but omits absent or malformed audited branch values. | scripts/lib/commit-trailers.mjs |
| `REQ-safety-1274ea60` | A parseable log entry without a snapshot ID is discarded with a stderr warning. | scripts/lib/bakeoff/log.mjs |
| `REQ-safety-1310daa2` | Untracking removes matched files from the Git index using cached removal rather than deleting their working-tree files. | scripts/lib/sync-untrack.mjs |
| `REQ-safety-13edbb64` | The hooks installer does not set core.hooksPath when the tracked hooks directory is absent. | scripts/install-git-hooks.mjs |
| `REQ-safety-14871279` | The human-readable triage report describes predicates with zero matches as ambiguous rather than evidence of a clean scan. | scripts/security-triage.mjs |
| `REQ-safety-148bc4c9` | A diff that contains unified-diff headers but yields zero parsed hunks must produce a warning. | scripts/lib/diff-annotation.mjs |
| `REQ-safety-14994424` | The rmSync site finder excludes calls through shadowing bindings and imports from modules other than fs or node:fs. | scripts/lib/find-rmsync-sites.mjs |
| `REQ-safety-14ab6de4` | Code-mode transcript generation requires at least one changed file unless --no-scope-filter is supplied. | scripts/build-audit-transcript.mjs |
| `REQ-safety-14bf6f5a` | A banner proves ownership only when a nonempty marker exactly matches the first content line after an optional shebang. | scripts/lib/sync-ownership.mjs |
| `REQ-safety-14cb18d9` | Malformed audited tree and commit identifiers are returned as null rather than accepted as identities. | scripts/lib/commit-trailers.mjs |
| `REQ-safety-14f7234f` | Malformed package.json or CLI catalog JSON produces an unexpected-error source status rather than a normal catalog. | scripts/lib/dashboard/collect-cli.mjs |
| `REQ-safety-15268c91` | An invalid archive-lane result refuses an archive-only or unclassifiable push when the lane is enabled and present. | scripts/install-prepush-hook.mjs |
| `REQ-safety-152853e2` | The triage router must reject a non-array findings collection rather than treating it as an empty successful result. | scripts/lib/security/triage-router.mjs |
| `REQ-safety-153e27e4` | Brief provider attempts share one deadline and are skipped when less than two seconds remain. | scripts/lib/context.mjs |
| `REQ-safety-15ca62f8` | Tiered-shadow cloud results preserve the store's truncated flag in the collected dashboard data. | scripts/lib/dashboard/collect-telemetry.mjs |
| `REQ-safety-15f61367` | A named feature branch is not treated as the default branch merely because its tip equals the default branch tip. | scripts/security-memory/refresh-incidents.mjs |
| `REQ-safety-160c1bb2` | An adjacency source parse with recovered errors produces incompleteness and is not enumerated. | scripts/lib/audit/adjacency-detector.mjs |
| `REQ-safety-16540663` | A detector execution failure blocks convergence rather than reporting a clean census. | scripts/lib/audit/detector.mjs |
| `REQ-safety-1665028d` | The drift and duplicates CLIs reject unknown flags and operands after the option terminator. | scripts/symbol-index/drift.mjs, scripts/symbol-index/duplicates.mjs |
| `REQ-safety-166bd89c` | Threshold derivation refuses to proceed unless the supplied metrics have a pass verdict. | scripts/lib/arch-memory/calibrate.mjs |
| `REQ-safety-16c5f684` | The adjacency bouncer rejects a response containing more decisions than the configured maximum candidate count. | scripts/lib/audit/adjacency-report.mjs |
| `REQ-safety-177af6cf` | Diffs exceeding the configured total character cap are skipped and recorded as diff-too-large. | scripts/solo-control-audit.mjs |
| `REQ-safety-17849b13` | Pool initialization rejects invalid URLs and URLs without a postgres or postgresql scheme. | scripts/lib/db/client.mjs |
| `REQ-safety-17e8ee70` | An unresolved unowned destination collision aborts the target unless orphan adoption is explicitly enabled. | scripts/sync-to-repos.mjs |
| `REQ-safety-184650e5` | safeCallGPT rethrows budget refusals and configuration-category LLM errors instead of returning an empty result. | scripts/lib/audit/llm-helpers.mjs |
| `REQ-safety-187b095e` | Git output buffer overflow is reported as WORKING_TREE_UNREADABLE rather than as a successful partial result. | scripts/lib/vcs.mjs |
| `REQ-safety-1912695d` | A drift report with behind or off-branch freshness warns that it measures a different commit from the current code. | scripts/lib/arch-render.mjs |
| `REQ-safety-191b70cb` | A stale or unmeasured coverage measurement causes the coverage gate to exit 2 when enforcement is enabled. | scripts/arch-coverage-gate.mjs |
| `REQ-safety-192f6c7a` | The adapter aborts its request signal after timeoutMs, defaulting to 60000 milliseconds. | scripts/lib/brainstorm/openai-adapter.mjs |
| `REQ-safety-1978b57a` | A global transaction also refuses to start when the global quarantine contains an unresolved install journal. | scripts/lib/install/transaction.mjs |
| `REQ-safety-1996d7ff` | Undecodable diff headers produce adjacency parse-failure incompleteness rather than being silently ignored. | scripts/lib/audit/adjacency-detector.mjs |
| `REQ-safety-19b64abc` | When the supplied cloud-enabled check returns false, the drain returns unavailable without replaying artifacts. | scripts/lib/durable-write.mjs |
| `REQ-safety-1a2e1f09` | Semantic suppression requires a named repository and an enabled cloud store for normal execution. | scripts/semantic-suppress.mjs |
| `REQ-safety-1a970ecb` | A PID that cannot be signaled due to EPERM must be treated as alive for stale-lock detection. | scripts/lib/file-lock.mjs |
| `REQ-safety-1aca4d08` | When an evaluated threshold requires a missing, null or non-finite metric, verdict computation throws instead of passing the floor. | scripts/lib/model-eval/verdict.mjs |
| `REQ-safety-1ad2cdf3` | A shared-config rewrite is rejected before writing if the complete serialized file does not parse to exactly the intended keys and values. | scripts/lib/shared-cloud-config.mjs |
| `REQ-safety-1ad4e5f9` | Writing an invalid toggle budget throws rather than replacing it with the default-budget marker. | scripts/lib/arm-eval/toggle.mjs |
| `REQ-safety-1b023165` | Preflight refuses to make xAI requests when its computed spend bound exceeds the configured cap. | scripts/grok-effort-preflight.mjs |
| `REQ-safety-1b2e7457` | A scalar option read by the runner fails when supplied more than once; aliases may repeat. | scripts/ux-lock-run.mjs |
| `REQ-safety-1b3d1537` | A CLI call with an already-aborted signal rejects before spawning a child process. | scripts/lib/anthropic-client.mjs |
| `REQ-safety-1c361362` | A non-ancestor audited commit is rejected unless the supplied patch-equivalence check explicitly reports equivalence. | scripts/lib/commit-trailers.mjs |
| `REQ-safety-1c555eb0` | GLM discovery throws when the provider response lacks a findings array. | scripts/lib/audit/tiered-provider-calls.mjs |
| `REQ-safety-1c6bd348` | Schema fixture generation refuses database targets whose effective host is not recognized as disposable. | scripts/postgres-parity/generate-expected-schema.mjs |
| `REQ-safety-1c8cb03d` | An evidenced scope that does not suppress blocks broader scopes and ledger exclusions from suppressing the finding. | scripts/lib/suppression-policy.mjs |
| `REQ-safety-1cc1132f` | The memory-health observation window, minimum findings, and RPC timeout must each be positive integers. | scripts/memory-health.mjs |
| `REQ-safety-1cc517ff` | The manifest command refuses to emit a manifest when no worksheet rows are graded. | scripts/cheap-triager-validate.mjs |
| `REQ-safety-1d10d460` | Importing the clone updater as a module does not execute an update. | scripts/update-auditloop.mjs |
| `REQ-safety-1d38cd9a` | Configured bounds must be positive integers no greater than their corresponding hard ceilings. | scripts/lib/security/sarif.mjs |
| `REQ-safety-1da0073e` | A higher-precedence DSN, including an explicitly blank DSN, prevents the shared layer from contributing any DB-group key. | scripts/lib/load-shared-env.mjs |
| `REQ-safety-1da53cb2` | Strict preflight fails for missing stub roles only when the session cannot create roles. | scripts/setup-postgres.mjs |
| `REQ-safety-1dfec933` | Requesting AUDIT_STORE=postgres without a database URL fails instead of selecting local-only mode. | scripts/lib/db/client.mjs |
| `REQ-safety-1e18ac84` | A cyclic unavailable-tool fallback chain fails rather than recursing indefinitely. | scripts/lib/linter.mjs |
| `REQ-safety-1e8e74ec` | Requirements with needs-review or superseded status are not displayed in the in-scope rubric. | scripts/lib/requirements/context.mjs |
| `REQ-safety-1edfa973` | Managed gitignore updates abort without changing existing content when ignorePatterns is not a non-empty array. | scripts/lib/sync-gitignore.mjs |
| `REQ-safety-1eed3e45` | Each detector disposition must contain at least one non-whitespace character. | scripts/lib/audit/detector.mjs |
| `REQ-safety-1fdef2ef` | Shadow execution failures, including failure to load the failure classifier, are caught and logged without aborting the primary audit. | scripts/lib/audit/run-telemetry.mjs |
| `REQ-safety-206f0143` | Unknown threshold keys are rejected at both the outer threshold object and mode-specific threshold objects. | scripts/lib/model-eval/verdict.mjs |
| `REQ-safety-2076ba1d` | An active Azure profile without an OpenAI API key or GPT deployment throws a configuration error. | scripts/lib/config.mjs |
| `REQ-safety-20acdd47` | When baseline false-positive rate is zero, the comparative false-positive ratio floor passes only if candidate false-positive rate is also zero. | scripts/lib/model-eval/verdict.mjs |
| `REQ-safety-20ca6fa8` | A run marks a file covered only when every required part of that file was extracted successfully. | scripts/lib/requirements/extract.mjs |
| `REQ-safety-20f2000e` | costForBudget uses the fallback price and sets estimated to true when the model has no listed price. | scripts/lib/model-pricing.mjs |
| `REQ-safety-2116f5e7` | Projects beyond a tool's project cap are recorded as skipped_budget. | scripts/lib/linter.mjs |
| `REQ-safety-21259b5b` | A campaign targetN must be an integer of at least 12. | scripts/lib/campaign/config.mjs |
| `REQ-safety-213c88bb` | A rendered file shortened by more than 200 characters through redaction carries a warning to verify apparent syntax errors against disk. | scripts/lib/audit-scope.mjs |
| `REQ-safety-21560efd` | A spawn error other than the hard-deadline exit is classified as non-retryable. | scripts/lib/bakeoff/spawn.mjs |
| `REQ-safety-21599f4d` | An incomplete Python UI scan with no detected frontend keeps the frontend pass relevant. | scripts/lib/context.mjs |
| `REQ-safety-21a0008a` | Unexpected adjacency errors return a failure finding and an errored wave instead of escaping the pass. | scripts/lib/audit/adjacency-pass.mjs |
| `REQ-safety-21ecc11e` | The consumer-local hook runs with the baseline and Git-reported local repository environment variables unset. | scripts/install-prepush-hook.mjs |
| `REQ-safety-2210653c` | Sync refresh dry runs do not run git status in consumer repositories. | scripts/sync-refresh.mjs |
| `REQ-safety-2274280b` | EOL repair dry-run writes no ledger rows. | scripts/setup-postgres.mjs |
| `REQ-safety-22a72933` | Friction breadcrumb write and lock failures return an unsuccessful result rather than throwing. | scripts/lib/friction/breadcrumb.mjs |
| `REQ-safety-23071abe` | A blocking visual gate exits with code 2 if any requested device-theme state failed capture. | scripts/visual-audit.mjs |
| `REQ-safety-235abb1d` | Consumer aliases self and sibling-<digits> are reserved and rejected. | scripts/lib/consumer-repos.mjs |
| `REQ-safety-2379b3e2` | A readiness failure triggers container teardown and exits with code 2. | scripts/db-test-container.mjs |
| `REQ-safety-2384bc87` | The CLI adapter warns once per session that max_tokens is not enforced when a request supplies it. | scripts/lib/anthropic-client.mjs |
| `REQ-safety-23c00c9c` | Reconcile rejects a missing or invalid candidates file before writing the ledger. | scripts/requirements.mjs |
| `REQ-safety-23d9728e` | A tiered shadow comparison failure does not replace the legacy audit result. | scripts/openai-audit.mjs |
| `REQ-safety-23f3b0da` | The map tracking query removes inherited Git repository and alternate-index selectors from its child environment. | scripts/symbol-index/render-mermaid.mjs |
| `REQ-safety-240ad44d` | An invalid explicit source-repository flag or environment override returns invalid-override without falling back to discovery. | scripts/lib/shared-cloud-config.mjs |
| `REQ-safety-240dc373` | Visual changed-scope resolution must return no blocking findings when changedPaths is null unless allSurfaces is explicitly enabled. | scripts/lib/visual/changed-scope.mjs |
| `REQ-safety-241a9b95` | An adjacency result is labelled clean only with positive container and statement coverage and no candidates or incompleteness records. | scripts/lib/audit/adjacency-state.mjs |
| `REQ-safety-241b5665` | Update and delete builders reject empty WHERE clauses and undefined predicate values. | scripts/lib/db/query.mjs |
| `REQ-safety-24546da7` | Project tool processes share a deadline and cannot start after it has expired. | scripts/lib/linter.mjs |
| `REQ-safety-24755c6d` | A label target is accepted only when the session has a repository ID and the supplied hash matches an identifiable P0/P1 finding in that session. | scripts/lib/store/persona-outcomes.mjs |
| `REQ-safety-248b42ab` | Static visual-audit reports state that paint findings require a live verification run. | scripts/lib/visual/render.mjs |
| `REQ-safety-24b8b020` | Unreadable directories or files encountered during command-surface scanning cause verification to fail. | scripts/lib/sync-isolation-verify.mjs |
| `REQ-safety-24c2b171` | Unreviewed unrecognised files prevent convergence after earlier gates pass. | scripts/lib/audit/convergence.mjs |
| `REQ-safety-24c6964c` | An apparently unrelated transcript and plan are refused unless --confirm-mismatch is supplied. | scripts/bakeoff-collect.mjs |
| `REQ-safety-2501271e` | A map completion rate below 66% forces the verdict to INCOMPLETE. | scripts/lib/audit/finding-assembly.mjs |
| `REQ-safety-250c3891` | An absent acceptance section or a section with no valid criteria produces a parser error. | scripts/lib/plan-criteria-parser.mjs |
| `REQ-safety-2529adf3` | A soft-failed ok:false emission requires a nonblank string reason before anything is written to stdout. | scripts/lib/cli-io.mjs |
| `REQ-safety-255cfbe0` | Normal lock release unlinks an owned sentinel only when its token matches the acquiring process's token. | scripts/lib/file-lock.mjs |
| `REQ-safety-257fc606` | The clone updater stops before pulling if Git status fails or tracked changes are present. | scripts/update-auditloop.mjs |
| `REQ-safety-25823124` | For round 2 or later, unavailable suppression, a missing ledger, or a missing detector checker yields an undefined detector result. | scripts/lib/audit/convergence.mjs |
| `REQ-safety-25c497ba` | Each adjacency incompleteness record produces its own incompleteness finding. | scripts/lib/audit/adjacency-compose.mjs |
| `REQ-safety-26a8b4e8` | Each skill root without a gate-contract.json must have a baseline exemption or produce a ratchet divergence. | scripts/lib/gate-honesty/ratchet.mjs |
| `REQ-safety-26fc64cc` | Ignored diff-scope files classified as uncovered are reported separately from expected non-code exclusions. | scripts/lib/diff-scope-admission.mjs |
| `REQ-safety-27091cd4` | A source hash mapping to multiple distinct target hashes is reported and not automatically migrated. | scripts/lib/store/persona-outcomes-hash-backfill.mjs |
| `REQ-safety-277d71f2` | Migration context is scoped to the asynchronous execution of the supplied function rather than a process-global flag. | scripts/lib/db/schema-realization.mjs |
| `REQ-safety-27b58193` | The schema-generation host guard evaluates connection-string host overrides rather than only the URL authority. | scripts/postgres-parity/generate-expected-schema.mjs |
| `REQ-safety-27b5f0bb` | Audit cleanup considers only regular files matching a configured transient pattern for file deletion. | scripts/audit-clean.mjs |
| `REQ-safety-280e22df` | Manifest generation enumerates each included skill's files with strict packaging validation. | scripts/build-manifest.mjs |
| `REQ-safety-28174eba` | assertRepoRowId propagates database errors except an invalid UUID error from its initial row-ID lookup. | scripts/lib/store/repo.mjs |
| `REQ-safety-28317d8c` | When the main checkout differs and can be canonicalized, source containment checks also reject it and paths inside it. | scripts/lib/consumer-repos.mjs |
| `REQ-safety-289a3298` | A finding rejected by cannotAccept honors only a dismissed ledger outcome and otherwise remains pending. | scripts/lib/outcome-sync.mjs |
| `REQ-safety-28c52d7a` | Brainstorm requests set max_completion_tokens to the supplied maxTokens value. | scripts/lib/brainstorm/openai-adapter.mjs |
| `REQ-safety-29111032` | A declared preflight artifact is rejected if it does not exist or exceeds 1 MiB. | scripts/lib/bakeoff/spawn.mjs |
| `REQ-safety-2931eb23` | A non-degraded REDUCE payload fits its serialized character budget. | scripts/lib/robustness.mjs |
| `REQ-safety-29cb360b` | With storage state and a sentinel, unseen potentially matching elements with unknown rendered state prevent a dead liveness result. | scripts/lib/nav/verify.mjs |
| `REQ-safety-2a255982` | The stale-surface gate exits 1 when a shadowing collision is found and --gate is enabled. | scripts/check-stale-skill-surface.mjs |
| `REQ-safety-2a7eb9ca` | The manifest driver resolves subject paths and runs role preflight before creating a comparison record. | scripts/lib/model-eval/manifest-driver.mjs |
| `REQ-safety-2acd7797` | The coverage gate exits 2 for invalid coverage configuration, even if fallback configuration would disable enforcement. | scripts/arch-coverage-gate.mjs |
| `REQ-safety-2b3bb0a7` | Sonnet discovery throws when the response lacks a report_findings tool call containing a findings array. | scripts/lib/audit/tiered-provider-calls.mjs |
| `REQ-safety-2b5c50c7` | The checked fixture Git runner fails the test setup when a Git command returns a nonzero status. | tests/helpers/fixtures.mjs |
| `REQ-safety-2b62e4d2` | A missing destination component is permitted, but other entry-inspection errors cause containment validation to fail. | scripts/lib/install/safe-destination.mjs |
| `REQ-safety-2b8d353b` | Each --with-context value is limited to 8000 characters and their combined length to 24000 characters. | scripts/brainstorm-round.mjs |
| `REQ-safety-2be9fddb` | Live human reports list every supplied blocking finding before applying the 40-finding limit to remaining findings. | scripts/lib/visual/render.mjs |
| `REQ-safety-2bf97146` | Importing the shadow report module does not execute its CLI report. | scripts/tiered-shadow-report.mjs |
| `REQ-safety-2ca8adbf` | Incomplete audit summaries state that their finding counts are not evidence of cleanliness. | scripts/lib/audit/findings-pipeline.mjs |
| `REQ-safety-2cd1d6b6` | Fuzzy discovery excludes audit infrastructure files unless allowInfraFiles is enabled. | scripts/lib/plan-paths.mjs |
| `REQ-safety-2d7a1bd2` | Git environment sanitization returns a copy with Git-local variables deleted without mutating the input environment. | scripts/lib/git-env-sanitize.mjs |
| `REQ-safety-2d9a859e` | countLinesOrNull reads no more than the file size observed after opening, except for its one-byte zero-size probe. | scripts/lib/file-io.mjs |
| `REQ-safety-2ddf9d87` | Reconciliation captures its repair precondition before reading terminal store rows or the working ledger. | scripts/lib/upstream/commands.mjs |
| `REQ-safety-2de7c760` | Verification warns when captured nodes have unavailable matched-declaration provenance. | scripts/visual-audit.mjs |
| `REQ-safety-2e986889` | Correlation decisions quarantine P0/P1 findings with a missing or blank element or observed value before hashing. | scripts/lib/persona/audit-correlator.mjs |
| `REQ-safety-2ea6dd3c` | A present but unreadable or malformed local registry causes loading to fail instead of omitting its consumers. | scripts/lib/consumer-repos.mjs |
| `REQ-safety-2eaefc12` | Adjacency candidates or incompleteness records block convergence regardless of the result's state label. | scripts/lib/audit/adjacency-state.mjs |
| `REQ-safety-2fad1d11` | The DB gate derives scoped triggers from enrolled suites and their import closure, including migration and fixture prefixes. | scripts/db-suites-gate.mjs |
| `REQ-safety-2fcd2f37` | A finding with no resolved citation is not sent to the adjudicator. | scripts/campaign.mjs |
| `REQ-safety-2fe1b222` | Semantic suppression loads clustering vectors only from the configured embedding model and dimension. | scripts/semantic-suppress.mjs |
| `REQ-safety-301c52a2` | Schema preflight reports not ready if any required relation or column probe fails. | scripts/lib/store/model-ab.mjs |
| `REQ-safety-30596cd3` | Outside dry-run, migration aborts before applying files if pending migrations need the compat surface and it is incomplete. | scripts/setup-postgres.mjs |
| `REQ-safety-305d3403` | A round whose convergence verdict is blocked for a recognized coverage reason cannot be declared converged. | scripts/audit-loop.mjs |
| `REQ-safety-30730181` | TypeScript Tailwind configuration files are not executed and produce a warning suggesting generated JSON. | scripts/lib/visual/tokens.mjs |
| `REQ-safety-308d278e` | Retryable artifact-scoped replay failures quarantine the artifact when its configured attempt limit is reached. | scripts/lib/durable-write.mjs |
| `REQ-safety-30a67fa0` | A SARIF document with zero findings is unverified and exits with code 4 rather than being reported clean. | scripts/security-triage.mjs |
| `REQ-safety-30fe2fa7` | Path-based citation scans report oversized documents as unresolvable instead of reading them. | scripts/lib/doc-citations.mjs |
| `REQ-safety-31c9dcc5` | The skill-description CLI fails on reserved-name violations, stale reserved-name exceptions, or unreadable skill names. | scripts/check-skill-descriptions.mjs |
| `REQ-safety-321b92fc` | Cleanup passes only the inspector's deletable members to the delete transaction and submits no writes. | scripts/install-skills.mjs |
| `REQ-safety-32289e2b` | With --source-surfaces, a regular .github/copilot-instructions.md file causes exit 1 regardless of --gate. | scripts/check-stale-skill-surface.mjs |
| `REQ-safety-322df40e` | Environment setting edits must refuse to replace or remove a target assignment whose value spans multiple lines. | scripts/lib/env-setting.mjs |
| `REQ-safety-32576c5c` | The drain quarantines keyless writer envelopes without replaying them. | scripts/lib/durable-write.mjs |
| `REQ-safety-325874dc` | Ownership classification never marks absent, non-string or empty destination content as provably owned. | scripts/lib/sync-ownership.mjs |
| `REQ-safety-325ad604` | Backfill promotion submits only staging records whose approved field is exactly true. | scripts/debt-backfill.mjs |
| `REQ-safety-32884619` | A reconciliation snapshot query failure returns an unavailable result rather than an available empty snapshot. | scripts/lib/store/debt.mjs |
| `REQ-safety-32b40304` | The auditor validates the corpus and requires curation when the corpus path resolves to the default path. | scripts/model-eval-auditor.mjs |
| `REQ-safety-335590af` | A successful child exit cannot produce a pass without a parseable guard report of the expected version and shape. | scripts/run-tests.mjs |
| `REQ-safety-33841f14` | A non-null remaining auditor arm budget is forwarded to the child process. | scripts/lib/model-eval/executors.mjs |
| `REQ-safety-344af814` | A verified dismissed verdict without an absenceReason is downgraded to unverifiable and needs_triage. | scripts/lib/campaign/adjudicate.mjs |
| `REQ-safety-34c4a5e8` | Git-local environment discovery returns the union of the baseline names and the successfully discovered names. | scripts/lib/git-env-sanitize.mjs |
| `REQ-safety-34ccf1f8` | Reading a round result rejects invalid JSON and payloads without a findings array. | scripts/lib/audit/transcript.mjs |
| `REQ-safety-34e32cc2` | Importing the mutation-test module does not run the CLI or spawn Stryker. | scripts/mutation-test.mjs |
| `REQ-safety-34fa35da` | Managed-ignore matching anchors the full repository-relative path and does not let '*' match a path separator. | scripts/lib/sync-untrack.mjs |
| `REQ-safety-3571fa51` | By default, the sandbox survey considers only directories with the pre-push or consumer-snapshot prefix. | scripts/lib/prepush-sandbox-cleanup.mjs |
| `REQ-safety-35739a09` | Pricing initialization rejects a budget fallback that does not strictly exceed every listed input and output rate. | scripts/lib/model-pricing.mjs |
| `REQ-safety-3621accf` | An auditor manifest with a per-arm budget rejects every resolvable scored candidate route that lacks pricing during preflight. | scripts/lib/model-eval/executors.mjs |
| `REQ-safety-36ae426f` | Missing-ID, missing-description, or duplicate-ID parser warnings block the historical incident sweep. | scripts/security-memory/refresh-incidents.mjs |
| `REQ-safety-36dbe575` | Each finding's sourceContext contains at most the configured maximum number of sink lines. | scripts/security-triage.mjs |
| `REQ-safety-36fa43ec` | Bootstrap help exits without writing files, and unknown flags are rejected before bootstrap side effects. | scripts/arch-intent-bootstrap.mjs |
| `REQ-safety-3735f48d` | A campaign decision rule must have a finite nonnegative floor margin and a finite positive cost ceiling. | scripts/lib/campaign/config.mjs |
| `REQ-safety-37a2cd87` | Automatic selection rejects a pushed plan if its checkout copy is missing or differs after end-of-line canonicalization. | scripts/check-plan-status.mjs |
| `REQ-safety-37de3b07` | The default setup-cloud prompt confirms only an empty answer, y, or yes after trimming and case normalization. | scripts/setup-cloud.mjs |
| `REQ-safety-380e29a6` | Whitespace-only memory-health numeric environment values are invalid rather than treated as absent. | scripts/memory-health.mjs |
| `REQ-safety-38558c4b` | An invalid consumer overrides file aborts synchronization of that target before writes. | scripts/sync-to-repos.mjs |
| `REQ-safety-385dc6fd` | Importing the DB suites gate does not execute the gate or exit the importing process. | scripts/db-suites-gate.mjs |
| `REQ-safety-3875474d` | The legacy-removal CLI must reject unknown flags before attempting destructive operations. | scripts/lib/remove-legacy-synced.mjs |
| `REQ-safety-38be12a6` | The auditor refuses to run when the selected corpus pool has fewer cases than the tier's minimum sample size. | scripts/model-eval-auditor.mjs |
| `REQ-safety-38e06647` | A configured kernel heading that is missing, after the marker, or split by the marker produces a warning finding. | scripts/check-context-drift.mjs |
| `REQ-safety-38f03d49` | SAST triage rejects a SARIF file whose stat size exceeds the configured maximum before reading it. | scripts/security-triage.mjs |
| `REQ-safety-3904c9f2` | An ok inflight measurement contains at most 15 rows. | scripts/lib/dashboard/schema.mjs |
| `REQ-safety-39378a03` | An unverified deployment selection returns exit code 4 and leaves the env file unchanged. | scripts/azure-doctor.mjs |
| `REQ-safety-3964b244` | tryBuildUsageEvent returns null rather than throwing when usage-event construction fails. | scripts/lib/audit/usage-event.mjs |
| `REQ-safety-396c4ae3` | Selecting a shared provider ceiling requires a nonempty provider list and returns the smallest requested ceiling. | scripts/lib/brainstorm/provider-limits.mjs |
| `REQ-safety-39a68ccd` | Child stdin errors are handled so an early child exit does not crash the parent through an unhandled stream error. | scripts/lib/subprocess.mjs |
| `REQ-safety-39bb1505` | A missing or empty skills source tree causes exit code 2 before any filesystem mutation. | scripts/regenerate-skill-copies.mjs |
| `REQ-safety-3b3448c9` | Preflight rejects an unusable heavy-file list rather than silently running without its declared exclusions. | scripts/run-tests.mjs |
| `REQ-safety-3b3b6177` | Distinct migration mode flags are rejected regardless of argument order. | scripts/setup-postgres.mjs |
| `REQ-safety-3c0b5474` | An existing transaction journal blocks a new transaction using that journal path. | scripts/lib/install/transaction.mjs |
| `REQ-safety-3c7bcaed` | Identity collapse retains duplicate findings whole in the survivor's merged provenance. | scripts/lib/robustness.mjs |
| `REQ-safety-3cb7a65f` | A finding without verification counts toward the verdict unless its enforcement is advisory. | scripts/lib/audit/finding-verification.mjs |
| `REQ-safety-3d3d8e13` | An async callback is not recognized as a synchronous retry wrapper. | scripts/lib/import-binding.mjs |
| `REQ-safety-3d62c83a` | Dismissed entries identified as stale are excluded from the dismissed rulings group. | scripts/lib/ledger.mjs |
| `REQ-safety-3d7cde46` | A stage1 early-filter match is retained when a normalized historical affected file or current finding file is in changedFiles. | scripts/lib/audit/findings-pipeline.mjs |
| `REQ-safety-3dbc249c` | An enabled efficacy rule with zero matched source files reports unverified rather than clean. | scripts/lib/efficacy-lints.mjs |
| `REQ-safety-3e04e96a` | The test guard reporter must emit a versioned JSON report even when no failures are observed, so a missing report is distinguishable from a clean run. | scripts/lib/test-guard-reporter.mjs |
| `REQ-safety-3e1baa05` | The harvester refuses roots with duplicate basenames to prevent default report-name collisions. | scripts/defect-harvest.mjs |
| `REQ-safety-3e301390` | Manifest cost evaluation treats an arm as having cleared its floor only when floorsMet is exactly true. | scripts/lib/model-eval/verdict.mjs |
| `REQ-safety-3e3c8b7c` | An INCOMPLETE audit verdict cannot converge even when its finding counts are zero. | scripts/audit-loop.mjs |
| `REQ-safety-3e80f4b8` | An unreadable or invalid pipeline state makes the interval check report that assessment is not due. | scripts/meta-assess.mjs |
| `REQ-safety-3ecc2b14` | Verification rejects passed when the committed tree differs from the audited tree or committed identity is not provable. | scripts/lib/commit-trailers.mjs |
| `REQ-safety-3efa4e61` | --adopt-only rejects a missing value or a value beginning with --. | scripts/setup-postgres.mjs |
| `REQ-safety-3efca167` | An unresolved push range or failed diff produces a coverage divergence when AUDIT_PUSH_RANGE_REQUIRED is 1. | scripts/check-gate-contracts.mjs |
| `REQ-safety-3fcb07c5` | resolveDbUrl rejects legacy SUPABASE_AUDIT configuration when no supported DSN is configured. | scripts/lib/db/client.mjs |
| `REQ-safety-402dee42` | The spend summary labels unpriced arms and discloses their exclusion from the displayed total. | scripts/lib/bakeoff/progress.mjs |
| `REQ-safety-4048c1f3` | Autofix removes only standalone Markdown link lines whose current targets remain checkable and nonexistent. | scripts/lib/claudemd/autofix.mjs |
| `REQ-safety-40e79a6e` | A well-formed global journal with an unknown or different owner is left in place and reported as foreign. | scripts/lib/install/transaction.mjs |
| `REQ-safety-413ea7f9` | Failure to remove the tier scratch envelope does not prevent sandbox teardown. | scripts/prepush-check.mjs |
| `REQ-safety-417f23b8` | Wiring remains relevant after an incomplete Python UI scan when backend files exist and no frontend was detected. | scripts/lib/context.mjs |
| `REQ-safety-41f11aad` | A nonexistent AUDIT_PREPUSH_PLAN causes select mode to select nothing rather than fall back to automatic selection. | scripts/check-plan-status.mjs |
| `REQ-safety-41ff9925` | The generator rejects unknown flags with exit code 2 before performing filesystem mutations. | scripts/regenerate-skill-copies.mjs |
| `REQ-safety-42312e83` | A list-shaped absence claim is confirmed only when every extracted path is absent. | scripts/lib/audit/finding-verification.mjs |
| `REQ-safety-426f7a83` | Scope merging rejects URL paths and paths containing a node_modules directory component. | scripts/lib/plan-paths.mjs |
| `REQ-safety-4281092b` | A selected reuse threshold has precision at least 0.90 and at most one hard-negative false positive. | scripts/lib/arch-memory/calibrate.mjs |
| `REQ-safety-4298497f` | Campaign selection returns ambiguous rather than choosing a config when multiple configs exist and no ID is supplied. | scripts/lib/campaign/config.mjs |
| `REQ-safety-42a55d3d` | A dry run does not regenerate the source sync manifest. | scripts/sync-to-repos.mjs |
| `REQ-safety-42dcbbda` | The classifier returns unsupported only when the message or code mentions Responses and an unsupported marker is present. | scripts/lib/openai-responses-capability.mjs |
| `REQ-safety-42ff5a1e` | A failed pass or a failing coverage gate makes the audit verdict incomplete. | scripts/lib/audit/finding-assembly.mjs |
| `REQ-safety-435c9da3` | Both path classifiers reject targets that stat successfully but are not regular files with not-a-file. | scripts/lib/path-validation.mjs |
| `REQ-safety-43779761` | A running container with the test-container name is reported as a conflict rather than implicitly removed. | scripts/db-test-container.mjs |
| `REQ-safety-43ca88d8` | An adapter discovery failure produces a warning without preventing other adapters from discovering destinations. | scripts/lib/nav/extract.mjs |
| `REQ-safety-44defac9` | The parser reports invalid criterion severities and categories instead of accepting them. | scripts/lib/plan-criteria-parser.mjs |
| `REQ-safety-44e1d63b` | Failed and control-unavailable adjacency results block convergence even when their fact arrays are empty. | scripts/lib/audit/adjacency-state.mjs |
| `REQ-safety-44eb551c` | An empty CLI-flag scan set produces a scanner failure, including in report-only mode. | scripts/check-cli-flags.mjs |
| `REQ-safety-4518a694` | Sync refresh does not itself commit or push consumer changes. | scripts/sync-refresh.mjs |
| `REQ-safety-4544e4da` | The gate-evidence writer does not write a marker without a cloud run ID, for non-code mode, or without an audited tree. | scripts/lib/audit/gate-evidence.mjs |
| `REQ-safety-455ab3a2` | Extract defaults to two runs and rejects an explicit run count outside the integers from 1 through 5. | scripts/requirements.mjs |
| `REQ-safety-4590ddb0` | A spend reservation is refused when active spend plus the requested amount exceeds the cap. | scripts/lib/store/model-ab.mjs |
| `REQ-safety-45e994f4` | EOL repair updates only ledger rows classified as historical all-CRLF hash matches. | scripts/setup-postgres.mjs |
| `REQ-safety-4614f976` | Embedding candidate selection probes at most maxProbes candidates, defaulting to six. | scripts/lib/azure/embed-discovery.mjs |
| `REQ-safety-462d9070` | Without an accept override, identity ambiguity or a contradictory or observed-but-unintended gap gives a requirement needs-review status. | scripts/lib/requirements/ledger.mjs |
| `REQ-safety-46347a60` | Migration refuses to reapply a ledgered file whose stored hash differs from its canonical source hash. | scripts/setup-postgres.mjs |
| `REQ-safety-46b9cea5` | A Stage 2 review-call failure or unrecognized verdict leaves the candidate unresolved without appending a Stage 2 decision. | scripts/lib/audit/final-adjudication.mjs |
| `REQ-safety-46bca8b0` | Manifest generation throws on reported input errors unless strict mode is explicitly disabled. | scripts/lib/sync-manifest.mjs |
| `REQ-safety-46e3760f` | Transcript construction fails when no round results are selected or discovered. | scripts/build-audit-transcript.mjs |
| `REQ-safety-47052f41` | Premium OpenAI SKUs do not fall back to a family price when their specific price is missing. | scripts/lib/model-pricing.mjs |
| `REQ-safety-470f6926` | Contract digest generation rejects sources with parse failures or recovered parse errors. | scripts/lib/audit/tiered-shadow-contract-digest.mjs |
| `REQ-safety-4727f0b5` | A banding failure does not fail the neighbourhood consultation and leaves records labeled review. | scripts/lib/neighbourhood-query.mjs |
| `REQ-safety-47f22320` | A source read failure, including ENOENT, throws SourceReadError rather than returning an empty source. | scripts/lib/sync-inventory.mjs |
| `REQ-safety-481889e5` | If the debt batch write throws, every candidate remains Stage-1-eligible and receives an incomplete-routing reason. | scripts/lib/audit/stage0-debt-routing.mjs |
| `REQ-safety-481a6a61` | Apply reads reconciliation proposals from the specified map file or the default map file, not from newly generated proposals. | scripts/reconcile-repo-identity.mjs |
| `REQ-safety-4834e9e8` | A timed-out project tool triggers an attempt to kill its entire process tree. | scripts/lib/linter.mjs |
| `REQ-safety-483ad6a8` | Gate-evidence payload construction and marker write failures return a failure result instead of propagating the caught error. | scripts/lib/audit/gate-evidence.mjs |
| `REQ-safety-486883dc` | Default source window planning uses at most three windows per file and divides the file's line and character budgets among them. | scripts/lib/campaign/cited-source.mjs |
| `REQ-safety-48e1f5b5` | Default anchoring of an explicit range must fail on shallow history or when the merge base is missing or ambiguous. | scripts/lib/push-range.mjs |
| `REQ-safety-4903dc5b` | For an existing HEAD, the expected commit and branch or detached state must match before a commit proceeds. | scripts/ship-commit.mjs |
| `REQ-safety-496c21d0` | Confirmed mismatches cause each distinct old hash to be quarantined before new attempts are admitted in the same transaction. | scripts/lib/campaign/promote.mjs |
| `REQ-safety-49876414` | If a reduced envelope still exceeds its budget after truncation, assembly throws EnvelopeBudgetError. | scripts/lib/final-review/envelope.mjs |
| `REQ-safety-4a2b1bac` | Strict skill packaging must reject non-allowlisted files, directories, symlinks, and other special filesystem entries except excluded editor/system basenames and a root-level gate-contract.json file. | scripts/lib/skill-packaging.mjs |
| `REQ-safety-4a41c200` | Indented or malformed criterion-shaped bullets produce errors rather than being silently promoted or discarded. | scripts/lib/plan-criteria-parser.mjs |
| `REQ-safety-4a45e038` | A present but invalid navigation contract causes non-bootstrap runs to exit with code 2. | scripts/nav-audit.mjs |
| `REQ-safety-4a6e5a38` | Adjudicator ground-truth scoring rejects samples lacking either true-positive or false-positive labels. | scripts/model-eval-adjudicator.mjs |
| `REQ-safety-4ae0842a` | Instruction scanning always excludes the configured mandatory directory names and fixtures beneath tests directories. | scripts/lib/claudemd/file-scanner.mjs |
| `REQ-safety-4b35bff9` | In gating mode, any detected unguarded CLI absent from the selected baseline makes the flag check fail. | scripts/check-cli-flags.mjs |
| `REQ-safety-4b6b8635` | A failed, skipped, or truncated repository scope makes the cloud suppression policy unavailable. | scripts/lib/suppression-policy.mjs |
| `REQ-safety-4b7f08a8` | Connection-scoped replay errors are propagated to the drain core without incrementing the artifact retry count. | scripts/lib/durable-write.mjs |
| `REQ-safety-4b874d05` | A failed provider call, parsing error, or response without an assessments array produces a warning and an unassessed placeholder for each candidate. | scripts/lib/requirements/gap-challenge.mjs |
| `REQ-safety-4c00d720` | Refresh rejects --since-commit when its value is empty, absent, or begins with --. | scripts/symbol-index/refresh-args.mjs |
| `REQ-safety-4caaa080` | Sanitizer-wrapped returns no match when its joined-value check identifies the template as combined with another value. | scripts/lib/security/predicates.mjs |
| `REQ-safety-4d5b5fc4` | Autofix defaults to dry-run mode and performs no writes unless dryRun is explicitly false. | scripts/lib/claudemd/autofix.mjs |
| `REQ-safety-4d629e5c` | Sink resolution is unresolved when collected code-flow terminal locations disagree on URI or start line. | scripts/lib/security/sarif.mjs |
| `REQ-safety-4e3565f8` | An aborted refresh signal prevents starting extraction and prevents attempting publication at the respective checkpoints. | scripts/symbol-index/refresh.mjs |
| `REQ-safety-4e71131e` | Grounding checks search only paths extracted from the finding's primary file and detail. | scripts/lib/audit/finding-grounding.mjs |
| `REQ-safety-4eb4cfbe` | Plan production propagates budget stops and egress-gate errors rather than recording them as model failures. | scripts/lib/arm-eval/producers/plan.mjs |
| `REQ-safety-4f56d24a` | An architecture map with a non-null rendered symbol cap warns that the snapshot listing is truncated. | scripts/lib/arch-render.mjs |
| `REQ-safety-4f8d2086` | Sanitizer-wrapped returns bucket C only if every candidate interpolation passes the sanitizer expression check. | scripts/lib/security/predicates.mjs |
| `REQ-safety-4ff6d1b8` | A marked AGENTS.md kernel exceeding its configured byte budget produces a warning finding. | scripts/check-context-drift.mjs |
| `REQ-safety-5006f2bf` | Chunk context marks omitted source ranges and uses unknown-range markers when item locations cannot be determined. | scripts/lib/audit/map-reduce-scheduler.mjs |
| `REQ-safety-50712e1a` | Importing the generator as a module does not run regeneration or terminate the importing process. | scripts/regenerate-skill-copies.mjs |
| `REQ-safety-50d5941b` | An automatic equivalence write cannot overwrite an existing link created by a non-automatic actor or by a null actor. | scripts/lib/store/model-ab.mjs |
| `REQ-safety-5135cd88` | The hook installer skips configuration when Git is unavailable or the repository root is outside a worktree. | scripts/install-git-hooks.mjs |
| `REQ-safety-517e645e` | Except for relocation self-check, the calibration CLI rejects unknown flags before reading probes or writing a report. | scripts/lib/arch-memory/calibrate.mjs |
| `REQ-safety-518b08aa` | A code audit in planless mode exits with code 1 if its effective file filter is empty. | scripts/openai-audit.mjs |
| `REQ-safety-51d20079` | Occurrence matching returns null for failed content resolution, empty canonical quotes, or invalid or out-of-bounds ranges. | scripts/lib/vcs.mjs |
| `REQ-safety-51d51d3f` | Stored click paths contain at most 40 valid steps; excess entries do not cause session rejection. | scripts/lib/store/persona.mjs |
| `REQ-safety-5200673c` | An environment setting write must be refused if no supported encoding makes dotenv read the intended value unchanged. | scripts/lib/env-setting.mjs |
| `REQ-safety-529fdc1d` | The adjudicator manifest executor rejects promotion tier rather than scoring it as screen tier. | scripts/lib/model-eval/executors.mjs |
| `REQ-safety-52e2f083` | A transaction refuses to start when its repo quarantine contains an unresolved install journal. | scripts/lib/install/transaction.mjs |
| `REQ-safety-52e76c44` | A heartbeat updates only a running refresh matching both the refresh ID and repository ID. | scripts/lib/store/arch/refresh-runs.mjs |
| `REQ-safety-52f62433` | Non-dry-run consumer processing acquires a consumer lock and skips the target if acquisition fails. | scripts/sync-to-repos.mjs |
| `REQ-safety-53325142` | Explicit TLS servername or CA settings cannot be combined with DSN sslrootcert, sslcert or sslkey parameters. | scripts/lib/db/client.mjs |
| `REQ-safety-535611a4` | Without explicit acknowledgement, operator-attested participating lineage caps the effective comparative judge tier at C. | scripts/lib/model-eval/verdict.mjs |
| `REQ-safety-54103c09` | A grounding result without contested evidence formats as an empty note. | scripts/lib/audit/finding-grounding.mjs |
| `REQ-safety-548e3e06` | Overall extraction coverage includes a file only if at least one successful run fully covered it. | scripts/lib/requirements/extract.mjs |
| `REQ-safety-55adff20` | Token overlap contributes no evidence when either token set is empty or the smaller set has fewer than two tokens. | scripts/lib/persona/audit-correlator.mjs |
| `REQ-safety-55f069d9` | The instruction linter rejects unknown flags with exit code 3 before applying fixes. | scripts/claudemd-lint.mjs |
| `REQ-safety-5643d6cf` | The renderer skips default map writes when the destination is tracked or its tracking state is indeterminate. | scripts/symbol-index/render-mermaid.mjs |
| `REQ-safety-56740505` | The hook refuses a push when the step runner fails its relocation self-check or lacks a required capability. | scripts/install-prepush-hook.mjs |
| `REQ-safety-56c5a3e3` | Permanent artifact-scoped replay errors quarantine the artifact on the first failure. | scripts/lib/durable-write.mjs |
| `REQ-safety-5701afdd` | Claude refinement suggestions stopped by the token limit are discarded rather than returned as complete suggestions. | scripts/refine-prompts.mjs |
| `REQ-safety-57057afc` | A comparative switch with effective judge tier C is downgraded to manual review. | scripts/lib/model-eval/verdict.mjs |
| `REQ-safety-57464bbd` | A failed audit-reuse check other than a timeout causes a fresh audit rather than reuse. | scripts/install-prepush-hook.mjs |
| `REQ-safety-5752df55` | readClassifiedFile attempts to close an opened descriptor even if reading throws. | scripts/lib/path-validation.mjs |
| `REQ-safety-57f8759b` | Missing incomplete-spend evidence is displayed differently from a measured absence of incomplete snapshots. | scripts/lib/dashboard/sections/campaigns.mjs |
| `REQ-safety-587b0ea6` | Invalid or unreadable tier envelopes are rejected instead of silently choosing another test selection. | scripts/run-tests.mjs |
| `REQ-safety-58bba5d6` | Strict selector mode rejects a --specs glob before running Playwright. | scripts/ux-lock-run.mjs |
| `REQ-safety-58e07b11` | When supplied, the auditor's remaining budget must be finite and greater than zero. | scripts/model-eval-auditor.mjs |
| `REQ-safety-59264513` | A classified claim without an extractable cited entity requires verification. | scripts/lib/audit/finding-verification.mjs |
| `REQ-safety-596a189d` | When DOM stabilization reaches its time cap, it returns an unstabilized result and emits a page-wide warning if a sink is supplied. | scripts/lib/ux-lock/capture.mjs |
| `REQ-safety-598517bb` | The ux-lock runner rejects unknown flags before dispatching a subcommand, except for its relocation self-check path. | scripts/ux-lock-run.mjs |
| `REQ-safety-59b493f7` | The generated hook exits nonzero when it receives a signal it has trapped. | scripts/install-prepush-hook.mjs |
| `REQ-safety-59ba1306` | An unrecognized ambient CLAUDE_BACKEND causes backend resolution to throw. | scripts/lib/anthropic-client.mjs |
| `REQ-safety-59bf32ff` | Safe file reads return null when resolution, opening, validation, or reading fails. | scripts/lib/audit-scope.mjs |
| `REQ-safety-59e38452` | An all-scope exclusion matches every attempt for its snapshot, regardless of plan content hash. | scripts/lib/store/campaign.mjs |
| `REQ-safety-59efa40d` | Debt resolution requires a rationale of at least 20 characters. | scripts/debt-resolve.mjs |
| `REQ-safety-59f82d02` | After the diversity and adjudication checks pass, zero accepted clusters yields insufficient-baseline. | scripts/lib/model-ab-decision.mjs |
| `REQ-safety-5a809a6d` | A snapshot and plan pairing matching an active exclusion is refused before spawning arms. | scripts/bakeoff-collect.mjs |
| `REQ-safety-5a8da792` | An inconclusive write-privilege probe makes schema preflight report not ready. | scripts/lib/store/model-ab.mjs |
| `REQ-safety-5af0c179` | An unknown gate produces a failing result rather than being silently skipped. | scripts/lib/sync-isolation-verify.mjs |
| `REQ-safety-5b0062dd` | Loading domain rules must treat missing or unreadable domain-map configuration as no rules and must exclude malformed rules or domains that do not match the configured domain-name format. | scripts/lib/symbol-index/domain-tagger.mjs |
| `REQ-safety-5b72f5dd` | Adaptive learners must use their fallback behavior unless the sample count and threshold are both finite non-negative numbers and the sample count is at least the threshold, whose default is 30. | scripts/lib/learning/cold-start.mjs |
| `REQ-safety-5beddced` | Named Gemini models share a lineage per major generation rather than per element name. | scripts/lib/model-eval/route-catalog.mjs |
| `REQ-safety-5c16b404` | Invalid or conflicting command-line arguments must be rejected before sync writes begin. | scripts/sync-to-repos.mjs |
| `REQ-safety-5c2848b2` | Decision queue capacity defaults to 64 per type when its configuration is absent or not a positive safe integer. | scripts/lib/learning/decision-logger.mjs |
| `REQ-safety-5c2a5211` | The tiered pipeline rejects runs unless both Gemini review and clean-region adapters are functions. | scripts/lib/audit/tiered-pipeline.mjs |
| `REQ-safety-5c7a214e` | A failed preflight artifact check prevents arm spawning. | scripts/bakeoff-collect.mjs |
| `REQ-safety-5c94ee07` | Projected finding detail and file fields are capped at 400 characters, and category and section at 120 characters. | scripts/lib/final-review/gap-projection.mjs |
| `REQ-safety-5cb2d619` | Changed-chunk selection returns all chunks if any chunk lacks a usable line range or if selection would retain none. | scripts/lib/code-analysis.mjs |
| `REQ-safety-5d9664ee` | Each embedding batch contains at most 25 symbols. | scripts/symbol-index/embed.mjs |
| `REQ-safety-5de9fa49` | Only the repository-root CLAUDE.md can use the configured slim import instead of the ordinary import. | scripts/check-context-drift.mjs |
| `REQ-safety-5df3ddfd` | The dashboard CLI rejects unknown subcommands and unknown long flags. | scripts/build-dashboard.mjs |
| `REQ-safety-5df4c16f` | The manifest driver rejects roles without an executable arm handler before creating a comparison record. | scripts/lib/model-eval/manifest-driver.mjs |
| `REQ-safety-5e31b69b` | A failed refresh-holder lookup or abort produces a LockAbortError rather than proceeding with lock acquisition. | scripts/symbol-index/refresh-lock.mjs |
| `REQ-safety-5e43a652` | Each top-level branch of a sanitizer interpolation joined by \|\| or ?? must be a declared sanitizer call or a string literal. | scripts/lib/security/predicates.mjs |
| `REQ-safety-5e8ffa29` | Outcome sanitization drops records lacking both a primary file and a first affected file. | scripts/lib/sanitizer.mjs |
| `REQ-safety-5fa022ab` | Transcript assembly rejects an empty or non-array rounds argument. | scripts/lib/audit/transcript.mjs |
| `REQ-safety-5fad035a` | finishAndExit waits at most the configured drain cap for buffered stdout before exiting. | scripts/lib/cli-io.mjs |
| `REQ-safety-5fe86373` | A reasonless on-conflict suppression produces a diagnostic and suppresses no findings or diagnostics. | scripts/lib/lint/on-conflict.mjs |
| `REQ-safety-6036a8ff` | The toggle is enabled only when its enabled field is the boolean true. | scripts/lib/arm-eval/toggle.mjs |
| `REQ-safety-603b5bf1` | Budget stops and egress-gate refusals during brainstorm model calls propagate instead of becoming ordinary model failures. | scripts/lib/arm-eval/producers/brainstorm.mjs |
| `REQ-safety-603cdef2` | Strict selector mode fails with exit code 6 on unjustified violations or unresolved alias imports. | scripts/ux-lock-run.mjs |
| `REQ-safety-60574a8a` | Prune skips deletion and demotion when cloud storage is disabled. | scripts/symbol-index/prune.mjs |
| `REQ-safety-60a66354` | A degraded fresh gap assessment preserves a matched prior review gap if one exists; otherwise reconciliation records a null gap. | scripts/lib/requirements/ledger.mjs |
| `REQ-safety-61000744` | The npm-arguments check must fail when a scanned path cannot be inspected or read, or is a symlink. | scripts/check-npm-run-args.mjs |
| `REQ-safety-615b5a18` | A human-readable code-audit report warns when one or more audit passes failed. | scripts/openai-audit.mjs |
| `REQ-safety-61672081` | Gate-evidence payload construction requires an explicitly supplied, nonempty branch string or null for detached HEAD. | scripts/lib/audit/gate-evidence.mjs |
| `REQ-safety-617f1d6e` | A target stopped by the open-sync-PR guard must not acquire a consumer lock or proceed to consumer writes. | scripts/sync-to-repos.mjs |
| `REQ-safety-618b7007` | Mutation targets with empty source or test lists are rejected before execution. | scripts/mutation-test.mjs |
| `REQ-safety-61aebbe6` | Cited-source resolution processes at most four paths extracted from a finding's section. | scripts/lib/campaign/cited-source.mjs |
| `REQ-safety-61bf7b24` | A decision-grade comparison must have tieredRunStatus complete and the current collector-stamped contract epoch. | scripts/lib/audit/tiered-shadow-summary.mjs |
| `REQ-safety-61d94ba5` | Digest extraction rejects a configured region name that is missing or matches multiple declarations. | scripts/lib/audit/tiered-shadow-contract-digest.mjs |
| `REQ-safety-622ba64e` | Sibling discovery returns an ambiguous result rather than selecting a source repo when multiple candidates match. | scripts/lib/shared-cloud-config.mjs |
| `REQ-safety-6238a56f` | Refresh branch-publishing opt-in defaults to false and is enabled by --allow-branch-publish. | scripts/symbol-index/refresh-args.mjs |
| `REQ-safety-627dd3d9` | An auditable untracked file is reported as unreferenced when neither its normalized path nor basename occurs in the plan. | scripts/lib/diff-scope-admission.mjs |
| `REQ-safety-628088d7` | Unusable declared block holds abort synchronization of the target before writes. | scripts/sync-to-repos.mjs |
| `REQ-safety-633acbfd` | When both forms exist and legacy tracking is tracked or unknown, reads use directory entries and report pending reconciliation. | scripts/lib/debt-ledger.mjs |
| `REQ-safety-64221ca9` | Vue, Svelte, and Razor files return no line-comment prefix for annotation markers. | scripts/lib/file-taxonomy.mjs |
| `REQ-safety-6462fe74` | Each generation pass requires a successful spend reservation before its model call. | scripts/lib/audit-shadow.mjs |
| `REQ-safety-6474b0a2` | Cloud FP patterns with unparseable decay anchors are excluded from the resolved policy and reported to stderr. | scripts/lib/suppression-policy.mjs |
| `REQ-safety-64bbbecc` | A computed verdict and next action must be allowed as an exact pair by the applicable decision-table row or be replaced by its fallback. | scripts/lib/model-eval/verdict.mjs |
| `REQ-safety-64f7e793` | Automatic consumer dependency installation is limited to npm and pnpm. | scripts/lib/install/deps.mjs |
| `REQ-safety-657a655b` | The retro unscanned-identity scenario requires exit 1 and stderr containing 'is not a candidate of scan'. | scripts/lib/gate-honesty/oracles.mjs |
| `REQ-safety-65a71480` | The committed wine consumer has the manual merge policy. | scripts/lib/consumer-repos.mjs |
| `REQ-safety-67641bfe` | When the map failure rate exceeds the configured threshold, REDUCE is skipped and available map findings are retained. | scripts/lib/audit/map-reduce-scheduler.mjs |
| `REQ-safety-67d10dff` | The run permits at most twice the number of eligible symbols in split retry calls across all batches. | scripts/symbol-index/summarise.mjs |
| `REQ-safety-6890ef0c` | A valid blocked detector result prevents convergence with reason detector-undispositioned when finding counts pass. | scripts/lib/audit/convergence.mjs |
| `REQ-safety-68a6492c` | Measured unread changed lines prevent convergence after the finding and detector gates pass. | scripts/lib/audit/convergence.mjs |
| `REQ-safety-68e34ad4` | Band calibration failures are logged without failing an otherwise successful refresh. | scripts/symbol-index/refresh.mjs |
| `REQ-safety-6952df57` | On Windows, Git environment sanitization removes Git-local variable names case-insensitively. | scripts/lib/git-env-sanitize.mjs |
| `REQ-safety-6971ea67` | A Stage 1 triager call failure escalates the candidate rather than dismissing it. | scripts/lib/audit/stage1-triage.mjs |
| `REQ-safety-69f6fe92` | A bare HTTP 400 or 404 without a recognized unsupported signal is classified as unverified. | scripts/lib/azure/embed-discovery.mjs |
| `REQ-safety-6a0a1336` | The debt report lists upstream-owned entries separately and directs the operator to report rather than resolve them. | scripts/debt-review.mjs |
| `REQ-safety-6a2c4d99` | An unavailable debt ledger causes the budget checker to exit 1 rather than report a successful budget evaluation. | scripts/debt-budget-check.mjs |
| `REQ-safety-6a535c14` | A source-repo-only check is skipped outside the source repository before its environment requirements are evaluated. | scripts/maintenance-checks.mjs |
| `REQ-safety-6b30d096` | Pool initialization rejects Supabase pooler connections targeting port 6543, including effective query-string overrides. | scripts/lib/db/client.mjs |
| `REQ-safety-6b4e6c26` | A cloud-store query failure is reported as unavailable without preventing the local readiness result. | scripts/phase7-check.mjs |
| `REQ-safety-6b660806` | An rmSync options object containing a spread, computed property or method is reported with properties set to null. | scripts/lib/find-rmsync-sites.mjs |
| `REQ-safety-6b69169f` | A failed strict pragma sweep skips the duplicate-justification write rather than treating the sweep as empty. | scripts/symbol-index/refresh.mjs |
| `REQ-safety-6bfed9ee` | Adjacency composition checks that a clean result is earned before returning it. | scripts/lib/audit/adjacency-compose.mjs |
| `REQ-safety-6c14fa97` | An explicitly specified merge policy must be auto or manual; an absent policy resolves to auto. | scripts/lib/consumer-repos.mjs |
| `REQ-safety-6c87a2b4` | An archive-lane clean result skips the code audit only when the lane exits zero and returns the exact clean token. | scripts/install-prepush-hook.mjs |
| `REQ-safety-6c91ef79` | An unsupported architecture-analysis stack is reported as skipped rather than analyzed clean. | scripts/lib/audit/architecture-pass.mjs |
| `REQ-safety-6cc10aab` | A none-found deployment selection returns exit code 5 and leaves the env file unchanged. | scripts/azure-doctor.mjs |
| `REQ-safety-6cf885cf` | Sandbox owner parsing accepts only a positive safe-integer decimal suffix without a leading zero or a second preceding hyphen. | scripts/lib/prepush-sandbox-cleanup.mjs |
| `REQ-safety-6d792287` | A divergence refusal leaves the affected destination unwritten and causes the run to fail. | scripts/sync-to-repos.mjs |
| `REQ-safety-6da92819` | When the DB gate runs, AUDIT_LOOP_DB_TESTS_REQUIRED=1 turns environmental suite skips into failures. | scripts/db-suites-gate.mjs |
| `REQ-safety-6dbb3cfb` | Staged-scope classification refuses existing directories and absent paths identified as HEAD trees. | scripts/lib/worktree-identity.mjs |
| `REQ-safety-6dd4dfb5` | Path-scope assigns bucket D only when the rule has the test suffix and the primary path matches a configured glob. | scripts/lib/security/predicates.mjs |
| `REQ-safety-6ddfd615` | Legacy removal must abort before mutations if candidate validation records a hash or Git-state error. | scripts/lib/remove-legacy-synced.mjs |
| `REQ-safety-6defcf38` | A full refresh with zero symbols and unavailable tracked-file information warns that the empty-index check is incomplete. | scripts/lib/symbol-index/graph-coverage.mjs |
| `REQ-safety-6e3945cd` | An unverified embedding probe stops selection immediately and returns no selected deployment. | scripts/lib/azure/embed-discovery.mjs |
| `REQ-safety-6eb73b41` | A failure to inspect a live or shadowing skill surface exits 1 even without --gate. | scripts/check-stale-skill-surface.mjs |
| `REQ-safety-6ee8ed29` | Map-unit concurrency is bounded by the configured concurrency limit, and acquired slots are released even on failure. | scripts/lib/audit/map-reduce-scheduler.mjs |
| `REQ-safety-6f791fd1` | The tiered adjudication per-call timeout is at least one millisecond. | scripts/lib/config.mjs |
| `REQ-safety-6f93947b` | An invalid or inconsistent REDUCE response is rejected without partially applying its decisions. | scripts/lib/audit/map-reduce-scheduler.mjs |
| `REQ-safety-6f99271f` | Visual contract surfaces require positive integer node and interactive budgets. | scripts/lib/visual/schema.mjs |
| `REQ-safety-6ffe629f` | Adjacency configuration bounds are clamped to their individually specified minimum and maximum values. | scripts/lib/config.mjs |
| `REQ-safety-703cf9f6` | Manifest generation exits with code 2 without writing artifacts when the dataset hash differs from worksheet state. | scripts/cheap-triager-validate.mjs |
| `REQ-safety-7076c9f3` | REDUCE decisions are rejected as a whole when validation finds any violation. | scripts/lib/robustness.mjs |
| `REQ-safety-709410d5` | Candidates whose fingerprints appear in debt-writer rejections remain Stage-1-eligible and receive an incomplete-routing reason. | scripts/lib/audit/stage0-debt-routing.mjs |
| `REQ-safety-70c29be7` | Bundle resolution throws MissingEntryPointError when any declared entry point is absent. | scripts/lib/sync-inventory.mjs |
| `REQ-safety-70ec3ee6` | A ledger-context failure does not prevent the policy pack from loading repository prose sections. | scripts/lib/brainstorm/policy-context.mjs |
| `REQ-safety-714b72e8` | When the REDUCE payload cannot fit its budget, REDUCE is skipped and available map findings are retained. | scripts/lib/audit/map-reduce-scheduler.mjs |
| `REQ-safety-71d2bf7e` | Adjudicator context preparation rejects an empty ground-truth corpus before any arm executes. | scripts/lib/model-eval/executors.mjs |
| `REQ-safety-71e29dba` | Without a commit SHA, the final-review card does not emit a record-fix command. | scripts/lib/final-review-credit.mjs |
| `REQ-safety-7226a5fd` | A CLI code audit with an INCOMPLETE verdict sets exit code 3 after producing its report. | scripts/openai-audit.mjs |
| `REQ-safety-7227c4b5` | Static nav audits exit 2 if source discovery fails rather than reporting an empty audit. | scripts/nav-audit.mjs |
| `REQ-safety-72a1edb4` | Garbage collection passes probed hashes to the deletion executor for rechecking. | scripts/sync-to-repos.mjs |
| `REQ-safety-72a6afe9` | When the LLM budget is active, each structured SDK call disables SDK retries and runs through the budget reservation seam. | scripts/lib/audit/llm-helpers.mjs |
| `REQ-safety-72ccbd09` | Legacy cleanup rejects unknown flags and unexpected positional arguments before inspecting surfaces. | scripts/install-skills.mjs |
| `REQ-safety-73406fd1` | The extraction manifest is removed after the extract subprocess finishes or fails. | scripts/symbol-index/refresh-subprocess.mjs |
| `REQ-safety-73444e47` | Nearest re-raise lookup restricts matches to the requested repository, embedding model, and dimension. | scripts/lib/semantic-suppression.mjs |
| `REQ-safety-738201c8` | A failed architecture git probe produces an uncertain outcome instead of treating the failure as zero commits. | scripts/learning/backfill-outcomes.mjs |
| `REQ-safety-738a439d` | Untracking dry runs return matching tracked paths without modifying the git index. | scripts/lib/sync-untrack.mjs |
| `REQ-safety-751cbcfc` | A failure to remove .github/skills causes exit code 1 before destination copying. | scripts/regenerate-skill-copies.mjs |
| `REQ-safety-753d3186` | Statically enumerated navigation targets have at most medium confidence. | scripts/lib/nav/extract.mjs |
| `REQ-safety-75f97d88` | Reopened findings and stale-ruling releases are passed as exemptions to the false-positive suppression passes. | scripts/lib/audit/finding-assembly.mjs |
| `REQ-safety-76287f50` | The clone updater uses a fast-forward-only pull and stops if that pull fails. | scripts/update-auditloop.mjs |
| `REQ-safety-7632fe48` | The semantic suppression threshold is constrained to 0.5 through 1 and defaults to 0.92. | scripts/lib/config.mjs |
| `REQ-safety-76a4e143` | Each declared poison pill requires tmpdir isolation and a timeout between 1 and 600000 milliseconds. | scripts/check-gate-poison-pills.mjs |
| `REQ-safety-78932476` | Requirements whose provenance freshness cannot be verified are excluded from the displayed rubric. | scripts/lib/requirements/context.mjs |
| `REQ-safety-789a742e` | A selected reuse or extend threshold is strictly above the hard-negative ceiling when that ceiling exists. | scripts/lib/arch-memory/calibrate.mjs |
| `REQ-safety-7915857d` | Client creation rejects a default CLI timeout outside 100 to 3600000 milliseconds or a non-finite value. | scripts/lib/anthropic-client.mjs |
| `REQ-safety-7974bae4` | The DB suite enrolment gate fails if it scans no test files or finds no tests mentioning AUDIT_DB_TEST_URL. | scripts/check-db-suite-enrolment.mjs |
| `REQ-safety-79792424` | Every OSS request attempt must clear its timeout and heartbeat timers on success, failure, retry, or JSON-schema-to-tool fallback. | scripts/lib/oss-structured-output.mjs |
| `REQ-safety-798c28f0` | Importing the installer module does not start legacy cleanup. | scripts/install-skills.mjs |
| `REQ-safety-799c753e` | A pairing exclusion matches only its snapshot and plan content hash, treating two null hashes as equal. | scripts/lib/store/campaign.mjs |
| `REQ-safety-79bbe9e5` | Brief provider calls are raced against their attempt budgets and aborted when the race rejects. | scripts/lib/context.mjs |
| `REQ-safety-79d066d5` | Coverage reports with builder-detected invariant violations have incomplete status and a fail gate. | scripts/lib/audit/file-coverage.mjs |
| `REQ-safety-7a30b56a` | For differing copies in an untracked mixed ledger, reads retain the per-entry copy and report its topic ID as conflicted. | scripts/lib/debt-ledger.mjs |
| `REQ-safety-7a76077c` | A detached HEAD qualifies for the incident sweep only when it matches the remote default branch tip. | scripts/security-memory/refresh-incidents.mjs |
| `REQ-safety-7ab6fa30` | Files without a resolved project are reported as project problems rather than treated as successfully analyzed. | scripts/lib/linter.mjs |
| `REQ-safety-7ad28ddf` | Fuzzy scanning skips node_modules, vendor, build outputs, documentation and configured tool directories. | scripts/lib/plan-paths.mjs |
| `REQ-safety-7af03e1b` | Memory-health exits with code 2 before querying metrics when an explicitly supplied numeric configuration value is invalid. | scripts/memory-health.mjs |
| `REQ-safety-7ba6f109` | Malformed arguments are rejected rather than treated as absent selectors or flags. | scripts/sync-to-repos.mjs |
| `REQ-safety-7c3769c9` | The adjudication summary returns a nonzero exit code when any produced verdict was not recorded. | scripts/lib/campaign/adjudicate.mjs |
| `REQ-safety-7c6ea28c` | A new spend reservation is refused if any reservation is still reserved at or beyond the active TTL. | scripts/lib/store/model-ab.mjs |
| `REQ-safety-7c74b0b6` | A refused generation-pass reservation stops the remaining passes of that stage. | scripts/lib/audit-shadow.mjs |
| `REQ-safety-7cc47f09` | The shadow report falls back to the current repository's local log when the cloud read returns an error. | scripts/tiered-shadow-report.mjs |
| `REQ-safety-7d09f30f` | A semgrep scan is limited to 60 seconds and a timeout is treated as a tool error rather than a passing scan. | scripts/security-memory/incident-status.mjs |
| `REQ-safety-7df1b102` | An invalid target selection exits with an error instead of syncing all registered consumers. | scripts/sync-to-repos.mjs |
| `REQ-safety-7e111a44` | Discovery evaluation bounds malformed-finding details before storing them in attempt records. | scripts/model-eval-discovery.mjs |
| `REQ-safety-7e5e6247` | Forced reassessment refuses a target and context set larger than 180 rather than splitting it across calls. | scripts/lib/requirements/gap-challenge.mjs |
| `REQ-safety-7e66ee03` | Failure to record a safe final-review marker causes a nonzero exit even after output has been emitted. | scripts/gemini-review.mjs |
| `REQ-safety-7e84364d` | An explicitly configured merge policy must be auto or manual; other values cause an error. | scripts/lib/consumer-repos.mjs |
| `REQ-safety-7ea5392e` | Registered profiles, their extension arrays, and their tool configuration arrays are frozen. | scripts/lib/language-profiles.mjs |
| `REQ-safety-7ee1eda9` | Azure routes with an unrecognized lineage family or Google lineage fail route resolution. | scripts/lib/model-eval/route-catalog.mjs |
| `REQ-safety-7f31eff1` | Pricing initialization rejects empty price tables and zero maxima for either input or output rates. | scripts/lib/model-pricing.mjs |
| `REQ-safety-7fcedbfe` | Missing and unparseable plan dependencies are reported separately from satisfied dependencies. | scripts/lib/plan-status.mjs |
| `REQ-safety-7fd9d1b9` | The subject guard returns a refusal for zero subject files unless scope is full and no file filter is active. | scripts/lib/audit-scope.mjs |
| `REQ-safety-8051293c` | Without a selected plan, an unrecognized or failed no-plan decision refuses the push. | scripts/install-prepush-hook.mjs |
| `REQ-safety-80c13d2a` | Creating a resolved scope recursively freezes its arm data, including nested values, even when a parent object was already frozen. | scripts/lib/bakeoff/scope.mjs |
| `REQ-safety-80ce5da1` | Event-wiring findings retain the raw finding's enforcement value during standardization. | scripts/lib/audit/event-wiring-pass.mjs |
| `REQ-safety-81241f75` | A quickfix pattern with a non-finite or out-of-range acceptance rate or a negative or non-finite hit count is not skipped. | scripts/lib/learning/quickfix-stats.mjs |
| `REQ-safety-8213b65d` | Comparative cost-based switching is evaluated only after the candidate passes all configured comparative floors. | scripts/lib/model-eval/verdict.mjs |
| `REQ-safety-829774ef` | Automatic teardown removes the container by the ID returned by this invocation's successful docker run. | scripts/db-test-container.mjs |
| `REQ-safety-82e1b053` | An OSS route has known lineage only when its resolved model belongs to the reviewed pool for its role. | scripts/lib/model-eval/route-catalog.mjs |
| `REQ-safety-83c0d8dc` | A failed Git tracking query is classified as indeterminate unless the absence of a repository is provable. | scripts/symbol-index/render-mermaid.mjs |
| `REQ-safety-83cc7834` | A normalization or egress-gate failure falls back to deterministic normalization of the redacted intent. | scripts/lib/neighbourhood-query.mjs |
| `REQ-safety-83d09f62` | A budget-guarded free-text call reserves spending before dispatch unless given a pre-existing reservation ID. | scripts/lib/arm-eval/producers/model-call.mjs |
| `REQ-safety-83f0cfd4` | Both lock wrappers must attempt ownership-checked release after the callback completes or throws. | scripts/lib/file-lock.mjs |
| `REQ-safety-8461b1a9` | Reassess-gaps rejects inline --flag=value syntax rather than silently ignoring a requested option. | scripts/requirements.mjs |
| `REQ-safety-8474969f` | Installation and uninstallation leave nonempty existing hooks without a recognized management marker unchanged. | scripts/install-prepush-hook.mjs |
| `REQ-safety-8486c8fc` | A write is rejected when stripping NUL characters would cause two keys in a plain object to collide. | scripts/lib/db/query.mjs |
| `REQ-safety-84b186d2` | A budget-stopped auditor run reports null metrics, verdict, and next action while retaining completed outputs and recorded cost. | scripts/model-eval-auditor.mjs |
| `REQ-safety-84c486e1` | An audited partial render with unmeasurable changed lines records an invariant violation when diff evidence was expected. | scripts/lib/audit/file-coverage.mjs |
| `REQ-safety-85ddbe72` | Forced gap reassessment requires between one and 20 distinct nonblank target IDs. | scripts/lib/requirements/gap-challenge.mjs |
| `REQ-safety-85f3b8e1` | Files without a safe line-comment prefix must use header-only diff annotation. | scripts/lib/diff-annotation.mjs |
| `REQ-safety-86161464` | Sanitizer-wrapped returns no match unless the masked sink window contains exactly one detected template. | scripts/lib/security/predicates.mjs |
| `REQ-safety-8644bc69` | Fallback line chunking advances by at least one line even when the token budget is very small. | scripts/lib/code-analysis.mjs |
| `REQ-safety-871970a4` | Force-release of an owned lock with an expected snapshot requires both its PID and token to match the snapshot. | scripts/lib/file-lock.mjs |
| `REQ-safety-87347a18` | Check mode and dry-run mode do not write sync targets. | scripts/sync-shared-audit-refs.mjs |
| `REQ-safety-873bd57d` | Capture-completeness report failures produce unexpected-error rather than a successful measurement. | scripts/lib/dashboard/collect-telemetry.mjs |
| `REQ-safety-874d7221` | Legacy removal must abort before mutations when a candidate tracked file is modified unless --force-dirty is set. | scripts/lib/remove-legacy-synced.mjs |
| `REQ-safety-87522eb7` | An interactive fix writes only after the user confirms with y or yes, ignoring case and surrounding whitespace. | scripts/azure-doctor.mjs |
| `REQ-safety-8756d850` | Apparatus generation does not call the gate when any generation cell received no provider reply. | scripts/solo-control-audit.mjs |
| `REQ-safety-8817d5a4` | After journal recovery, dry-run reports deletable files without executing a cleanup transaction or reconciling receipts. | scripts/install-skills.mjs |
| `REQ-safety-881bfa82` | Nav bootstrap exits with code 2 instead of writing a live-derived contract when live verification fails. | scripts/nav-audit.mjs |
| `REQ-safety-887e7d83` | Default OpenAI model selection excludes specialized variants unless their exact variant is requested. | scripts/lib/model-resolver.mjs |
| `REQ-safety-88da37c1` | Campaign selection reports unknown-id when a requested ID is absent from the loaded configs. | scripts/lib/campaign/config.mjs |
| `REQ-safety-88db9e5f` | Session append fails rather than assigning a round that is not a safe integer. | scripts/lib/brainstorm/session-store.mjs |
| `REQ-safety-89055bc7` | A visual gate exits with code 2 when gateUnverifiedReason reports that its coverage cannot be verified. | scripts/visual-audit.mjs |
| `REQ-safety-890c0cc3` | Reconcile reports intent receipts without automatically retrying their provider calls. | scripts/campaign.mjs |
| `REQ-safety-896491c6` | Reduced-envelope truncation never cuts the plan content. | scripts/lib/final-review/envelope.mjs |
| `REQ-safety-89879252` | Outcome ledger reads use the selected latest session's repository ID to scope finding hashes. | scripts/lib/store/persona-outcomes.mjs |
| `REQ-safety-899b8d39` | Extraction fails before calling the model if an oversized file cannot be split into parts within the token budget. | scripts/lib/requirements/extract.mjs |
| `REQ-safety-89de0301` | The refresh boolean flags reject inline values instead of silently accepting them. | scripts/symbol-index/refresh-args.mjs |
| `REQ-safety-89ea77f6` | Recovery leaves a valid rollback-failed journal in place without automatically reconciling its entries. | scripts/lib/install/transaction.mjs |
| `REQ-safety-8a4a171f` | A configured database CA file must be readable and contain a PEM certificate marker, even when TLS is disabled. | scripts/lib/db/client.mjs |
| `REQ-safety-8aaf8a2a` | An architecture snapshot read error other than ENOENT remains unexpected-error even when a domain roster is available. | scripts/lib/dashboard/collect-reference.mjs |
| `REQ-safety-8b0638ab` | The orphan detector propagates partial, skipped, and error scope states instead of reporting its own clean or findings verdict. | scripts/lib/audit/orphan-introduced.mjs |
| `REQ-safety-8b12d81e` | If removing a tracked candidate from the Git index fails, legacy removal must not unlink that candidate. | scripts/lib/remove-legacy-synced.mjs |
| `REQ-safety-8b327ffd` | Metrics report an unverified verdict when no probes resolve. | scripts/lib/arch-memory/calibrate.mjs |
| `REQ-safety-8bc5017e` | The convergence reward penalizes stopping before convergence by 2 and rewards stopping at convergence by 1. | scripts/lib/learning/replay.mjs |
| `REQ-safety-8c13c0a7` | An unreadable shadowing skill surface counts as a target error rather than a clean inspection. | scripts/sync-to-repos.mjs |
| `REQ-safety-8d03d0ca` | Adjacency composition merges analysis, bouncer, and bouncer-degradation incompleteness before building the result state. | scripts/lib/audit/adjacency-compose.mjs |
| `REQ-safety-8d39863c` | When the DB gate runs, AUDIT_LOOP_DB_TESTS_REQUIRED=1 overrides AUDIT_LOOP_DB_TESTS_SKIP=1. | scripts/db-suites-gate.mjs |
| `REQ-safety-8d6de548` | The audit loop rejects unknown flags after the mode and plan-file arguments. | scripts/audit-loop.mjs |
| `REQ-safety-8e0c90d2` | Removing a topic with an unresolved legacy-versus-directory conflict throws rather than deleting either copy. | scripts/lib/debt-ledger.mjs |
| `REQ-safety-8e2be8b0` | A failed budget-guarded free-text call reconciles with unknown usage and rethrows the error. | scripts/lib/arm-eval/producers/model-call.mjs |
| `REQ-safety-8e484c28` | countLinesOrNull returns null for unreadable files, non-regular files, and files larger than maxBytes. | scripts/lib/file-io.mjs |
| `REQ-safety-8fd010b5` | Failed Git-local variable discovery returns the static baseline and is retried on the next call. | scripts/lib/git-env-sanitize.mjs |
| `REQ-safety-8ff20572` | The disposable database guard rejects a test URL whose database identity matches the supplied production URL. | scripts/lib/db/client.mjs |
| `REQ-safety-904cfdca` | A failed dependency preflight prevents the audit loop from starting its audit rounds. | scripts/audit-loop.mjs |
| `REQ-safety-908aae83` | Debt backfill rejects approved records whose affectedFiles is not a nonempty array. | scripts/debt-backfill.mjs |
| `REQ-safety-9169787d` | A finding records messageTruncated when its redacted message exceeds maxMessageChars. | scripts/lib/security/sarif.mjs |
| `REQ-safety-9178a272` | Once the diversity minimum is met, any pending cluster prevents ranking and yields awaiting-adjudication. | scripts/lib/model-ab-decision.mjs |
| `REQ-safety-92396c70` | Diff-scope notices warn when changed files of an unrecognised type were not audited. | scripts/lib/diff-scope-admission.mjs |
| `REQ-safety-928288da` | Refresh argument parsing rejects unknown flags before returning parsed arguments. | scripts/symbol-index/refresh-args.mjs |
| `REQ-safety-928edeff` | Extract subprocess errors other than a timed-out signal termination are rethrown. | scripts/symbol-index/refresh-subprocess.mjs |
| `REQ-safety-9341b17f` | A failed repository template build removes its temporary directory and throws rather than returning a fixture. | tests/helpers/fixtures.mjs |
| `REQ-safety-935e451c` | The drift CLI checks measurability before computing a score for the active snapshot. | scripts/symbol-index/drift.mjs |
| `REQ-safety-93a86aa5` | The auditor rejects candidate routes that do not use openai-compatible transport. | scripts/model-eval-auditor.mjs |
| `REQ-safety-941455d7` | Degraded or partial ownership detection emits a warning about the resulting ranking uncertainty. | scripts/debt-review.mjs |
| `REQ-safety-945154cc` | A sink region exceeding maxSinkLines produces no sink window rather than a truncated window. | scripts/lib/security/predicates.mjs |
| `REQ-safety-946ee5ca` | A drain with no registered writers returns unavailable without processing artifacts. | scripts/lib/durable-write.mjs |
| `REQ-safety-94b12182` | A blocked canary forces an incomplete verdict and a non-converged convergence result. | scripts/lib/audit/finding-assembly.mjs |
| `REQ-safety-94db6992` | Audit cleanup defaults to a dry run and removes candidates only when --apply is present. | scripts/audit-clean.mjs |
| `REQ-safety-94eef89f` | The worksheet command writes a grading template with blank human verdicts rather than fabricating grades. | scripts/cheap-triager-validate.mjs |
| `REQ-safety-94f309c3` | A generator with no runs or any ungradeable run receives the outcome could_not_run. | scripts/verify-anchor-contract.mjs |
| `REQ-safety-957ee6be` | Sandbox checks are not run when the required observed dependency graph is absent from the local artifact root. | scripts/prepush-check.mjs |
| `REQ-safety-958d532b` | The stale-preimage sweep does not remove symlink candidates or directories younger than the configured age. | scripts/lib/audit/diff-scope-resolver.mjs |
| `REQ-safety-95ac98ab` | A round excluded from the final-review transcript because it cannot be read is reported to stderr. | scripts/audit-loop.mjs |
| `REQ-safety-95d5f123` | Progress reporting stops after explaining a campaign scope resolution failure rather than reporting campaign metrics. | scripts/lib/bakeoff/progress.mjs |
| `REQ-safety-95f3370a` | Offline adjudication requires valid adjudications and an expect_clean report containing a perCase array. | scripts/model-eval-auditor.mjs |
| `REQ-safety-962264ea` | Journal recovery errors or unresolved recovery failures abort legacy cleanup. | scripts/install-skills.mjs |
| `REQ-safety-97a0da71` | Aborting a refresh run updates only a running row matching both the refresh ID and repository ID. | scripts/lib/store/arch/refresh-runs.mjs |
| `REQ-safety-97bcf9c6` | An unreadable .auditignore other than a missing file produces a warning that its exclusions were not applied. | scripts/openai-audit.mjs |
| `REQ-safety-97ee0f41` | When both forms exist and legacy tracking is tracked or unknown, ordinary mutations leave the legacy file untouched. | scripts/lib/debt-ledger.mjs |
| `REQ-safety-980aa2cd` | Provider errors produce null results with diagnostics and are not retried by splitting the failed batch. | scripts/symbol-index/summarise.mjs |
| `REQ-safety-986fcee5` | Corpus visible input contains the diff and changed files, while defect descriptions and rubrics remain in hidden ground truth. | scripts/lib/model-eval/known-defect-corpus.mjs |
| `REQ-safety-98775c73` | Coercing an incoherent verdict pair sets the method to unverifiable and the outcome to needs_triage. | scripts/lib/campaign/adjudicate.mjs |
| `REQ-safety-98a4eac4` | A failed pragma sweep yields an uncertain arch-memory outcome rather than divergence-unjustified. | scripts/learning/backfill-outcomes.mjs |
| `REQ-safety-98cd0ae2` | Forced gap reassessment refuses unknown target or extra-context IDs before calling the classifier. | scripts/lib/requirements/gap-challenge.mjs |
| `REQ-safety-98f40acd` | The visual audit adds a warning for each requested device-theme state that failed capture. | scripts/visual-audit.mjs |
| `REQ-safety-99129949` | Adjacency analysis checks changed-file and changed-line limits before materializing the unified diff. | scripts/lib/audit/adjacency-detector.mjs |
| `REQ-safety-991cf4e1` | If node_modules link detachment fails, sandbox removal stops without recursively removing the sandbox. | scripts/lib/prepush-sandbox-cleanup.mjs |
| `REQ-safety-991fb89a` | An allowlist round with an explicit base throws a fatal scope error if base resolution fails or yields a non-full object ID. | scripts/lib/finalize-outcomes.mjs |
| `REQ-safety-992cfcbd` | A persisted toggle budget is valid only if absent, null or a finite positive JSON number. | scripts/lib/arm-eval/toggle.mjs |
| `REQ-safety-9955cdf9` | Safe reads reject non-regular files and files larger than 2 MiB. | scripts/lib/audit-scope.mjs |
| `REQ-safety-99619522` | The name-status parser rejects nonempty streams that are not NUL-terminated or have missing or empty path fields. | scripts/lib/audit/file-coverage.mjs |
| `REQ-safety-99a1cd2c` | Systemic findings inherit important and quick-fix flags from any effective source and are marked non-mechanical. | scripts/lib/robustness.mjs |
| `REQ-safety-9a2d407f` | Ownership partitioning preserves mixed-ownership and fileless debt entries as actionable. | scripts/lib/debt-review-helpers.mjs |
| `REQ-safety-9a3eb2ca` | The loop does not declare convergence when ledger suppression was unavailable. | scripts/audit-loop.mjs |
| `REQ-safety-9a402d3f` | Debt backfill falls back to a local debt context when cloud identity resolution fails. | scripts/debt-backfill.mjs |
| `REQ-safety-9a4f92f5` | Brainstorm Gemini safety-blocked responses return blocked with no text, even if response text exists. | scripts/lib/brainstorm/gemini-adapter.mjs |
| `REQ-safety-9a872b7e` | The commit helper refuses to commit the whole index when no --path is provided. | scripts/ship-commit.mjs |
| `REQ-safety-9ad1b63d` | Citation scans report an unresolvable citation-budget finding when a document exceeds the configured citation limit. | scripts/lib/doc-citations.mjs |
| `REQ-safety-9af1168f` | Install timeout inputs outside the positive safe-integer range up to 2147483647 milliseconds fall back to the phase default. | scripts/lib/install/deps.mjs |
| `REQ-safety-9bb6c6d6` | writeVerdict rejects calls made with dryRun enabled. | scripts/campaign.mjs |
| `REQ-safety-9bf4457e` | The sync CLI rejects unknown flags before executing its mutating path. | scripts/sync-shared-audit-refs.mjs |
| `REQ-safety-9bf9a126` | Preauthorised commits are refused when the commit-time preauthorisation evaluation fails. | scripts/ship-commit.mjs |
| `REQ-safety-9cab8690` | Gap reassessment with --dry-run does not write the ledger. | scripts/requirements.mjs |
| `REQ-safety-9cac5aeb` | Home needs rows are capped at MAX_NEEDS_ROWS and each row has an integer severity from 1 through 3. | scripts/lib/dashboard/schema.mjs |
| `REQ-safety-9cfdc2a1` | Every discovered source skill is validated against the strict file allowlist before any filesystem mutation. | scripts/regenerate-skill-copies.mjs |
| `REQ-safety-9dff0f44` | Identity verification rejects a changed HEAD or changed branch disposition, even when the other component still matches. | scripts/lib/worktree-identity.mjs |
| `REQ-safety-9e23688e` | Saving an insight must reject session IDs that fail the shared SID validator, non-integer or negative rounds, topics outside 1–200 characters, and insight text outside 1–2000 characters. | scripts/lib/brainstorm/insight-store.mjs |
| `REQ-safety-9e4616bc` | When same-file matching is required, unresolved or disjoint candidate and neighbour file sets prevent suppression. | scripts/lib/semantic-suppression.mjs |
| `REQ-safety-9e6d3c1c` | Accept-v1 markers suppress only orphan-introduced findings whose file or fallback section matches a marker glob. | scripts/lib/audit/findings-pipeline.mjs |
| `REQ-safety-9e84151c` | Full-DOM nodes are excluded from contracted-node visual detectors and inferred clusters. | scripts/lib/visual/findings.mjs |
| `REQ-safety-9eb53ef5` | Shadow audit contexts must disable ledger, debt-ledger, cloud-recording, and bandit persistence while preserving the original run ID and isolating generatorOutcomes from the real audit context. | scripts/lib/audit/tiered-shadow-compare.mjs |
| `REQ-safety-9ec4c3bf` | The stage1 mechanical early filter drops nothing when changedFiles is not an array. | scripts/lib/audit/findings-pipeline.mjs |
| `REQ-safety-9edd94a6` | Schema preflight reports cloud disabled and not ready when the cloud store is off. | scripts/lib/store/model-ab.mjs |
| `REQ-safety-9ee65306` | Fresh importer analysis returns null for a dirty working tree or an invalid traversal depth. | scripts/lib/store/arch/imports.mjs |
| `REQ-safety-9fa2bda7` | Confirmed and unverifiable existence claims retain the finding's original severity. | scripts/lib/audit/finding-verification.mjs |
| `REQ-safety-9ffbbb0c` | Both --dry-run and --check avoid creating, modifying, or deleting filesystem entries. | scripts/regenerate-skill-copies.mjs |
| `REQ-safety-a08b3586` | Review only reports convergence when both global-context parent and variant arms exist and the variant has at least 10 pulls. | scripts/evolve-prompts.mjs |
| `REQ-safety-a09664c8` | A sanitizer call must span its entire expression or fallback branch to pass the sanitizer check. | scripts/lib/security/predicates.mjs |
| `REQ-safety-a0a15e3f` | The stale-surface check uses source bundle skill names as ownership when that directory is readable. | scripts/check-stale-skill-surface.mjs |
| `REQ-safety-a0b772e8` | Commit-time migration checks refuse a commit when the realization check reports the database is behind. | scripts/ship-commit.mjs |
| `REQ-safety-a0d588ce` | When multiple active plans remain ambiguous, plan selection does not choose solely by modification time. | scripts/lib/plan-status.mjs |
| `REQ-safety-a0fe9958` | Nonempty NUL-delimited diff and untracked streams without a final NUL are rejected as WORKING_TREE_UNREADABLE. | scripts/lib/vcs.mjs |
| `REQ-safety-a17f9832` | An entry-point directory traversal failure marks the resolved scope ANALYZED_PARTIAL. | scripts/lib/audit/diff-scope-resolver.mjs |
| `REQ-safety-a18ea294` | Mutating the compatibility retry set through native Set methods cannot change isRetryableVcsError results. | scripts/lib/vcs.mjs |
| `REQ-safety-a1e3d268` | A strict pragma sweep throws an error with code PRAGMA_SWEEP_FAILED for git failures other than a no-match result. | scripts/lib/duplicate-justification-pragma.mjs |
| `REQ-safety-a24655aa` | Arm attempt history reports database read failures with ok:false rather than as a successful empty history. | scripts/lib/store/model-eval.mjs |
| `REQ-safety-a26ebf76` | Regressed stage1-mechanical ledger entries are excluded from the early-filter lookup. | scripts/lib/audit/findings-pipeline.mjs |
| `REQ-safety-a2844386` | A ledger entry's fixed or verified remediation state alone does not permanently suppress a finding. | scripts/lib/audit/findings-pipeline.mjs |
| `REQ-safety-a2cb9973` | A failed human-disposition lookup returns an error and treats every requested finding as having a human disposition. | scripts/lib/store/campaign.mjs |
| `REQ-safety-a2ef9d17` | Semantic suppression does not dismiss findings unless --apply is supplied. | scripts/semantic-suppress.mjs |
| `REQ-safety-a2fb264a` | Bakeoff transport resolution rejects empty models and model families without a recognized route. | scripts/lib/bakeoff/arms.mjs |
| `REQ-safety-a34d58ab` | The visual audit rejects --full-dom without --verify with exit code 2. | scripts/visual-audit.mjs |
| `REQ-safety-a47f5720` | A surveyed sandbox with a live or uncheckable owner is retained regardless of age. | scripts/lib/prepush-sandbox-cleanup.mjs |
| `REQ-safety-a4c6810d` | Missing or unreadable manifest-listed Markdown files must be reported in failures and cause the enumerator CLI to exit with code 2. | scripts/lib/npm-script-enumerator.mjs |
| `REQ-safety-a5d1ab80` | A preauthorised commit cannot be combined with --no-tests. | scripts/ship-commit.mjs |
| `REQ-safety-a5ddf3cb` | An unusable explicit push range or unreadable trusted pushed commit must not silently fall back to working-tree plans. | scripts/check-plan-status.mjs |
| `REQ-safety-a6343176` | An adjudication attempt classified as a claim conflict is skipped without a provider call. | scripts/campaign.mjs |
| `REQ-safety-a6521f5d` | Outcome recording receives a predicate that prevents control markers from being accepted. | scripts/lib/finalize-outcomes.mjs |
| `REQ-safety-a684ac87` | A gate with an unavailable measurement fails rather than passing on missing data. | scripts/lib/arch-memory/calibrate.mjs |
| `REQ-safety-a6b99ba8` | Parsed duplication and adjacency bouncer decisions do not retain model-supplied finding flags. | scripts/lib/schemas.mjs |
| `REQ-safety-a74d1fbe` | JSON deployment-doctor mode neither prompts nor writes the env file, even when --fix is specified. | scripts/azure-doctor.mjs |
| `REQ-safety-a78c3838` | Record commits are refused when the record-commit authority check fails. | scripts/ship-commit.mjs |
| `REQ-safety-a7f27428` | getActiveSnapshot propagates query errors rather than reporting them as a missing snapshot. | scripts/lib/store/arch/snapshots.mjs |
| `REQ-safety-a81013d9` | Admission counts JSON artifacts and their bytes in the spill, lost and rejected directories. | scripts/lib/durable-write.mjs |
| `REQ-safety-a81da899` | A scheduled pass with no result is marked failed rather than succeeded. | scripts/lib/audit/finding-assembly.mjs |
| `REQ-safety-a8388518` | Conflict lint exits with code 3 when strict-failure diagnostics exist in strict mode and no findings gate. | scripts/on-conflict-lint.mjs |
| `REQ-safety-a849fe78` | An invalid nonblank scope returns ok false, preserves the raw invalid value and supplies full as the fallback scope. | scripts/lib/final-review/scope.mjs |
| `REQ-safety-a86452b0` | An explicit range base must resolve to HEAD itself or to an ancestor of the resolved HEAD. | scripts/lib/worktree-identity.mjs |
| `REQ-safety-a896e18e` | Adjacency evidence without a payload causes prompt formatting to fail rather than being silently omitted. | scripts/lib/audit/adjacency-report.mjs |
| `REQ-safety-a8a5859d` | Incident refresh does not sweep removed incidents when it is not on the default branch. | scripts/security-memory/refresh-incidents.mjs |
| `REQ-safety-a8aeae0d` | A ledger read retries if the legacy file changes during the read or an entry disappears during enumeration. | scripts/lib/debt-ledger.mjs |
| `REQ-safety-a9d194e8` | Baseline generation refuses to write an empty allowedDeps object. | scripts/arch-intent-bootstrap.mjs |
| `REQ-safety-aa114780` | Non-stage1 ledger entries suppress matching fingerprints only when their adjudication outcome is dismissed or severity_adjusted-to-zero. | scripts/lib/audit/findings-pipeline.mjs |
| `REQ-safety-aa14695f` | Adjudicator context preparation rejects invalid threshold configurations and configurations for another role. | scripts/lib/model-eval/executors.mjs |
| `REQ-safety-aa735861` | Cache creation, write and cleanup failures are reported without failing the audit through those operations. | scripts/lib/audit/pass-result-cache.mjs |
| `REQ-safety-aa861288` | An observed-dependency computation or write failure triggers stale-envelope cleanup without undoing an already written map. | scripts/symbol-index/render-mermaid.mjs |
| `REQ-safety-aa8bcb25` | Journal recovery uses the selected home root for both global journal discovery and entry validation. | scripts/install-skills.mjs |
| `REQ-safety-aab2de55` | A failed extraction batch does not discard items collected from successful batches in the same run. | scripts/lib/requirements/extract.mjs |
| `REQ-safety-aab72722` | Dependency comparison reports changed when either package.json is unreadable, invalid JSON, or has a non-object root. | scripts/lib/dependency-identity.mjs |
| `REQ-safety-ab0926c5` | A failed duplication detector produces a detector-failure finding and an errored wave. | scripts/lib/audit/duplication-pass.mjs |
| `REQ-safety-ab3b477d` | A target rejected by the base-lag gate must not proceed to consumer processing. | scripts/sync-to-repos.mjs |
| `REQ-safety-ac730b4c` | An unreadable .gitignore or malformed managed block aborts the target before payload writes. | scripts/sync-to-repos.mjs |
| `REQ-safety-ad4b912c` | Concurrent calls to finishAndExit do not initiate multiple exit sequences. | scripts/lib/cli-io.mjs |
| `REQ-safety-ad8e099e` | Mutation targets referencing missing source or test files are rejected before execution. | scripts/mutation-test.mjs |
| `REQ-safety-adee248d` | The CLI exits with code 2 and does not write the manifest when the build returns merge or schema errors. | scripts/build-surfaces-manifest.mjs |
| `REQ-safety-ae2dcd9a` | A nonempty active refresh pointer without a matching repository-owned run returns no snapshot and reports corruption to stderr. | scripts/lib/store/arch/snapshots.mjs |
| `REQ-safety-ae6d79e3` | The session judge wrapper reserves before calling the judge, disables retries, and reconciles on success or failure. | scripts/lib/arm-eval/run.mjs |
| `REQ-safety-ae9dc8f8` | If the pushed-commit snapshot cannot be created, the hook refuses the push rather than auditing the working tree. | scripts/install-prepush-hook.mjs |
| `REQ-safety-aeeb71da` | A non-exclusive atomic write refuses a destination symlink whose target does not exist. | scripts/lib/file-io.mjs |
| `REQ-safety-af09060c` | If stale observed dependencies cannot be deleted, cleanup attempts to overwrite them with an invalid envelope. | scripts/symbol-index/render-mermaid.mjs |
| `REQ-safety-af1af538` | A shadow observation insert failure returns an error result instead of propagating the insert error. | scripts/lib/store/tiered-shadow.mjs |
| `REQ-safety-af1db551` | Loading a target repo's environment uses readEnvLayers without applying the composed environment to process.env. | scripts/check-setup.mjs |
| `REQ-safety-af5d1299` | Each Gemini arm requires a successful spend reservation before its review call. | scripts/lib/audit-shadow.mjs |
| `REQ-safety-afe1a432` | Importing the sync module does not execute its main synchronization routine. | scripts/sync-to-repos.mjs |
| `REQ-safety-aff646f1` | Backfill staging initializes every staged record with approved set to false. | scripts/debt-backfill.mjs |
| `REQ-safety-afff0495` | When an executor is supplied, the realization assertion reads the migration ledger through it rather than acquiring another pool connection. | scripts/lib/db/schema-realization.mjs |
| `REQ-safety-b02037e9` | A list-shaped absence claim is refuted only when every extracted path is present. | scripts/lib/audit/finding-verification.mjs |
| `REQ-safety-b095243b` | An override-matched path is not rewritten solely to normalize line endings. | scripts/sync-to-repos.mjs |
| `REQ-safety-b13bfbc5` | The migrate flow skips the compat bootstrap when auth is owned by supabase_admin or supabase_auth_admin. | scripts/setup-postgres.mjs |
| `REQ-safety-b17c602c` | Required subjects not read in full prevent convergence after earlier gates pass. | scripts/lib/audit/convergence.mjs |
| `REQ-safety-b1902148` | Spend admission and reservation insertion are serialized across arms by a transaction-scoped global lock. | scripts/lib/store/model-ab.mjs |
| `REQ-safety-b1af2e44` | An explicit extract heap setting must be a whole number of megabytes of at least 512. | scripts/symbol-index/refresh-subprocess.mjs |
| `REQ-safety-b1f3df2d` | The audit loop refuses to start when the plan file does not exist. | scripts/audit-loop.mjs |
| `REQ-safety-b2075344` | An incomplete global cloud scope is dropped while a complete repo scope remains eligible for policy construction. | scripts/lib/suppression-policy.mjs |
| `REQ-safety-b2465fbb` | A code audit child exiting with the capped status stops the loop without retrying and propagates that status. | scripts/audit-loop.mjs |
| `REQ-safety-b2c0f24c` | Capture integrity is degraded when at least one surface is declared and none of the declared surfaces is verifiable. | scripts/lib/visual/drift.mjs |
| `REQ-safety-b2eb4867` | An empty reference scan set fails rather than reporting a clean scan. | scripts/check-docs-refs.mjs |
| `REQ-safety-b38f8ee3` | The validated Stage 1 triager throws, preserving the failure category, when the OSS call returns no result. | scripts/lib/audit/tiered-provider-calls.mjs |
| `REQ-safety-b3c5f8cf` | assertKnownFlags rejects unknown double-dash flag names before the POSIX terminator, including inline-value forms. | scripts/lib/cli-io.mjs |
| `REQ-safety-b430e403` | After a render-window failure, a failed observed-dependency cleanup prevents the failure stub from being written. | scripts/symbol-index/render-mermaid.mjs |
| `REQ-safety-b49c0346` | The renderer rechecks the default map's Git tracking state immediately before each map or stub write. | scripts/symbol-index/render-mermaid.mjs |
| `REQ-safety-b4e1fc40` | An assessed sensitivity check blocks decision eligibility when matcher variants change the decision. | scripts/lib/campaign/verdict.mjs |
| `REQ-safety-b53fe3de` | Source skill validation errors cause exit code 2 before deprecated skill removal or destination copying. | scripts/regenerate-skill-copies.mjs |
| `REQ-safety-b5922664` | If linked node_modules has fewer top-level entries after checks, the sandbox run fails even if the checks passed. | scripts/prepush-check.mjs |
| `REQ-safety-b5b2d061` | A non-ENOENT error inspecting .github/skills causes exit code 1 before destination copying. | scripts/regenerate-skill-copies.mjs |
| `REQ-safety-b5bcc490` | An installer must not overwrite an existing unmanaged file or a receipt-managed file whose content hash has drifted unless force is explicitly enabled. | scripts/lib/install/conflict-detector.mjs |
| `REQ-safety-b5e96252` | Plan extraction excludes regex-captured paths containing a node_modules directory component. | scripts/lib/plan-paths.mjs |
| `REQ-safety-b5edad8e` | A verified verdict missing path, SHA, line range or quoted span is downgraded to unverifiable and needs_triage. | scripts/lib/campaign/adjudicate.mjs |
| `REQ-safety-b5fb2ec3` | An unreadable, empty or malformed explicitly supplied CLI-flag baseline causes an error without falling back to the upstream baseline. | scripts/check-cli-flags.mjs |
| `REQ-safety-b67528f8` | Sentinel drift detection clears the resolver catalog cache after each sentinel, including on exceptions. | scripts/check-model-freshness.mjs |
| `REQ-safety-b781d867` | Stage 0 candidates restored after debt-routing failure are included in the Stage 1 input. | scripts/lib/audit/tiered-pipeline.mjs |
| `REQ-safety-b78f7d85` | Explicit spec paths are selector-policy scanned before Playwright runs in both spec and verify modes. | scripts/ux-lock-run.mjs |
| `REQ-safety-b792c1be` | A pinned model has known lineage only when its exact ID appears in its provider's live catalog. | scripts/lib/model-eval/route-catalog.mjs |
| `REQ-safety-b7cd50c5` | Three consecutive heartbeat failures abort the refresh cancellation signal. | scripts/symbol-index/refresh.mjs |
| `REQ-safety-b8125070` | Promotion checks quarantine admission separately for each attempt using that attempt's plan hash. | scripts/lib/campaign/promote.mjs |
| `REQ-safety-b833592a` | When a blank higher-precedence DSN suppresses an available shared DSN, the loader emits a deduplicated warning. | scripts/lib/load-shared-env.mjs |
| `REQ-safety-b8d53d12` | Pseudo-state capture is limited per surface by interactiveBudget, defaulting to 120 when the configured value is falsy. | scripts/lib/visual/extract.mjs |
| `REQ-safety-b8d6bf9c` | Reconcile and gap reassessment fail if a present overrides file is invalid instead of silently discarding operator decisions. | scripts/requirements.mjs |
| `REQ-safety-b90795b7` | Legacy-removal dry runs must not remove files from the Git index or unlink files from disk. | scripts/lib/remove-legacy-synced.mjs |
| `REQ-safety-b9d4b313` | Adjacency fallback creates a MEDIUM finding for each safe candidate whose ID is included. | scripts/lib/audit/adjacency-report.mjs |
| `REQ-safety-ba4ac823` | A dependency-install dry run does not execute a package-manager install. | scripts/lib/install/deps.mjs |
| `REQ-safety-ba799176` | The meta-assessment store window is constrained to 1 through 365 days and defaults to 30 days. | scripts/lib/config.mjs |
| `REQ-safety-ba7c6740` | Failure to launch the browser does not crash the dashboard server. | scripts/lib/dashboard/serve.mjs |
| `REQ-safety-bab00e5c` | A wave's non-completed execution outcome takes precedence over ineligible or partial eligibility in its coverage record. | scripts/lib/audit/wave-eligibility.mjs |
| `REQ-safety-bb1da68b` | A directory flag without a value, or followed by another flag, causes an error rather than using an ambient path. | scripts/install-skills.mjs |
| `REQ-safety-bb43a78a` | Auditor promotion rejects indistinct candidate and baseline routes before creating a run or calling an evaluation model. | scripts/model-eval-auditor.mjs |
| `REQ-safety-bb82fe66` | Importing the audit cleanup module does not run a sweep. | scripts/audit-clean.mjs |
| `REQ-safety-bb8af530` | Evaluation returns exit code 0 only when every provided generator group is accepted. | scripts/verify-anchor-contract.mjs |
| `REQ-safety-bbc32995` | Audit-plan selection warns about candidates with invalid status declarations even when another plan is selected. | scripts/lib/plan-status.mjs |
| `REQ-safety-bc804dcd` | Disabled or read-only debt routing makes every candidate Stage-1-eligible and records an incomplete-routing reason without writing. | scripts/lib/audit/stage0-debt-routing.mjs |
| `REQ-safety-bd6297c4` | Importing the setup module does not run its CLI main function or terminate the importing process. | scripts/check-setup.mjs |
| `REQ-safety-bda23708` | An arm with unknown conformance or undefined precision cannot pass the decision gate. | scripts/lib/model-ab-decision.mjs |
| `REQ-safety-bdafb4ec` | Cloud-enabled spend reservations reject negative or NaN reservation amounts. | scripts/lib/store/model-ab.mjs |
| `REQ-safety-bf19e171` | Unreadable Playwright version evidence causes alignment to hold rather than treating the version as unconstrained. | scripts/lib/install/deps.mjs |
| `REQ-safety-bf46b89c` | The plans-index CLI rejects unknown flags before generating or checking the index. | scripts/generate-plans-index.mjs |
| `REQ-safety-bf642337` | Drift checking does not create or modify database objects or ledger rows. | scripts/setup-postgres.mjs |
| `REQ-safety-bff1b493` | A missing evidence file is classified as absent; other evidence read failures are classified as unreadable. | scripts/lib/commit-trailers.mjs |
| `REQ-safety-c03a02a4` | Permanent debt acceptance requires a nonblank approver of at most 120 characters and a rationale of at most 4000 characters. | scripts/debt-resolve.mjs |
| `REQ-safety-c15445c5` | A failed or unreadable garbage-collection probe skips all garbage-collection deletions for the target. | scripts/sync-to-repos.mjs |
| `REQ-safety-c16fe07e` | A local entry that repoints a base consumer inherits its merge policy unless the local entry explicitly specifies one. | scripts/lib/consumer-repos.mjs |
| `REQ-safety-c1bd81a8` | When an explicit base is required but absent, push-range resolution must fail instead of inferring a range. | scripts/lib/push-range.mjs |
| `REQ-safety-c2a63867` | Architecture-intent configuration loading must fail with `ArchIntentConfigError` when the domain-map file is missing, unreadable as JSON, schema-invalid, or semantically invalid. | scripts/lib/arch-intent/load-config.mjs |
| `REQ-safety-c2ee4c24` | The gate-evidence writer rejects markers whose run ID, audited tree or timestamp fails the reader-compatible validation. | scripts/lib/audit/gate-evidence.mjs |
| `REQ-safety-c33a1c3b` | Decision admission rejects choice and non-null outcome values that cause JSON serialization to throw. | scripts/lib/learning/decision-logger.mjs |
| `REQ-safety-c3abd8d2` | check-deps does not invoke an installer unless --fix is active and at least one selected package is missing. | scripts/check-deps.mjs |
| `REQ-safety-c3d7db61` | Finite numeric configuration values outside their specified range are clamped to the nearest bound and emit a warning. | scripts/lib/config.mjs |
| `REQ-safety-c440fe76` | The adjacency bouncer returns a failure when its transport is missing, throws, or returns no decisions array. | scripts/lib/audit/adjacency-report.mjs |
| `REQ-safety-c4c7a86c` | Arm-eval sessions refuse a missing, nonfinite or nonpositive budget cap before production. | scripts/lib/arm-eval/run.mjs |
| `REQ-safety-c596f182` | When baseline recall is zero, the comparative recall ratio floor passes only if candidate recall is positive. | scripts/lib/model-eval/verdict.mjs |
| `REQ-safety-c5e73491` | Witness capture sets partialCapture when the network ground-truth store is full. | scripts/lib/ux-lock/capture.mjs |
| `REQ-safety-c609fc17` | A supplied Tier-C output token limit must be a positive integer no greater than TIER_C_MAX_OUTPUT_TOKENS. | scripts/model-eval-auditor.mjs |
| `REQ-safety-c60e5326` | The deterministic architecture fallback emits a LOW finding for each dead domain and a MEDIUM finding for each stack analyzer error. | scripts/lib/audit/architecture-pass.mjs |
| `REQ-safety-c614ed05` | A nonempty guard-report failures array makes the run fail even when the test child exits zero. | scripts/run-tests.mjs |
| `REQ-safety-c6f5eef1` | Importing the discovery evaluation module does not start a paid evaluation run. | scripts/model-eval-discovery.mjs |
| `REQ-safety-c79a27f1` | Sandbox checks require the architecture coverage envelope. | scripts/prepush-check.mjs |
| `REQ-safety-c7b63815` | Cache inertness findings are unable-to-prove when the model minimum or cached block text cannot be determined. | scripts/lib/efficacy-lints.mjs |
| `REQ-safety-c7bc8cf5` | For an active Azure profile, an invalid target returns exit code 2 without running deployment selection or writing the env file. | scripts/azure-doctor.mjs |
| `REQ-safety-c7d81670` | The manifest driver consults the attempt decision before executing each scored arm. | scripts/lib/model-eval/manifest-driver.mjs |
| `REQ-safety-c7f65b7d` | Worksheet lookup refuses an existing cohort worksheet when its key reference differs from the supplied reference. | scripts/lib/store/campaign.mjs |
| `REQ-safety-c80a4928` | PEM private-key matching limits the body to permitted characters and at most 20000 characters. | scripts/lib/secret-patterns.mjs |
| `REQ-safety-c897bf4f` | An architecture map with unindexed stack kinds warns that its coverage is partial and lists those kinds. | scripts/lib/arch-render.mjs |
| `REQ-safety-c8aef6e4` | A plan-hash mismatch makes an entry ineligible unless mismatch confirmation is supplied. | scripts/lib/campaign/promote.mjs |
| `REQ-safety-c8d2a78a` | Generated override commands use CHOOSE_ONE rather than selecting a verdict for the reviewer. | scripts/lib/dashboard/collect-campaigns.mjs |
| `REQ-safety-c9196c13` | Unsupported comparison roles are rejected rather than receiving a default controls schema. | scripts/lib/comparison/controls.mjs |
| `REQ-safety-c93a5df3` | An invalid nonempty PREVIEW_GATE_MODE emits a warning and resolves to not_applicable. | scripts/lib/config.mjs |
| `REQ-safety-c9b27432` | An invalid architecture configuration produces a HIGH finding and an ERROR_INVALID_CONFIG state. | scripts/lib/audit/architecture-pass.mjs |
| `REQ-safety-c9f4c22f` | Changed-chunk selection returns all chunks when hunk evidence is unavailable, empty, or throws. | scripts/lib/code-analysis.mjs |
| `REQ-safety-ca17791a` | Quickfix minimum-hit values must accept only finite positive integers and otherwise fall back to the supplied default. | scripts/lib/quickfix-policy.mjs |
| `REQ-safety-ca6c2bf3` | Manual and opportunistic maintenance checks acquire the same non-waiting lock before executing checks. | scripts/maintenance-checks.mjs |
| `REQ-safety-ca82cc26` | A final-review shadow campaign with one xAI model requires a preflight attestation for that exact model with disposition 'pass'. | scripts/lib/comparison/controls.mjs |
| `REQ-safety-cabd03ce` | A valid Retry-After delay takes precedence over calculated backoff but is capped by the category ceiling. | scripts/lib/robustness.mjs |
| `REQ-safety-caed7133` | Merged dependencies ignore non-array lists and target values that are not nonempty strings. | scripts/lib/observed-deps.mjs |
| `REQ-safety-cb156ca7` | Admission refuses a new envelope when the existing artifact count or byte total reaches its configured limit. | scripts/lib/durable-write.mjs |
| `REQ-safety-cb70de76` | Normalization sends at most 2000 characters of the supplied intent to the provider. | scripts/lib/arch-memory/normalize-intent.mjs |
| `REQ-safety-cb867177` | Importing the spike module does not start its CLI measurements or invoke process.exit. | scripts/spikes/observed-graph-discovery-spike.mjs |
| `REQ-safety-ccc69841` | Claiming a campaign receipt must exclusively create an intent receipt and must report an existing receipt as already claimed rather than overwrite it. | scripts/lib/campaign/lock.mjs |
| `REQ-safety-ccd30ad2` | The legacy-removal CLI must reject a missing, unreadable, malformed, or schema-invalid manifest before processing entries. | scripts/lib/remove-legacy-synced.mjs |
| `REQ-safety-ccdff06d` | Availability checks, client construction, and provider calls each have a 10-second deadline. | scripts/lib/arch-memory/normalize-intent.mjs |
| `REQ-safety-cd571bd5` | The final-review hard deadline is at least twice the configured review timeout plus 60000 milliseconds. | scripts/lib/config.mjs |
| `REQ-safety-cd5aa9fb` | withCwd restores the original working directory after the callback settles, including when it rejects. | tests/helpers/fixtures.mjs |
| `REQ-safety-cd8b5ec8` | Review rounds above two are refused before a provider client is built. | scripts/gemini-review.mjs |
| `REQ-safety-cd92ccac` | Duplication analysis applies no repository skip rules when the loaded skip configuration reports problems. | scripts/lib/audit/duplication-detector.mjs |
| `REQ-safety-cdbde7f5` | The npm script enumerator CLI must exit with code 2 if the sync manifest is missing, invalid or has no file entries. | scripts/lib/npm-script-enumerator.mjs |
| `REQ-safety-ce188628` | Discovery evaluation refuses to build a payload when the eligible diff-path map is not ready or has no entries. | scripts/model-eval-discovery.mjs |
| `REQ-safety-ceba2d8b` | Findings present by object identity in the exempt set remain unsuppressed in both local and cloud passes. | scripts/lib/suppression-policy.mjs |
| `REQ-safety-cf866cfe` | Adjudicator screening returns manual_review_required and reject if candidate F1 fails the required margin over the best degenerate baseline. | scripts/model-eval-adjudicator.mjs |
| `REQ-safety-d018423d` | Scope merging excludes audit infrastructure files unless allowInfraFiles is enabled. | scripts/lib/plan-paths.mjs |
| `REQ-safety-d0520049` | An omitted or truncated summary that still fails at batch size one remains null with a failure reason. | scripts/symbol-index/summarise.mjs |
| `REQ-safety-d06f0ab9` | Git repository-local environment variables must be cleared before sync runs repository-specific Git operations. | scripts/sync-to-repos.mjs |
| `REQ-safety-d088a7cb` | Database environment injection includes both AUDIT_DB_URL and AUDIT_DB_SSL_MODE when resolved and absent from process.env. | scripts/check-setup.mjs |
| `REQ-safety-d0cba98d` | Closing the child or receiving a child process error disposes all timeout timers. | scripts/lib/subprocess.mjs |
| `REQ-safety-d10b2bbc` | Batch writes do not prune unrecognised resident entries when writing their quarantine sidecar fails. | scripts/lib/ledger.mjs |
| `REQ-safety-d1126f23` | Rollback mutations are not attempted unless a rollback-failed journal marker was successfully written. | scripts/lib/install/transaction.mjs |
| `REQ-safety-d19a71af` | Static visual audit mode rejects --gate and --update-baseline with exit code 2. | scripts/visual-audit.mjs |
| `REQ-safety-d1d19561` | A protected friction cluster hard-fails memory-health only when its recurrence and age both meet the alarm conditions. | scripts/memory-health.mjs |
| `REQ-safety-d23885f0` | An explicitly specified poison-pill timeout must be an integer from 1 through 600000 milliseconds. | scripts/lib/gate-honesty/schema.mjs |
| `REQ-safety-d26d5e71` | A failed persona correlation query reports unexpected-error while retaining the fetched session trend. | scripts/lib/dashboard/collect-telemetry.mjs |
| `REQ-safety-d2d00221` | The visual-gate oracle checks explicit unverified reasons for no surfaces, degraded integrity, and an unresolved merge-base in a partial run. | scripts/lib/gate-honesty/oracles.mjs |
| `REQ-safety-d302b910` | Each xAI trial has a timeout covering both the HTTP request and response body read. | scripts/grok-effort-preflight.mjs |
| `REQ-safety-d3056f96` | Source-reading predicates return no match when masking the prefix through the sink window reports an unterminated construct. | scripts/lib/security/predicates.mjs |
| `REQ-safety-d34de506` | Existing directories and deleted HEAD directories are rejected as scoped commit paths. | scripts/ship-commit.mjs |
| `REQ-safety-d35e6646` | Audit cleanup uses a worktree-aware sweep for stale orphan preimages and applies a separate one-hour age threshold. | scripts/audit-clean.mjs |
| `REQ-safety-d35f14e6` | Verification discards activation-state evidence when the activation changes the page URL. | scripts/lib/nav/verify.mjs |
| `REQ-safety-d3d4ed5c` | A cloud-disabled, unregistered-repository, or no-active-snapshot exit clears or invalidates stale observed dependencies before writing a stub. | scripts/symbol-index/render-mermaid.mjs |
| `REQ-safety-d430884d` | Importing the container module does not start Docker or run container preflight. | scripts/db-test-container.mjs |
| `REQ-safety-d4c4ae42` | Generation-shadow and arm-evaluation budgets default to 300 euros when their parsed values are non-finite or non-positive. | scripts/lib/config.mjs |
| `REQ-safety-d4e4cd2c` | A sink whose artifact URI cannot be resolved is recorded as unresolved with a null sink location. | scripts/lib/security/sarif.mjs |
| `REQ-safety-d52e6d6c` | If on-conflict drift computation fails, lint gates all findings and reports the fallback. | scripts/on-conflict-lint.mjs |
| `REQ-safety-d59d00b4` | Refresh lock acquisition retries opening at most once after an in-flight conflict. | scripts/symbol-index/refresh-lock.mjs |
| `REQ-safety-d5c25b29` | A ledger read snapshots legacy bytes before enumerating per-entry storage to avoid losing entries during migration. | scripts/lib/debt-ledger.mjs |
| `REQ-safety-d5df4846` | A watchdog firing, detected stall, relevant progress gap, or hang-guard error prevents a passing verdict. | scripts/run-tests.mjs |
| `REQ-safety-d63f18cf` | A solo budget stop records the commit as budget-exceeded, checkpoints the arm and exits with status 3. | scripts/solo-control-audit.mjs |
| `REQ-safety-d655c527` | The tiered code-audit pipeline runs as the primary pipeline only when it is enabled and the run context allows tiered execution. | scripts/openai-audit.mjs |
| `REQ-safety-d6685154` | An arm-evaluation arm containing any model that resolves to or is identified as an Anthropic or Claude-family model must be rejected before evaluation. | scripts/lib/arm-eval/experiments.mjs |
| `REQ-safety-d679eb87` | Auditor output requires a nonblank file of at most 500 characters and a nonblank description of at most 2000 characters. | scripts/lib/model-eval/structured-extractor.mjs |
| `REQ-safety-d683a3fb` | The drift CLI exits 2 if the repository or its active snapshot cannot be found in the store. | scripts/symbol-index/drift.mjs |
| `REQ-safety-d6e21d52` | An exhausted adjudicator call is recorded as unverifiable and needs_triage when the verdict write succeeds. | scripts/campaign.mjs |
| `REQ-safety-d7f5176d` | Coverage and required-subject gates are applied to the reviewer result before it is returned. | scripts/gemini-review.mjs |
| `REQ-safety-d80447a5` | An unrecognized path outside a hook directory classifies as uncovered rather than non-code. | scripts/lib/file-taxonomy.mjs |
| `REQ-safety-d816e18d` | LLM wrapper calls propagate budget-stop errors instead of converting them to provider failures. | scripts/lib/llm-wrappers.mjs |
| `REQ-safety-d894acb1` | Producers and judge calls in one arm-eval session share the same budget guard. | scripts/lib/arm-eval/run.mjs |
| `REQ-safety-d8b763b1` | Map-reduce concurrency is constrained to 1 through 20 and defaults to 5. | scripts/lib/config.mjs |
| `REQ-safety-d8bb4271` | Sanitizer-wrapped returns no match for a candidate with no interpolations or unsupported nested interpolations. | scripts/lib/security/predicates.mjs |
| `REQ-safety-d973a6e2` | Visual verification warns when ambiguous node keys are dropped from theme-parity comparisons. | scripts/visual-audit.mjs |
| `REQ-safety-d9b7a700` | Each maintenance step has a timeout, defaulting to five minutes unless the step specifies another budget. | scripts/maintenance-checks.mjs |
| `REQ-safety-d9e7f798` | Missing required packages after an install attempt stop the dependency installation before optional packages are attempted. | scripts/lib/install/deps.mjs |
| `REQ-safety-da2d5e8a` | Without force, refresh lock acquisition rejects a live holder rather than aborting it. | scripts/symbol-index/refresh-lock.mjs |
| `REQ-safety-daa9a9e8` | Similarity lookup and record-time partitioning reject embedding spaces without a nonempty model provenance ID and a positive integer dimension. | scripts/lib/semantic-suppression.mjs |
| `REQ-safety-dac6c511` | Usage is unmeterable when absent, explicitly marked usageMissing, or missing a valid input or output count. | scripts/lib/model-pricing.mjs |
| `REQ-safety-db4982bb` | hasFlag rejects every pre-terminator inline boolean value outside its case-insensitive truthy and falsy sets. | scripts/lib/cli-io.mjs |
| `REQ-safety-db72290f` | The fixture provider is rejected unless NODE_ENV is test. | scripts/gemini-review.mjs |
| `REQ-safety-db7914f8` | An unreadable or malformed finalized-key marker prevents keyed local outcome appends. | scripts/lib/outcome-sync.mjs |
| `REQ-safety-db93687e` | GitHub write permissions are documented rather than tested through mutating API requests. | scripts/check-setup.mjs |
| `REQ-safety-dbac31b7` | Reviewer calls are attempted at most twice per runReviewWithRetry invocation. | scripts/gemini-review.mjs |
| `REQ-safety-dbb0a5a6` | Global transactions acquire the journal lock before the shared global-surface lock. | scripts/lib/install/transaction.mjs |
| `REQ-safety-dbbf272c` | Verdict route evidence rejects non-C judge tiers when independenceEligible is false. | scripts/lib/model-eval/verdict.mjs |
| `REQ-safety-dbc38d7c` | GPT and Claude wrapper calls disable SDK retries while a budget is active. | scripts/lib/llm-wrappers.mjs |
| `REQ-safety-dcca3928` | The setup-cloud CLI exits with code 2 when stdin is not a TTY and neither --yes nor -y is present. | scripts/setup-cloud.mjs |
| `REQ-safety-dceb8db5` | Only probe errors with status 400 or 404 and a recognized not-found or unsupported-contract signal are classified as unsupported. | scripts/lib/azure/embed-discovery.mjs |
| `REQ-safety-dd55b943` | Reachability evidence returns an empty personas array when cloud mode is off or its database query fails. | scripts/lib/store/persona.mjs |
| `REQ-safety-de2e96b5` | With a budget guard, a Gemini initial brainstorm leg is rejected before either initial model call. | scripts/lib/arm-eval/producers/brainstorm.mjs |
| `REQ-safety-de60110c` | Preflight, tier, and shard runs fail when their executed file selection is wrong or cannot be verified. | scripts/run-tests.mjs |
| `REQ-safety-df587aef` | Fresh domain summary generation uses a positive bounded concurrency limit. | scripts/symbol-index/summarise-domains.mjs |
| `REQ-safety-df68ecae` | If an unsupported duplicate floor is explicitly requested, the drift and duplicates CLIs exit 2 rather than silently ignoring it. | scripts/symbol-index/drift.mjs, scripts/symbol-index/duplicates.mjs |
| `REQ-safety-df7d8adf` | A campaign is decision-eligible only when its state is DECISION_READY and every eligibility gate passes. | scripts/lib/campaign/verdict.mjs |
| `REQ-safety-df8d3486` | Playwright setup identifies its package-manager choice as guessed when the declaration is invalid or lockfiles are ambiguous. | scripts/lib/fit-check/rules.mjs |
| `REQ-safety-dfba76cb` | Malformed JSONL lines are reported to stderr and skipped without discarding other records. | scripts/lib/audit/tiered-shadow-summary.mjs |
| `REQ-safety-e01ba4e6` | Apply rejects proposals without string legacyId and canonicalId or with identical source and target IDs. | scripts/reconcile-repo-identity.mjs |
| `REQ-safety-e157d12b` | All retained embedding vectors are validated before any batch embedding statement is issued. | scripts/lib/store/arch/symbols.mjs |
| `REQ-safety-e15c0515` | Conflicting decisions or differing assertion edits on overrides resolving to the same frozen ID make reconciliation throw. | scripts/lib/requirements/ledger.mjs |
| `REQ-safety-e172c9e0` | The requirements CLI rejects unknown flag names before dispatching a command. | scripts/requirements.mjs |
| `REQ-safety-e1bcf620` | The candidate triage prompt instructs the model to prefer valid when genuinely uncertain. | scripts/cheap-triager-validate.mjs |
| `REQ-safety-e1c834d5` | The requirements refresh check is source-repo-only, requires OPENAI_API_KEY, and passes a $5 limit to the refresh script. | scripts/maintenance-checks.mjs |
| `REQ-safety-e21012b9` | Per-entry writes reject updates to a topic with an unresolved legacy-versus-directory conflict. | scripts/lib/debt-ledger.mjs |
| `REQ-safety-e297895e` | Pricing initialization rejects listed input or output rates that are negative or non-finite. | scripts/lib/model-pricing.mjs |
| `REQ-safety-e2f89147` | Source-repo assessment reports misconfigured if the source root .env is missing or its AUDIT_DB_URL is empty or absent. | scripts/lib/shared-cloud-config.mjs |
| `REQ-safety-e339b0cc` | Findings classified as pre-existing are excluded from REDUCE and retained in the returned findings. | scripts/lib/audit/map-reduce-scheduler.mjs |
| `REQ-safety-e34a0eed` | Before confirming an embedding replacement, the doctor warns that an existing architectural-memory index may need a full rebuild. | scripts/azure-doctor.mjs |
| `REQ-safety-e3565365` | When coverage data is present, only a verified verdict renders the green coverage-verified banner. | scripts/lib/dashboard/sections/architecture.mjs |
| `REQ-safety-e495340a` | Legacy rows with zero or multiple canonical basename matches are quarantined instead of automatically proposed. | scripts/reconcile-repo-identity.mjs |
| `REQ-safety-e4fc3450` | When multiple pragma entries resolve to one definition ID, all are reported as ambiguous and none is resolved. | scripts/lib/duplicate-justification-pragma.mjs |
| `REQ-safety-e508ce09` | A failure to set core.hooksPath produces a warning rather than failing the hook installer. | scripts/install-git-hooks.mjs |
| `REQ-safety-e51036f9` | Generation rejects transports other than openai-compatible before constructing a model client. | scripts/lib/model-eval/arm-generation.mjs |
| `REQ-safety-e51380c9` | A selected extend threshold has precision at least 0.75 and at most one hard-negative false positive. | scripts/lib/arch-memory/calibrate.mjs |
| `REQ-safety-e53745d1` | The incomplete flag changes a PASS verdict to INCOMPLETE but does not override an issues verdict. | scripts/lib/audit/findings-pipeline.mjs |
| `REQ-safety-e54779e2` | scoreDefectLocalization must reject unsupported match modes and, in fuzzy mode, reject a missing, non-finite, or out-of-range similarity threshold. | scripts/lib/model-eval/deterministic-scorer.mjs |
| `REQ-safety-e561596f` | When evidence is supplied but is not content-verifiable, trailer input validation permits only the not-run gate. | scripts/lib/commit-trailers.mjs |
| `REQ-safety-e575130d` | The verdict calculation receives incomplete=true when Stage 2 has unresolved items, clean-region failures, or a failing coverage gate. | scripts/lib/audit/tiered-pipeline.mjs |
| `REQ-safety-e58d052f` | A list claim with mixed path statuses or any unknown path requires verification. | scripts/lib/audit/finding-verification.mjs |
| `REQ-safety-e5ac0632` | A discovery evaluation dry run makes no structured model calls. | scripts/model-eval-discovery.mjs |
| `REQ-safety-e5c32fe8` | Destination content with neither a valid banner nor an identical nonempty source is not classified as provably owned. | scripts/lib/sync-ownership.mjs |
| `REQ-safety-e60fd369` | assertNoOperandsAfterTerminator rejects any tokens following the POSIX terminator. | scripts/lib/cli-io.mjs |
| `REQ-safety-e6c621d3` | An OSS role with no resolved model fails route preflight. | scripts/lib/model-eval/route-catalog.mjs |
| `REQ-safety-e75c9590` | A missing, unreadable, or malformed experiment toggle is read as disabled. | scripts/lib/arm-eval/toggle.mjs |
| `REQ-safety-e8456167` | A partially completed map-reduce pass with no surviving findings is marked failed. | scripts/lib/audit/finding-assembly.mjs |
| `REQ-safety-e85b69c7` | Check-chain extraction must reject shell operators other than the supported && separator. | scripts/check-gate-poison-pills.mjs |
| `REQ-safety-e8b37559` | A detector check blocks when its scope matches no files or its scope census cannot be verified. | scripts/lib/audit/detector.mjs |
| `REQ-safety-e96a1dd5` | Automatic equivalence links require both fingerprints to occur in exactly one repository, and that repository must be the same for both. | scripts/lib/store/model-ab.mjs |
| `REQ-safety-e9aa01a5` | Budget-guarded free-text calls disable transport retries and reconcile their reservation after success or failure. | scripts/lib/arm-eval/producers/model-call.mjs |
| `REQ-safety-e9e25f0d` | The final_review_shadow registry entry has no manifest arm executor. | scripts/lib/model-eval/executors.mjs |
| `REQ-safety-ea0683bb` | Pill execution must fail if tracked files cannot be enumerated or the dependency link cannot be resolved. | scripts/check-gate-poison-pills.mjs |
| `REQ-safety-ea11267e` | Weekly review dry runs do not post or update GitHub issues. | scripts/learning/weekly-review.mjs |
| `REQ-safety-ea4fa5bb` | Reference scan stat, canonicalization and read failures make the scan unsuccessful. | scripts/check-docs-refs.mjs |
| `REQ-safety-ea541ac4` | Reduced envelope truncation removes transcript rounds oldest first and never removes the last round. | scripts/lib/final-review/envelope.mjs |
| `REQ-safety-ea84c11d` | Campaign config parsing rejects unknown fields in the campaign, decision, adjudicator, calibration, and decision-rule objects. | scripts/lib/campaign/config.mjs |
| `REQ-safety-ea895d45` | The human-readable triage report identifies unavailable scan provenance as an unchecked source-coherence condition. | scripts/security-triage.mjs |
| `REQ-safety-eac4c967` | The PID probe classifies ESRCH as dead, EPERM as alive, and other signal errors as unknown. | scripts/lib/prepush-sandbox-cleanup.mjs |
| `REQ-safety-eb077c00` | Autofix processes only findings marked fixable with rule ID stale/file-ref. | scripts/lib/claudemd/autofix.mjs |
| `REQ-safety-eb1dc3fe` | Parallel pill execution reports worker spawn errors and workers exiting without a result as problems. | scripts/check-gate-poison-pills.mjs |
| `REQ-safety-eb31eb37` | When pushed plans are unavailable, automatic selection selects nothing and drift lint exits nonzero. | scripts/check-plan-status.mjs |
| `REQ-safety-eb9a1e05` | An allowlist emptied by exclusions remains an empty allowlist rather than triggering diff recomputation. | scripts/lib/audit-scope.mjs |
| `REQ-safety-ec30951b` | Malformed or invalid Azure route configuration raises a route-resolution error. | scripts/lib/model-eval/route-catalog.mjs |
| `REQ-safety-ec535ce3` | Sync refresh dry-run skips canonical pull and passes --dry-run to the sync subprocess. | scripts/sync-refresh.mjs |
| `REQ-safety-ec926da2` | Extract strictly loads the ledger before starting extraction, gap classification, or prior pairing. | scripts/requirements.mjs |
| `REQ-safety-eca2c75f` | A single oversized line cannot make a cited-source excerpt exceed its character budget. | scripts/lib/campaign/cited-source.mjs |
| `REQ-safety-ecc5b548` | Replay scores a reward function exception or non-finite return as zero. | scripts/lib/learning/replay.mjs |
| `REQ-safety-ece7ab7d` | Transition, annotation, and history operations reject issue ID prefixes that match multiple issues. | scripts/lib/store/upstream-issues.mjs |
| `REQ-safety-ed481e0d` | Untracking selects candidates from tracked paths that match at least one supplied pattern. | scripts/lib/sync-untrack.mjs |
| `REQ-safety-ed648322` | If changed files cannot be determined, drift lint gates on no status findings and reports that the drift base is unknown. | scripts/check-plan-status.mjs |
| `REQ-safety-edc43664` | Dependency comparison reports changed when a dependency-relevant field has an unsupported shape. | scripts/lib/dependency-identity.mjs |
| `REQ-safety-eddc29c3` | The persona outcome backfill refuses to run unless the active finding hash version is 2. | scripts/lib/store/persona-outcomes-hash-backfill.mjs |
| `REQ-safety-edde3f69` | Structured calls fall back from Responses to chat completions only when the Responses route is classified as unsupported. | scripts/lib/audit/llm-helpers.mjs |
| `REQ-safety-ee15ecf0` | Gate 2B fails when the consumer overrides file is unusable. | scripts/lib/sync-isolation-verify.mjs |
| `REQ-safety-ee3b4659` | The branch protection command never creates a ruleset when no branch rulesets exist. | scripts/ensure-branch-protection.mjs |
| `REQ-safety-ef2b117e` | A bounded source stream reads at most one byte beyond the configured byte limit. | scripts/security-triage.mjs |
| `REQ-safety-ef37112e` | The adjudicator prompt directs the model to treat an unseen defect in a truncated source as unverifiable and needs_triage, not dismissed. | scripts/lib/campaign/adjudicate.mjs |
| `REQ-safety-ef4b2cf0` | The valid-zero-coercion pattern does not treat comparison operators as assignment anchors. | scripts/lib/quickfix-patterns.mjs |
| `REQ-safety-ef56f6de` | A map-reduce total failure is marked as a failed pass. | scripts/lib/audit/finding-assembly.mjs |
| `REQ-safety-ef9bab75` | Weekly review does not query digest rows or post an issue when cloud storage is disabled or the repo is unknown. | scripts/learning/weekly-review.mjs |
| `REQ-safety-efba71e0` | A comparative judge tier above C requires a judge route and affirmative independence checks for all three route pairs. | scripts/lib/model-eval/verdict.mjs |
| `REQ-safety-efda5ced` | A domain map whose rules property is present but is not an array causes the drift check to fail rather than pass as empty. | scripts/check-architecture-intent-drift.mjs |
| `REQ-safety-eff87e91` | Invalid or unverifiable source skill frontmatter must stop the sync before consumer processing. | scripts/sync-to-repos.mjs |
| `REQ-safety-effb0edb` | The setup-cloud CLI checks the repository root unless --source-repo is present. | scripts/setup-cloud.mjs |
| `REQ-safety-f0625a86` | The pass-selection outcome backfill is attempted only when learning writes are allowed. | scripts/lib/audit/run-persistence.mjs |
| `REQ-safety-f1449cdd` | Generation shadow refuses to run when its euro budget is null or unset. | scripts/lib/audit-shadow.mjs |
| `REQ-safety-f1979e41` | An unreadable explicitly supplied ledger causes transcript construction to fail. | scripts/build-audit-transcript.mjs |
| `REQ-safety-f1c62ae0` | With no declared paths, staged-scope classification refuses both an empty index and a nonempty unscoped index. | scripts/lib/worktree-identity.mjs |
| `REQ-safety-f1f71da9` | A HOLD recommendation without an available control comparison must warn against reverting based on the threshold alone. | scripts/cache-hitrate-check.mjs |
| `REQ-safety-f1f8a71b` | Invalid required-subject arguments terminate the CLI with exit code 2. | scripts/openai-audit.mjs |
| `REQ-safety-f20e271a` | Strict preflight fails when pgcrypto, pg_trgm, or vector is neither installed nor available. | scripts/setup-postgres.mjs |
| `REQ-safety-f2447318` | A code review stops before provider client construction if pending-review registration fails. | scripts/gemini-review.mjs |
| `REQ-safety-f28a30fc` | An orphan diff-scope resolver exception produces an ERROR result rather than propagating from the pass. | scripts/lib/audit/orphan-pass.mjs |
| `REQ-safety-f2ab62ed` | Summary outcome bookkeeping failures are logged and do not abort the refresh. | scripts/symbol-index/refresh.mjs |
| `REQ-safety-f2afe378` | An empty generator request evaluates to could_not_run with exit code 2. | scripts/verify-anchor-contract.mjs |
| `REQ-safety-f2e8b6c4` | Test children start with AUDIT_META_REVIEW set to off regardless of its ambient value. | scripts/run-tests.mjs |
| `REQ-safety-f33387a3` | Evolution does not generate a variant when the selected pass has no active prompt. | scripts/evolve-prompts.mjs |
| `REQ-safety-f385c18e` | A legacy repository receives an automatic proposal only when exactly one canonical repository shares its basename. | scripts/reconcile-repo-identity.mjs |
| `REQ-safety-f3d6321e` | Drift checking reports untracked or unverifiable migration ownership as drift. | scripts/setup-postgres.mjs |
| `REQ-safety-f3f1255a` | An early-exit cleanup failure prevents the architecture renderer from exiting successfully. | scripts/symbol-index/render-mermaid.mjs |
| `REQ-safety-f44e49de` | Unadapted text-color findings are report-only and have P2 severity. | scripts/lib/visual/unadapted-color.mjs |
| `REQ-safety-f4553861` | A failed diff range snapshot stops the audit rather than falling back to plan-referenced files. | scripts/openai-audit.mjs |
| `REQ-safety-f50d1661` | Importing the duplicates module does not start its CLI or query the store. | scripts/symbol-index/duplicates.mjs |
| `REQ-safety-f5447d3b` | A partial event-wiring detector result returns ANALYZED_PARTIAL with no surfaced findings. | scripts/lib/audit/event-wiring-pass.mjs |
| `REQ-safety-f55e4a7e` | When the review watchdog fires, it attempts to abort the active review and exits with code 124. | scripts/gemini-review.mjs |
| `REQ-safety-f59f16b6` | Provenance checking rejects fresh or stale evidence naming a branch different from the committing branch. | scripts/lib/commit-trailers.mjs |
| `REQ-safety-f5b3c919` | An audit-scope helper failure other than timeout falls back to the whole push range rather than a narrower scope. | scripts/install-prepush-hook.mjs |
| `REQ-safety-f6487803` | Comparative tier A or B requires known lineage and pairwise distinct independence groups for candidate, baseline, and judge. | scripts/lib/model-eval/route-catalog.mjs |
| `REQ-safety-f6fdf6c0` | Ledger content errors propagate instead of being reported as an unavailable or empty ledger. | scripts/lib/debt-ledger.mjs |
| `REQ-safety-f72e6ef8` | Required scope paths remain subject to URL, vendored-path, infrastructure and existence checks. | scripts/lib/plan-paths.mjs |
| `REQ-safety-f73c58e4` | Session load diagnostics distinguish recorded quarantine entries from declined quarantine writes. | scripts/lib/brainstorm/session-store.mjs |
| `REQ-safety-f77902c8` | The prune CLI rejects unknown long flags before initializing the learning store. | scripts/symbol-index/prune.mjs |
| `REQ-safety-f84da7e9` | Verdict route evidence requires lineage provenance and rejects independence eligibility when lineage status is unknown. | scripts/lib/model-eval/verdict.mjs |
| `REQ-safety-f8728a61` | The drain rejects envelopes with an unknown writer or a schema version different from the registered writer's version. | scripts/lib/durable-write.mjs |
| `REQ-safety-f8762760` | The shared-cloud update prompt is skipped for dry runs, errors, divergence refusals, non-interactive streams, or --no-prompt. | scripts/sync-to-repos.mjs |
| `REQ-safety-f87e7742` | A nonzero audit-outcome classifier result refuses the push. | scripts/install-prepush-hook.mjs |
| `REQ-safety-f9914ecf` | Quickfix skip thresholds must accept only finite numeric values in the inclusive range 0 through 1 and otherwise fall back to the supplied default. | scripts/lib/quickfix-policy.mjs |
| `REQ-safety-f9f9dcbb` | An unreadable lock must not be classified as stale solely because its contents cannot be read. | scripts/lib/file-lock.mjs |
| `REQ-safety-fa6e7c32` | Same-file keys use section references only when no structured file field resolves to a file. | scripts/lib/finding-match.mjs |
| `REQ-safety-fbae9a4a` | Supersession rejects an unresolved conflict involving either the old or replacement topic. | scripts/lib/debt-ledger.mjs |
| `REQ-safety-fcd9c1ac` | Apply skips a proposal if its supplied legacy name or canonical repo UUID no longer matches the database. | scripts/reconcile-repo-identity.mjs |
| `REQ-safety-fd2ba1be` | Malformed or schema-invalid gate-contract baseline JSON causes a ratchet divergence rather than supplying exemptions. | scripts/check-gate-contracts.mjs |
| `REQ-safety-fd75e193` | Human-readable miss diagnostics render missing or non-finite similarity scores as unscored. | scripts/lib/arch-memory/calibrate.mjs |
| `REQ-safety-fdad51ba` | isSameFile propagates resolution errors other than missing or non-directory path components. | scripts/lib/file-io.mjs |
| `REQ-safety-fdd0b0d6` | The visual audit warns when a state has eligible form controls but none has color provenance evidence. | scripts/visual-audit.mjs |
| `REQ-safety-fdf85d13` | The summary route is resolved before stdin is read, so invalid route configuration fails the run before input processing. | scripts/symbol-index/summarise.mjs |
| `REQ-safety-fe2a4e09` | A band with no qualifying threshold is reported as null rather than assigned an unsupported cutoff. | scripts/lib/arch-memory/calibrate.mjs |
| `REQ-safety-fe4d633d` | A round cannot converge when it has a gating HIGH finding or more than two gating MEDIUM findings. | scripts/audit-loop.mjs |
| `REQ-safety-fe5015c8` | With a budget guard, both initial brainstorm legs are reserved together before either model call. | scripts/lib/arm-eval/producers/brainstorm.mjs |
| `REQ-safety-fe650381` | A successful spawn is retried only when its readable result explicitly marks the shadow error retryable. | scripts/lib/bakeoff/spawn.mjs |
| `REQ-safety-fee8fedd` | By default, linked worktrees share the main worktree's maintenance lock and heartbeat paths. | scripts/maintenance-checks.mjs |
| `REQ-safety-ff153013` | Repository identity reconciliation defaults to dry-run and does not mutate the database in that mode. | scripts/reconcile-repo-identity.mjs |
| `REQ-safety-ffb8d3be` | A non-advisory HIGH finding yields SIGNIFICANT_ISSUES, even when the audit is incomplete. | scripts/lib/audit/findings-pipeline.mjs |
| `REQ-safety-ffe802d4` | The visual gate unverified reason is non-null when no surfaces are declared or all declared surfaces are unverifiable. | scripts/lib/visual/drift.mjs |
| `REQ-security-085835f0` | A target that fails canonicalisation or containment checks must count as an error rather than a skip. | scripts/sync-to-repos.mjs |
| `REQ-security-27bc9bc0` | Sandbox dependency installation and checks use a sanitized Git environment rather than the raw hook environment. | scripts/prepush-check.mjs |
| `REQ-security-45268f04` | Full review envelopes exclude the gap block even if the caller supplies one. | scripts/lib/final-review/envelope.mjs |
| `REQ-security-56d8bd31` | Every selected target must be canonicalised and containment-checked before consumer processing. | scripts/sync-to-repos.mjs |
| `REQ-security-b717f75e` | Reduced review envelopes omit repository context and include a gap block only for gap scope. | scripts/lib/final-review/envelope.mjs |
| `REQ-security-c85cc502` | Audit cleanup skips symlinked scan roots and symlink entries rather than traversing or deleting them. | scripts/audit-clean.mjs |
| `REQ-security-e792c6d3` | Candidate names must contain 1 to 64 ASCII letters, digits, dots, hyphens or underscores before selection runs. | scripts/azure-doctor.mjs |

### correctness (1606)

| ID | Assertion | Governs |
|---|---|---|
| `REQ-behavioural-0d7c6e04` | A source path is classified as co-owned JSON only if it ends in .json and maps to its normalized original path. | scripts/lib/sync-path-map.mjs |
| `REQ-behavioural-0f556230` | The telemetry page shows its page-level empty placeholder only when every listed telemetry source is missing-optional. | scripts/lib/dashboard/render.mjs |
| `REQ-behavioural-111af626` | Orphan findings exclude paths absent from the HEAD graph, declared entry points, test files, and documentation example files. | scripts/lib/audit/orphan-introduced.mjs |
| `REQ-behavioural-12a6ddb2` | A glob debt budget produces one violation for the combined count across matching primary paths when that count exceeds the budget. | scripts/lib/debt-review-helpers.mjs |
| `REQ-behavioural-20747773` | Cache-seed eligibility is evaluated before the AUDIT_CACHE_SEED opt-out is applied. | scripts/lib/audit/map-reduce-scheduler.mjs |
| `REQ-behavioural-2b6389d6` | When no usable intent artifact contributes a section, the intent context has present and intentScorable false and pack null. | scripts/lib/arm-eval/intent-context.mjs |
| `REQ-behavioural-4411dd1a` | The weekly review displays at most seven digest items across all sections. | scripts/learning/weekly-review.mjs |
| `REQ-behavioural-4485a9c6` | Audit-run data accepts only ok, cloud_disabled, run_not_found, or query_error as its source status. | scripts/lib/dashboard/schema.mjs |
| `REQ-behavioural-46c2fdba` | Replacing a clipped assertion with a complete one restores checkability when checkableIfWhole was true. | scripts/lib/requirements/schema.mjs |
| `REQ-behavioural-502a797e` | Gap serialization renders an unavailable primary result differently from a primary result with no new findings. | scripts/lib/final-review/gap-projection.mjs |
| `REQ-behavioural-58d9762a` | Cohort arm runs are loaded independently of findings, including runs that produced no findings. | scripts/lib/store/campaign.mjs |
| `REQ-behavioural-61f7b8c8` | Domain map validation accepts absent, null, and empty allowedDeps without replacing them with each other. | scripts/lib/schemas.mjs |
| `REQ-behavioural-7636227c` | Maintenance subprocesses run with the invoking worktree as their working directory. | scripts/maintenance-checks.mjs |
| `REQ-behavioural-7e9271fe` | Two findings share a file when their normalized matching file sets intersect, regardless of reference order. | scripts/lib/finding-match.mjs |
| `REQ-behavioural-801d6807` | An empty replay returns zero samples, zero distributions, zero deltas, and truncated false. | scripts/lib/learning/replay.mjs |
| `REQ-behavioural-8d83fdd6` | The contradicted-raw count is reported in the aggregate but does not affect the generator verdict. | scripts/verify-anchor-contract.mjs |
| `REQ-behavioural-9c72e612` | Visible captured claims for stateV2, state, mode, or status contribute their nonempty raw values as active state tags. | scripts/persona-consistency-run.mjs |
| `REQ-behavioural-bd7ce84b` | Coverage scope includes unconditional files from requested phases and branch-qualified files only for the matching active branch. | scripts/plan-file-coverage-check.mjs |
| `REQ-behavioural-ca49fce4` | When DB suites are skipped by decide, the diagnostic states that the suites did not run and the DB seam is unverified. | scripts/db-suites-gate.mjs |
| `REQ-behavioural-ccc3567e` | A cache entry is skipped only when its numeric acceptance rate is below the resolved threshold and its hits meet the resolved minimum. | scripts/lib/quickfix-patterns.mjs |
| `REQ-behavioural-cd3fb848` | A returned reduced review envelope does not exceed maxChars, which defaults to 340000 characters. | scripts/lib/final-review/envelope.mjs |
| `REQ-behavioural-cd77bf9c` | Diff filtering retains findings when any part of their upsert call range intersects a changed hunk. | scripts/lib/lint/on-conflict.mjs |
| `REQ-behavioural-e3820f26` | The telemetry provenance mode is cloud exactly when the audit-runs data reports cloud true. | scripts/lib/dashboard/collect-telemetry.mjs |
| `REQ-behavioural-f40fe08d` | Concrete reference resolution uses case-exact Git index membership, with generated-target and consumer-layout exceptions. | scripts/check-docs-refs.mjs |
| `REQ-behavioural-fd05aabc` | Git content and changed-line results are omitted when their abbreviated SHA already appeared in an earlier search pass. | scripts/explain-history.mjs |
| `REQ-correctness-00270a8b` | Dependency checking exits nonzero when the plan path is missing or the plan cannot be read. | scripts/check-plan-status.mjs |
| `REQ-correctness-002ffa3c` | Arm value weights proven findings by 1, actionable findings by 0.6, and plausible or false findings by 0. | scripts/lib/solo-control/scoring.mjs |
| `REQ-correctness-00334d28` | Blind rows preserve cited sources without redacting them and default non-array cited sources to an empty array. | scripts/lib/store/campaign.mjs |
| `REQ-correctness-00a373bd` | Convergence prediction outcomes use the earliest finite convergence, rigor-pressure, or final-round signal as the stopping round. | scripts/learning/backfill-outcomes.mjs |
| `REQ-correctness-00ae9dd5` | Registered and ad-hoc targets must receive their deployment file lists from the same bundle construction path. | scripts/sync-to-repos.mjs |
| `REQ-correctness-00eed4ca` | Azure embedding advice must use the consumer's .env values rather than the sync process environment. | scripts/sync-to-repos.mjs |
| `REQ-correctness-00f6389b` | Navigation destination normalization must map supported dynamic route segment syntaxes to :param while preserving catch-all segments as :rest. | scripts/lib/nav/normalize.mjs |
| `REQ-correctness-010b8af4` | Automated dependency repair targets the nearest package root at or above the script directory, not the current working directory. | scripts/check-deps.mjs |
| `REQ-correctness-0131e2a3` | Primary pattern searches are restricted to the supplied diff, even when full file text is provided. | scripts/lib/quickfix-patterns.mjs |
| `REQ-correctness-014d56f7` | Each arm reaching an accepted cluster receives its maximum accepted severity weight times its best accepted quality multiplier once. | scripts/lib/model-ab-decision.mjs |
| `REQ-correctness-018416ad` | A final-review shadow campaign cannot declare more than one distinct xAI model without a semantic validation issue. | scripts/lib/comparison/controls.mjs |
| `REQ-correctness-01acfff8` | Task IDs are invariant to case changes and to leading, trailing, or repeated whitespace. | scripts/lib/arm-eval/run.mjs |
| `REQ-correctness-01b34662` | Every triage key must identify a finding in the supplied result. | scripts/write-ledger-entries.mjs |
| `REQ-correctness-01b37553` | The duplicates CLI requires --limit to be a positive integer. | scripts/symbol-index/duplicates.mjs |
| `REQ-correctness-01ce1bad` | Detector searches include hidden files while respecting ripgrep's ignore rules. | scripts/lib/audit/detector.mjs |
| `REQ-correctness-01e32ec5` | Triage reports success only after reading back every written topic ID from the ledger. | scripts/write-ledger-entries.mjs |
| `REQ-correctness-01f09de1` | Calibration consultations request five neighbours per probe through the production get-neighbourhood entry point. | scripts/lib/arch-memory/calibrate.mjs |
| `REQ-correctness-021a09fa` | The JSON path '$' resolves to the entire non-null response object. | scripts/lib/ux-lock/capture.mjs |
| `REQ-correctness-021cfe41` | Plan completion populates finding metadata before attempting to persist findings. | scripts/lib/audit/plan-audit-cloud.mjs |
| `REQ-correctness-021da92c` | A reporting read with cloud configured but unresolved repository identity returns unavailable rather than reading the local cache. | scripts/lib/debt-memory.mjs |
| `REQ-correctness-0225deee` | The shared environment layer does not overwrite keys already supplied by a higher-precedence layer. | scripts/lib/load-shared-env.mjs |
| `REQ-correctness-022e6602` | A V2 commission finding requires a valid evidence anchor. | scripts/lib/schemas.mjs |
| `REQ-correctness-02498ed1` | A status-shaped header declaration in a noncanonical form is malformed when no canonical status is present. | scripts/lib/plan-status.mjs |
| `REQ-correctness-028d5f8a` | Generated prompt variants must contain between 100 and 10,000 characters of prompt text. | scripts/evolve-prompts.mjs |
| `REQ-correctness-02a3fb04` | Serialized candidate reports sort candidates by fix and buggy commit and outcomes by commit. | scripts/defect-harvest.mjs |
| `REQ-correctness-02c6ab3c` | The CLI adapter rejects non-text content blocks rather than silently dropping them. | scripts/lib/anthropic-client.mjs |
| `REQ-correctness-032d1699` | Ledger validation exposes only adjudicated entries as suppression candidates and counts incomplete entries separately from invalid entries. | scripts/lib/audit/run-persistence.mjs |
| `REQ-correctness-032f5a19` | Citation extraction reports a validly pinned range whose end precedes its start as malformed with reason bad-range. | scripts/lib/doc-citations.mjs |
| `REQ-correctness-037ec859` | matchPatterns returns no matches for non-string or empty input. | scripts/lib/quickfix-patterns.mjs |
| `REQ-correctness-03918965` | Adjacency context must include resolved repository imports only when the imported module is not itself changed. | scripts/lib/repo-context.mjs |
| `REQ-correctness-039eaeb3` | A nonempty OpenAI completion with finish reason length is classified as truncated and retains its partial text. | scripts/lib/brainstorm/openai-adapter.mjs |
| `REQ-correctness-03baaca2` | The auditor rejects pass lists containing blank, duplicate, or unregistered pass names. | scripts/model-eval-auditor.mjs |
| `REQ-correctness-03ef38ff` | A source path must be assigned to its longest matching normalized app-root prefix; paths outside the declared roots, or repositories with no app roots, must have a null app root. | scripts/lib/nav/approot.mjs |
| `REQ-correctness-03fc4114` | A finding without a pass uses the supplied default pass or plan when its metadata is populated. | scripts/write-ledger-entries.mjs |
| `REQ-correctness-04471cc4` | Revision mode derives its diff from the resolved commit and its first parent, not from the working tree. | scripts/verify-anchor-contract.mjs |
| `REQ-correctness-045c8ad2` | Symbol records require UUIDs for id, definitionId, refreshId and repoId. | scripts/lib/symbol-index-contracts.mjs |
| `REQ-correctness-04a19fe3` | sumUsage adds finite numeric fields across usage records and ORs boolean fields from the second record. | scripts/lib/model-pricing.mjs |
| `REQ-correctness-04ca14a9` | Collection ground-truth entries retain the string and native row keys and a key type for DOM correlation. | scripts/lib/ux-lock/capture.mjs |
| `REQ-correctness-04d1cd81` | Timed-out full-run symbol copy-forward checks whether each carried file still exists. | scripts/symbol-index/refresh.mjs |
| `REQ-correctness-04ff1158` | Malformed nonempty stdout lines are reported with their line number, a bounded preview, and the parse error message. | scripts/lib/subprocess.mjs |
| `REQ-correctness-053c9134` | Generation uses the resolved route model, with deploymentId taking precedence for resolved-route candidates. | scripts/lib/model-eval/arm-generation.mjs |
| `REQ-correctness-05451944` | Attempt history reports absent or non-numeric cost.totalUsd as null rather than zero. | scripts/lib/store/model-eval.mjs |
| `REQ-correctness-055f8de0` | Plan date metadata is read only from the document header before the first H2. | scripts/lib/dashboard/collect-reference.mjs |
| `REQ-correctness-0572c306` | A partial inventory must retain its closing tag and state how many files are shown out of the total. | scripts/lib/repo-context.mjs |
| `REQ-correctness-059364be` | Comparison evidence computes its tier and independence checks from the supplied routes. | scripts/lib/model-eval/route-catalog.mjs |
| `REQ-correctness-06019c15` | Calibration assignment selects at least five rows per arm by default, or every row when an arm has fewer than five. | scripts/lib/store/campaign.mjs |
| `REQ-correctness-061fe659` | A stale coverage banner says the measurement was copied forward and not measured in the current run. | scripts/lib/dashboard/sections/architecture.mjs |
| `REQ-correctness-0630c3fc` | Postgres normalization searches the error cause chain for codes and terminates even if the chain contains a cycle. | scripts/lib/db/errors.mjs |
| `REQ-correctness-06362dc0` | Terminal issue transitions require a full UUID and a valid disposition before any landing or store write. | scripts/lib/upstream/commands.mjs |
| `REQ-correctness-064bc77b` | textFromResponse concatenates all text blocks in order and returns an empty string when none exist. | scripts/lib/anthropic-client.mjs |
| `REQ-correctness-06717292` | Symbol signature hashes are computed from the original signature and body, not their redacted display values. | scripts/symbol-index/extract.mjs |
| `REQ-correctness-0679ead7` | A valid flow manifest contains at least one node, and each node has a nonempty id, skill, and label. | scripts/lib/dashboard/schema.mjs |
| `REQ-correctness-067b5b36` | An optional work-item value is accepted only when it passes the work-item ID validator. | scripts/lib/commit-trailers.mjs |
| `REQ-correctness-067bf187` | Source inventory reports recognized source files without a resolved domain as unmappedFiles. | scripts/lib/arch-intent/adapter-contract.mjs |
| `REQ-correctness-068089dc` | Fragment discovery must skip directories named node_modules, .git, .persona-test, .claude-skills, worktrees, logs, tmp, .brainstorm, .husky, or coverage. | scripts/build-surfaces-manifest.mjs |
| `REQ-correctness-0694d0dd` | A cluster's outcome is accepted if any finding is accepted, otherwise dismissed if any finding is dismissed, otherwise pending. | scripts/lib/model-ab-decision.mjs |
| `REQ-correctness-06a23691` | Live numeric, long hexadecimal and UUID-like path segments are replaced with :param before destination normalization. | scripts/lib/nav/verify.mjs |
| `REQ-correctness-06e274e4` | The coverage note uses the latest transcript round that has a coverage record. | scripts/lib/final-review/envelope.mjs |
| `REQ-correctness-06f74dc3` | Injected Python banners contain only ASCII characters. | scripts/lib/sync-banner.mjs |
| `REQ-correctness-075d2d29` | Debt event matchCount, when present, must be a positive integer. | scripts/lib/schemas.mjs |
| `REQ-correctness-079c1ada` | Attribution exhaustivity fails when candidate edges do not equal the supplied persisted edge count. | scripts/lib/symbol-index/graph-coverage.mjs |
| `REQ-correctness-079ec6a8` | Stage 2 usage metering does not add thinking tokens to the reported output token count. | scripts/lib/audit/tiered-provider-calls.mjs |
| `REQ-correctness-07bcc366` | The skill-description CLI fails when a discovered skill lacks a parseable description or exceeds the description budget. | scripts/check-skill-descriptions.mjs |
| `REQ-correctness-07fe9369` | Run cost is undefined when no pass carries a cost_usd field and null when priced and unpriced usage are mixed. | scripts/lib/robustness.mjs |
| `REQ-correctness-08284501` | The request fingerprint includes the selected model, reasoning effort, system prompt and redacted user prompt. | scripts/gemini-review.mjs |
| `REQ-correctness-0839c83f` | Ground truth excludes dismissed findings with planned, fixed, or regressed remediation. | scripts/lib/store/model-ab.mjs |
| `REQ-correctness-08470dfe` | Finalization input, assembled findings, service handles, and finalization result reject unknown top-level fields. | scripts/lib/audit/finalization-contract.mjs |
| `REQ-correctness-08576ae1` | OSS lineage is keyed by the resolved model rather than the requested role. | scripts/lib/model-eval/route-catalog.mjs |
| `REQ-correctness-08925394` | Brainstorm Gemini responses with missing usage report null estimated cost and null thinking tokens. | scripts/lib/brainstorm/gemini-adapter.mjs |
| `REQ-correctness-08c62a8a` | Plan discovery scans both docs/plans and docs/completed without using the directory to determine a plan's status bucket. | scripts/lib/dashboard/collect-reference.mjs |
| `REQ-correctness-08fecb42` | Generation rejects an audit result whose findings field is not an array instead of treating it as zero findings. | scripts/lib/model-eval/arm-generation.mjs |
| `REQ-correctness-09182387` | A snapshot is complete only if each configured non-replicate arm has a non-superseded run without an error. | scripts/lib/store/campaign.mjs |
| `REQ-correctness-0925867e` | If the initial range diff cannot be obtained, branch-owned file scoping must return null. | scripts/lib/push-range.mjs |
| `REQ-correctness-09691585` | Markdown reports render missing or non-finite percentage values as n/a. | scripts/meta-assess.mjs |
| `REQ-correctness-09b3a6cb` | A run with a non-ok status or missing finite required counters makes its generator ungradeable. | scripts/verify-anchor-contract.mjs |
| `REQ-correctness-09d1e61d` | An unannotated-surface finding suppresses missing-surface findings for the same surface in that step. | scripts/persona-consistency-run.mjs |
| `REQ-correctness-09eacc79` | After the target number of complete snapshots is reached, an incumbent rate below the floor margin makes the campaign inconclusive. | scripts/lib/campaign/verdict.mjs |
| `REQ-correctness-0a2dada7` | Each superseded arm attempt retains its run ID, elapsed time, failure category and known cost. | scripts/lib/bakeoff/spawn.mjs |
| `REQ-correctness-0a7b5038` | Playwright report file paths are resolved against the report rootDir when available before grouping spec results. | scripts/ux-lock-run.mjs |
| `REQ-correctness-0a83d4f3` | A triage entry cannot set both newConcern to true and sameConcernAs. | scripts/write-ledger-entries.mjs |
| `REQ-correctness-0a9c50ea` | A missing scoped path is accepted as a deletion only if it is known to the index or is a blob in HEAD. | scripts/ship-commit.mjs |
| `REQ-correctness-0aaed256` | A surface is reported as unverifiable if its selector yields no root with child elements during collection. | scripts/lib/visual/extract.mjs |
| `REQ-correctness-0adc53b2` | Consumer manifests use isolated layout and take branch and commitSha from the supplied source Git metadata. | scripts/lib/sync-manifest.mjs |
| `REQ-correctness-0af8c796` | Observed-dependency coverage retains the persisted measurement's refresh ID and timestamp when those values are available. | scripts/symbol-index/render-mermaid.mjs |
| `REQ-correctness-0b1fcfd4` | Node modules resolution searches from the starting directory upward and returns the nearest existing node_modules path. | scripts/lib/node-modules-resolver.mjs |
| `REQ-correctness-0b314529` | Transcript retention breaks equal modification-time ties by path. | scripts/audit-clean.mjs |
| `REQ-correctness-0b4f997a` | An unusable heavy-file list does not prevent the default full test suite from being selected. | scripts/run-tests.mjs |
| `REQ-correctness-0ba476fd` | Cloud adjudication events identify findings by their fingerprint, falling back to the semantic ID. | scripts/lib/outcome-sync.mjs |
| `REQ-correctness-0bba1a2d` | An arm's raw cost is null if any modeled call is unpriced or unmeterable, and those model names are reported. | scripts/lib/bakeoff/summary.mjs |
| `REQ-correctness-0be0d8b2` | When all optional criteria counts are supplied, their sum must equal the first required count. | scripts/lib/command-input.mjs |
| `REQ-correctness-0c1e3576` | Nav-audit history is restricted to the requested repository and time window and ordered newest first. | scripts/lib/store/nav-audit.mjs |
| `REQ-correctness-0c213a9d` | Snapshot clustering unions accepted matches across every pair of arms and applies transitive closure. | scripts/lib/campaign/adjudicate.mjs |
| `REQ-correctness-0c342112` | Only plans with a valid terminal status enter the completed bucket; all other discovered plans enter the active bucket. | scripts/lib/dashboard/collect-reference.mjs |
| `REQ-correctness-0c81061f` | Matched aggregation excludes solo arms and counts present non-solo arms without matched buckets as not computed. | scripts/lib/bakeoff/summary.mjs |
| `REQ-correctness-0c944933` | buildExecutionMeta rejects unknown fields and fields with invalid types instead of returning an invalid metadata block. | scripts/lib/schemas.mjs |
| `REQ-correctness-0d60ae9d` | Multiple canonical status declarations or a canonical status plus a near-miss status are classified as duplicate. | scripts/lib/plan-status.mjs |
| `REQ-correctness-0d87d742` | Each cluster contributes at most one accepted credit per arm. | scripts/lib/campaign/verdict.mjs |
| `REQ-correctness-0dc61613` | The curated-pair filter reads the corpus from a resolved Git commit rather than the working copy. | scripts/defect-harvest.mjs |
| `REQ-correctness-0dcc056c` | Debt resolution succeeds only if removal succeeds in the source where the entry was found. | scripts/lib/debt-memory.mjs, scripts/debt-resolve.mjs |
| `REQ-correctness-0e2ae6ff` | Map results are processed in original unit order even when cache seeding changes dispatch order. | scripts/lib/audit/map-reduce-scheduler.mjs |
| `REQ-correctness-0e2cb1de` | A baseline pair observed as a RESOLVES site is reported as stale drift and fails gating. | scripts/check-docs-refs.mjs |
| `REQ-correctness-0e36e24d` | A skill resolving to the same directory in both surfaces is classified as aliased before ownership is considered. | scripts/lib/skill-surface-identity.mjs |
| `REQ-correctness-0e5cd4ee` | A completed consistency journey verifies canary expectations against contradictions accumulated across all steps. | scripts/persona-consistency-run.mjs |
| `REQ-correctness-0e5d1b85` | Incident refresh rejects embedding dimensions other than 768 before generating embeddings. | scripts/security-memory/refresh-incidents.mjs |
| `REQ-correctness-0e808631` | Successful calls after retries include available failed-attempt usage and cost in their returned totals. | scripts/lib/audit/llm-helpers.mjs |
| `REQ-correctness-0e9f2beb` | The shadow-window oracle reports divergence if an all-fallback fixture meets the comparison window. | scripts/lib/gate-honesty/oracles.mjs |
| `REQ-correctness-0ed01178` | Finalization validators throw a labeled error when their input fails schema validation. | scripts/lib/audit/finalization-contract.mjs |
| `REQ-correctness-0ed29a6d` | The applied-migration query reads the public migration ledger whose existence was checked. | scripts/lib/db/schema-realization.mjs |
| `REQ-correctness-0ed4177f` | Description budget checks report skills without a parseable block-scalar description as missing. | scripts/lib/skill-description-lint.mjs |
| `REQ-correctness-0f055b77` | Witness capture stabilises the DOM before extracting claims and resolving their network ground truth. | scripts/lib/ux-lock/capture.mjs |
| `REQ-correctness-0f1fd07e` | Verification attaches a sibling verification object without changing the original finding's fields. | scripts/lib/audit/finding-verification.mjs |
| `REQ-correctness-0f2c4975` | For a valid input-token count, tiered pricing selects the first tier whose inclusive upper bound covers the count. | scripts/lib/model-pricing.mjs |
| `REQ-correctness-0f2fc372` | Model-eval switch percentages must be greater than zero and no greater than 1000. | scripts/lib/model-eval/contracts.mjs |
| `REQ-correctness-0f549f2b` | Next.js destination discovery must derive routes only from `app/**/page.[jt]sx?` and non-API, non-special `pages/**.[jt]sx?` file paths, never from file contents. | scripts/lib/nav/adapters/next-file.mjs |
| `REQ-correctness-0fb1f9c9` | The nav-audit drift-key content hash is independent of drift-key ordering. | scripts/lib/store/nav-audit.mjs |
| `REQ-correctness-0fc806cb` | The navigation dashboard must reject a static observed envelope whose config digest differs from the digest recomputed from the current navigation contract. | scripts/lib/dashboard/collect-nav.mjs |
| `REQ-correctness-100dfe31` | Adjudication resolves cited sources using the finding's audited revision. | scripts/campaign.mjs |
| `REQ-correctness-102a6c9c` | A declared preflight attestation requires a nonempty artifact and model, a 64-hex-character SHA-256 digest, and a recognized disposition. | scripts/lib/comparison/controls.mjs |
| `REQ-correctness-10390bf3` | Persisted verdict and next-action pairs must occur in the shared set of valid decision pairs. | scripts/lib/store/model-eval.mjs |
| `REQ-correctness-10554f26` | With a roster, architecture output excludes snapshot-only domains and reports them as retired. | scripts/lib/dashboard/collect-reference.mjs |
| `REQ-correctness-108804ef` | Finding counts converge only when high and quickFix are exactly zero and medium is at most two. | scripts/lib/audit/convergence.mjs |
| `REQ-correctness-10a76fed` | Unparseable color tokens are omitted from the allowed scale and produce token_unparsed_color warnings. | scripts/lib/visual/tokens.mjs |
| `REQ-correctness-10e024f6` | Debt ledger budgets, when present, contain nonnegative integer values. | scripts/lib/schemas.mjs |
| `REQ-correctness-1103b2a0` | Baseline generation fails if the domain map is missing or no supported stack is detected. | scripts/arch-intent-bootstrap.mjs |
| `REQ-correctness-112bbda1` | Review mode accepts only plan or code as the audit mode. | scripts/gemini-review.mjs |
| `REQ-correctness-1151f7b4` | A synthesized brainstorm is conformant only when it is nonblank and longer than 100 characters. | scripts/lib/arm-eval/producers/brainstorm.mjs |
| `REQ-correctness-115ff16b` | Effective database targets use the last host and port query parameters, falling back to URL authority when the last value is empty. | scripts/lib/db/client.mjs |
| `REQ-correctness-117174fd` | Playwright alignment prefers parseable installed peer versions over declared versions and checks @playwright/test first. | scripts/lib/install/deps.mjs |
| `REQ-correctness-117dd272` | A roster domain absent from the architecture snapshot has rendered false and a null symbol count. | scripts/lib/dashboard/collect-reference.mjs |
| `REQ-correctness-11f3fa1c` | The canonical Anthropic base URL is treated as absent regardless of case or trailing slashes. | scripts/lib/anthropic-client.mjs |
| `REQ-correctness-1217925a` | Collision results identify skills that declare a trigger run but yield no parsed phrases. | scripts/lib/skill-description-lint.mjs |
| `REQ-correctness-12185bc4` | Cohort findings exclude superseded arm runs by default and include them when liveOnly is false. | scripts/lib/store/campaign.mjs |
| `REQ-correctness-122e6a83` | An unreadable migrations directory is distinguished from a readable directory containing no SQL migrations. | scripts/lib/db/schema-realization.mjs |
| `REQ-correctness-12882b7c` | Normalized tool findings are marked mechanical and not reopened. | scripts/lib/linter.mjs |
| `REQ-correctness-12894d97` | A no-code result skips the audit only when the step succeeds, returns a no-code token and names a nonempty record. | scripts/install-prepush-hook.mjs |
| `REQ-correctness-12a658ec` | Visual verification rejects requested theme names absent from the contract with exit code 2. | scripts/visual-audit.mjs |
| `REQ-correctness-12fb6beb` | Unresolved Python imports are recorded in metadata and do not produce dependency violations or vendor edges. | scripts/lib/arch-intent/adapters/python.mjs |
| `REQ-correctness-13036bd5` | Rulings blocks select entries for the requested pass without regard to pass-name case. | scripts/lib/ledger.mjs |
| `REQ-correctness-132dc18b` | DOM claim scope and key come from the nearest ancestor, including the claim element, with a nonempty engine scope. | scripts/lib/ux-lock/capture.mjs |
| `REQ-correctness-13469661` | Pending control markers are separated from genuine pending findings for auto-dismissal rather than needs-triage reconciliation. | scripts/lib/finalize-outcomes.mjs |
| `REQ-correctness-14469870` | Reconciliation matches destinations after removing one leading slash while reporting their original forms. | scripts/lib/nav/verify.mjs |
| `REQ-correctness-1451958c` | Semgrep results are cached by the local rule content or registry reference together with the repository HEAD. | scripts/security-memory/incident-status.mjs |
| `REQ-correctness-149dd3fe` | A parsed plan intent must be marked parseable only when it contains at least one target path and at least one acceptance criterion. | scripts/lib/arm-eval/plan-seed.mjs |
| `REQ-correctness-14ba8072` | A rebuttal resolution is recorded as accepted only when its final severity is not DISMISSED and its GPT ruling is not overrule. | scripts/openai-audit.mjs |
| `REQ-correctness-14c013b1` | Removing requirements also removes aliases targeting them and their IDs from surviving conflict links. | scripts/lib/requirements/ledger.mjs |
| `REQ-correctness-14eead84` | Click-test preparation must reject combinations of more than one nonempty device, devices list or viewport option. | scripts/lib/device-presets.mjs |
| `REQ-correctness-151c07a5` | The adjudication prompt instructs the model to treat multiple windows of a file as excerpts of the same file. | scripts/lib/campaign/adjudicate.mjs |
| `REQ-correctness-151f2677` | Dominant language detection returns null when no files have a supported profile. | scripts/lib/language-profiles.mjs |
| `REQ-correctness-155e51e5` | A discovered unit with an unavailable audited tree is skipped and recorded as unresolved-object-missing. | scripts/solo-control-audit.mjs |
| `REQ-correctness-15640930` | An open issue may transition only to acknowledged, fixed, or wont_fix. | scripts/lib/store/upstream-issues.mjs |
| `REQ-correctness-158170a1` | Repository resolution and GitHub API failures cause the branch protection command to exit nonzero. | scripts/ensure-branch-protection.mjs |
| `REQ-correctness-15a39765` | A forced pseudo-state is released after each attempted pseudo-state capture, including when a read fails. | scripts/lib/visual/extract.mjs |
| `REQ-correctness-15b3d5f3` | Model family classification uses the namespace as the authoritative vendor for slash-qualified IDs. | scripts/lib/model-resolver.mjs |
| `REQ-correctness-15d16338` | The default shared-config diff includes only managed keys and classifies them as added, changed, removed, or unchanged. | scripts/lib/shared-cloud-config.mjs |
| `REQ-correctness-15edad35` | Cost per known defect is null with status unavailable when matches exist but cost is unavailable or null. | scripts/lib/solo-control/scoring.mjs |
| `REQ-correctness-16482795` | Visual node identity must prefer a non-empty `data-visual-id` override and otherwise use a structural ancestor signature capped to the last eight segments. | scripts/lib/visual/node-key.mjs |
| `REQ-correctness-166e9509` | Playwright setup advice installs the base playwright package and runs the local Playwright CLI to install Chromium. | scripts/lib/fit-check/rules.mjs |
| `REQ-correctness-1676f9ac` | A resolved scope must have a nonempty campaign ID and a nonempty arm array with unique, nonempty string IDs. | scripts/lib/bakeoff/scope.mjs |
| `REQ-correctness-168ee54c` | A supplied diff is read from one snapshot for both change counts and the hunk map. | scripts/lib/audit/legacy-production-audit.mjs |
| `REQ-correctness-16a93526` | Sandbox dependency reuse compares dependency declarations and lockfile against the checkout that owns the reused modules. | scripts/prepush-check.mjs |
| `REQ-correctness-16b30073` | When a newly encountered exact or fuzzy duplicate has higher severity, it replaces the retained finding. | scripts/lib/audit/finding-assembly.mjs |
| `REQ-correctness-16b93773` | Control markers are recognized by detail-text prefix rather than finding category. | scripts/lib/audit/control-markers.mjs |
| `REQ-correctness-16e06d79` | A V2 brainstorm envelope with a non-null debateSkipped value and a non-empty debate array fails validation. | scripts/lib/brainstorm/schemas.mjs |
| `REQ-correctness-16f263e1` | Skill parsing rejects frontmatter unless name is a nonempty string and description is a string. | scripts/lib/skills-index.mjs |
| `REQ-correctness-17bbd9ef` | A read round result uses its payload round when non-nullish, otherwise the filename-derived round, otherwise null. | scripts/lib/audit/transcript.mjs |
| `REQ-correctness-17ce9ab1` | Embedding rows and the publish request use the same resolved embedding profile provenance ID. | scripts/symbol-index/refresh.mjs |
| `REQ-correctness-17fb85f0` | When an expected vector dimension is supplied, vector formatting requires a positive integer dimension matching the array length. | scripts/lib/store/arch/_shared.mjs |
| `REQ-correctness-184d7dd2` | `rigor-pressure` on per-round hash sets must require the finding hash in each of the two most recent prior rounds, so duplicate occurrences within one round cannot satisfy it. | scripts/lib/audit/deferral-classifier.mjs |
| `REQ-correctness-185e70e6` | Adjudicator scoring sums input and output token counts across all scored rows. | scripts/lib/model-eval/adjudicator-executor.mjs |
| `REQ-correctness-18716220` | Worksheet row IDs are the first 24 hexadecimal characters of the HMAC-SHA256 of the stringified finding ID. | scripts/lib/store/campaign.mjs |
| `REQ-correctness-187697ab` | A valid usage count must be a finite, non-negative number without type coercion. | scripts/lib/model-pricing.mjs |
| `REQ-correctness-1891806a` | Gate 2A fails if Git status reports an entry under scripts/.claude-skills/, including either side of a rename or copy. | scripts/lib/sync-isolation-verify.mjs |
| `REQ-correctness-18aeb2ce` | Replacing an environment setting must replace its last real assignment and remove earlier real assignments of the same key. | scripts/lib/env-setting.mjs |
| `REQ-correctness-18c852aa` | The current persona finding identity is a full SHA-256 digest of a fixed-order JSON payload containing element, code, route, expected, and observed. | scripts/lib/persona/audit-correlator.mjs |
| `REQ-correctness-1905912f` | Strict pending-triage and open-cluster readers distinguish query failure from an empty result. | scripts/lib/store/learning-decisions.mjs |
| `REQ-correctness-19557b76` | Triage status precedence is config invalid, input unreadable, input malformed, zero results, needs review, then routed clean. | scripts/security-triage.mjs |
| `REQ-correctness-196a1da0` | When an expected scope is declared, every non-solo arm must report that shadow scope for its snapshot to be complete. | scripts/lib/bakeoff/summary.mjs |
| `REQ-correctness-1986c141` | Trailer input validation accepts only passed, converged, waived, or not-run as gate values after normalization. | scripts/lib/commit-trailers.mjs |
| `REQ-correctness-198a1f9b` | Ground truth labels accepted findings true_positive and dismissed findings false_positive. | scripts/lib/store/model-ab.mjs |
| `REQ-correctness-19ac497d` | An unreadable ledger or an exhausted concurrent-read retry is reported as unavailable with reason ledger-unreadable. | scripts/lib/debt-ledger.mjs |
| `REQ-correctness-19b16a3a` | Event-wiring and orphan detector pass-state schemas accept the same states. | scripts/lib/schemas.mjs |
| `REQ-correctness-19c19780` | Incident embedding serialization must preserve nullish values as null and reject non-array values. | scripts/lib/store/security.mjs |
| `REQ-correctness-19d9bbaa` | The symbol table includes every supplied symbol even when its domain diagram is truncated. | scripts/lib/arch-render.mjs |
| `REQ-correctness-19f4ebe9` | History search rejects limits that are not positive integers unless help was requested. | scripts/explain-history.mjs |
| `REQ-correctness-1a55291f` | Evidence anchors require positive integer line bounds with startLine no greater than endLine. | scripts/lib/schemas.mjs |
| `REQ-correctness-1a81a40e` | The cost preflight prices estimated reasoning tokens at the model's output-token rate. | scripts/openai-audit.mjs |
| `REQ-correctness-1a86f21d` | EOL pin derivation reports every normalized non-exempt destination that is not covered by a pin glob. | scripts/lib/sync-eol-pins.mjs |
| `REQ-correctness-1a97fdb5` | A cited path that exists literally is resolved before repository suffix matching is attempted. | scripts/lib/plan-paths.mjs |
| `REQ-correctness-1ac5e9ce` | Playwright installed-version evidence is searched from the consumer directory up through ancestor node_modules directories. | scripts/lib/install/deps.mjs |
| `REQ-correctness-1afa95b4` | Candidate specifications reject unknown fields and require the fields appropriate to their declared kind. | scripts/lib/model-eval/contracts.mjs |
| `REQ-correctness-1b16774b` | Cloud patterns with parseable anchors are decayed at policy resolution using one evaluation instant. | scripts/lib/suppression-policy.mjs |
| `REQ-correctness-1b31ae48` | The completion payload preserves an unknown run cost as null rather than reporting zero. | scripts/lib/audit/run-persistence.mjs |
| `REQ-correctness-1b3c61b4` | Diff byte decoding must support UTF-16LE and UTF-16BE BOMs as well as UTF-8 input. | scripts/lib/diff-annotation.mjs |
| `REQ-correctness-1b406553` | Comparison temperatures must be finite, nonnegative, and representable without loss at six decimal places. | scripts/lib/comparison/controls.mjs |
| `REQ-correctness-1b574d32` | An explicitly empty or unrecognized provider list is rejected rather than replaced with defaults. | scripts/brainstorm-round.mjs |
| `REQ-correctness-1bab8453` | Token sanitization coerces numeric values, floors positive finite counts, and maps non-positive or non-finite values to zero. | scripts/lib/model-pricing.mjs |
| `REQ-correctness-1be895cd` | Coverage reports baseline graph modules outside the cruisable inventory separately from covered inventory files. | scripts/spikes/observed-graph-discovery-spike.mjs |
| `REQ-correctness-1c23e21e` | Audit infrastructure classification treats backslashes as path separators. | scripts/lib/audit-scope.mjs |
| `REQ-correctness-1c72bc08` | The collect lock records its prompt-template source as declared-id rather than claiming to hash the assembled template. | scripts/lib/bakeoff/arms.mjs |
| `REQ-correctness-1d038de4` | A root-only edge is classified as semantic only when its source was included in the explicit-file inputs. | scripts/spikes/observed-graph-discovery-spike.mjs |
| `REQ-correctness-1d57859d` | Changed-file records distinguish base and head caller paths and accept add, copy, modify, delete, and rename statuses. | scripts/lib/schemas.mjs |
| `REQ-correctness-1d6e37d4` | With schema coupling enabled, the migration scanner reports public-qualified references outside its filename-and-line baseline. | scripts/postgres-parity/check-non-core-references.mjs |
| `REQ-correctness-1d93890b` | Persona session window counts use repo_name and, when supplied, accept only the matching repo_id or a null repo_id. | scripts/lib/store/persona.mjs |
| `REQ-correctness-1d9a19e0` | An unknown consumer name or alias causes getSyncInventoryForRepo to throw. | scripts/lib/sync-inventory.mjs |
| `REQ-correctness-1dbd7f50` | With existing suppression data, FP suppressions are appended after existing records and subtracted from keptCount. | scripts/lib/suppression-policy.mjs |
| `REQ-correctness-1deb07e1` | Failed generation passes are persisted as conformance misses even if marked conformant by the adapter. | scripts/lib/audit-shadow.mjs |
| `REQ-correctness-1dee2bb2` | A comparative judge tier above C must be A for an A-tier candidate route and B for any other candidate route tier. | scripts/lib/model-eval/verdict.mjs |
| `REQ-correctness-1e22bb0d` | Brainstorm production waits for both initial model calls to settle before reporting a leg failure. | scripts/lib/arm-eval/producers/brainstorm.mjs |
| `REQ-correctness-1e319966` | Python package root detection recognizes both __init__.py and __init__.pyi. | scripts/lib/language-profiles.mjs |
| `REQ-correctness-1e81feb6` | Spec mode rejects a run context outside the shared allowed run-context list before running Playwright. | scripts/ux-lock-run.mjs |
| `REQ-correctness-1e8bcb58` | Skill parsing accepts CRLF line endings and a leading UTF-8 byte-order mark. | scripts/lib/skills-index.mjs |
| `REQ-correctness-1ebba17b` | Normalization cache keys include the bounded supplied intent, normalizer ID, and prompt content version. | scripts/lib/arch-memory/normalize-intent.mjs |
| `REQ-correctness-1ef20245` | Identical matched lines in the same file receive distinct keys using occurrence ordinals. | scripts/lib/audit/detector.mjs |
| `REQ-correctness-1f4583fa` | A fragment with no surfaces and no collections causes the manifest build to throw. | scripts/build-surfaces-manifest.mjs |
| `REQ-correctness-1f7c397d` | The bakeoff scope module's declared contract prohibits imports and classifies its side effects as pure. | scripts/lib/bakeoff/module-contract.mjs |
| `REQ-correctness-1f94caf1` | Repository resolution returns null for cloud-off or unresolved repositories but throws for operational failures. | scripts/lib/campaign/promote.mjs |
| `REQ-correctness-1fa28c86` | A comparison cohort read includes live failed runs and excludes superseded runs. | scripts/lib/store/model-eval.mjs |
| `REQ-correctness-1fecc4a7` | For each dated citing line, staleness uses the most recently changed cited path that changed after the line. | scripts/lib/context-staleness.mjs |
| `REQ-correctness-206977a1` | An explicitly supplied outcome round must parse as a positive integer or the CLI exits unsuccessfully. | scripts/write-code-outcomes.mjs |
| `REQ-correctness-2085dc4b` | An active root slim import alongside an active AGENTS.md import produces an error finding. | scripts/check-context-drift.mjs |
| `REQ-correctness-20a3e522` | An incremental refresh with a prior snapshot is promoted to full when the configured ownership epoch differs from the prior epoch. | scripts/symbol-index/refresh-mode.mjs |
| `REQ-correctness-20d984c5` | Request identity replaces the repository context block with a fixed token before hashing when that block is present. | scripts/gemini-review.mjs |
| `REQ-correctness-216032a7` | Dead intent contains declared domains absent from the supplied mapped domain values, sorted by locale comparison. | scripts/lib/arch-intent/adapter-contract.mjs |
| `REQ-correctness-21991045` | A grouped duplication finding has HIGH severity if any grouped match is HIGH and MEDIUM otherwise. | scripts/lib/audit/duplication-report.mjs |
| `REQ-correctness-219c171c` | On-conflict JSON output identifies whether drift computation fell back to whole-tree linting. | scripts/on-conflict-lint.mjs |
| `REQ-correctness-219f2381` | Cost calculations use a finite cachedInput rate for cache reads when present, otherwise 0.10 times the input rate. | scripts/lib/model-pricing.mjs |
| `REQ-correctness-21bbdd8c` | Preflight fixtures use the thin review envelope and its character budget rather than slicing assembled text. | scripts/grok-effort-preflight.mjs |
| `REQ-correctness-21ebb344` | Wave cache diagnostics report successful writes rather than treating every attempted write as successful. | scripts/lib/audit/pass-result-cache.mjs |
| `REQ-correctness-220e5c8d` | The hard-negative noise ceiling is the nearest-rank 95th percentile of nonnegative best scores per resolved negative probe. | scripts/lib/arch-memory/calibrate.mjs |
| `REQ-correctness-222748ed` | For a positive finite batch length, the summary output-token limit is 256 times the rounded-up length, capped at 16384. | scripts/symbol-index/summarise.mjs |
| `REQ-correctness-222d69df` | Merged candidates count distinct contributing runs rather than the number of contributing items. | scripts/lib/requirements/extract.mjs |
| `REQ-correctness-222d6a6e` | Plan-run pricing prefers a non-null usage override to usage attached to the result. | scripts/lib/audit/plan-audit-cloud.mjs |
| `REQ-correctness-22c2f4b4` | Each probe run uses the production tiered audit pipeline with the selected generator active and the other discovery generator silenced. | scripts/verify-anchor-contract.mjs |
| `REQ-correctness-22c31b8a` | LLM review summary totals, oldest age, stale entries and cluster count are recomputed from local inputs and results. | scripts/debt-review.mjs |
| `REQ-correctness-22e8721f` | Topic IDs include normalized file, principle, category, pass, and a finding content hash. | scripts/lib/ledger.mjs |
| `REQ-correctness-2357503e` | Cohort evidence exposes adjudication events for findings even when those findings are not clustered. | scripts/lib/store/campaign.mjs |
| `REQ-correctness-236466d2` | Triage marks evidence stale when either referenced file has a known commit time later than the scan time. | scripts/security-triage.mjs |
| `REQ-correctness-236e0b6c` | The sync check returns at most five recent runs for the identified repository, ordered by creation time descending. | scripts/check-sync.mjs |
| `REQ-correctness-23847db1` | A recovered source parse returns its AST and exposes recovered diagnostics as strings. | scripts/lib/ast.mjs |
| `REQ-correctness-239221f9` | The canary rule reports each distinct recognized source gate key absent from recognized test true keys. | scripts/lib/efficacy-lints.mjs |
| `REQ-correctness-23a22175` | An incremental refresh without a prior snapshot refresh ID is promoted to full. | scripts/symbol-index/refresh-mode.mjs |
| `REQ-correctness-23fe474f` | Auditor extraction requires a nonblank evidence hunk and at least one nonblank file path. | scripts/lib/model-eval/structured-extractor.mjs |
| `REQ-correctness-2405a536` | Presented dismissals include only dismissed ledger entries with a latest finding ID or fallback finding ID. | scripts/lib/audit/transcript.mjs |
| `REQ-correctness-243035b2` | A successful environment setting edit must make dotenv read the requested target value or confirm the target is absent after removal. | scripts/lib/env-setting.mjs |
| `REQ-correctness-24846383` | Adjudicator promotion scores candidate and baseline against the same sampled ground-truth rows. | scripts/model-eval-adjudicator.mjs |
| `REQ-correctness-249bdb01` | gitIndexTree returns the tree represented by the current index rather than staging worktree files. | scripts/lib/vcs.mjs |
| `REQ-correctness-24baf5af` | The visual scorecard marks supplied unverifiable surfaces as unverified. | scripts/lib/visual/render.mjs |
| `REQ-correctness-250a937f` | V2 omission producer findings require a valid triggerAnchor and a nonempty causalChain. | scripts/lib/schemas.mjs |
| `REQ-correctness-250e528e` | Balanced sample selection rejects sizes that are not positive integers. | scripts/lib/model-eval/adjudicator-executor.mjs |
| `REQ-correctness-251f13bc` | Length normalization converts rem and em using a 16px base and rounds the result to 0.1px. | scripts/lib/visual/tokens.mjs |
| `REQ-correctness-2521bb68` | A drafted container selector must not appear in both the primary and secondary navigation layers. | scripts/lib/nav/bootstrap-draft.mjs |
| `REQ-correctness-25a45580` | Applied migrations absent from the bundle are not reported as missing bundled migrations. | scripts/lib/db/schema-realization.mjs |
| `REQ-correctness-25c6a1ff` | Snapshot clusters and their members are ordered by finding ID. | scripts/lib/campaign/adjudicate.mjs |
| `REQ-correctness-2604c807` | Debt-health JSON reports recurrence as null when recurrence was not measured. | scripts/debt-health-check.mjs |
| `REQ-correctness-261ad26d` | A live arm run is successful only if it has no error, has an audit run ID, and is not excluded. | scripts/lib/store/campaign.mjs |
| `REQ-correctness-2625480b` | A solo run for a non-Anthropic recipient requires an explicit arm label. | scripts/solo-control-audit.mjs |
| `REQ-correctness-2690f6c9` | Adjacency anchor resolution chooses the tightest enclosing conditional branch and handles unbraced branches. | scripts/lib/audit/adjacency-detector.mjs |
| `REQ-correctness-26aa0cee` | A resolved event removes its topic's accumulated metrics, allowing subsequent events to start a new history. | scripts/lib/debt-events.mjs |
| `REQ-correctness-26bda987` | A gradeable generator fails if the sum of its stage0MalformedTripwire counters is nonzero. | scripts/verify-anchor-contract.mjs |
| `REQ-correctness-26c8295e` | Every flow edge endpoint references an existing node ID. | scripts/lib/dashboard/schema.mjs |
| `REQ-correctness-278f037b` | Adjudicator scoring compares model verdicts with triageLabel rather than humanLabel. | scripts/lib/model-eval/adjudicator-executor.mjs |
| `REQ-correctness-27954b75` | An auditor cost total is null when any assembled cost row has an unknown total. | scripts/model-eval-auditor.mjs |
| `REQ-correctness-27a76cd3` | Content clipping is not reported for client widths or rectangle heights below four pixels. | scripts/lib/visual/layout-physics.mjs |
| `REQ-correctness-27ad186a` | Clean-region sample sizing uses total changed-file count when supplied and cannot exceed the available clean-file count. | scripts/lib/audit/final-adjudication.mjs |
| `REQ-correctness-27e30ebe` | Generation rejects an absent or empty case commit before constructing a model client. | scripts/lib/model-eval/arm-generation.mjs |
| `REQ-correctness-28178291` | The merged dependency graph labels each retained edge observed, manual, or both according to its input membership. | scripts/lib/observed-deps.mjs |
| `REQ-correctness-28b779e7` | Bakeoff records an arm invocation as failed when the process exits nonzero or its output file is absent. | scripts/final-review-bakeoff.mjs |
| `REQ-correctness-28d328f0` | Required consumer dependencies are the external packages in consumer inventories minus the curated optional dependency set. | scripts/lib/install/deps.mjs |
| `REQ-correctness-28ffacba` | Every validated gate contract must declare a skill value identical to the directory containing its gate-contract.json or produce a ratchet divergence. | scripts/lib/gate-honesty/ratchet.mjs |
| `REQ-correctness-2978afd1` | Duplicate adjudication inherits the canonical root's outcome within the same run, or stores null if none exists. | scripts/lib/store/model-ab.mjs |
| `REQ-correctness-2a10b370` | A rule-file source for an executable gate must be path-scoped and have a paths glob matching the gate's implementation. | scripts/lib/gate-honesty/schema.mjs |
| `REQ-correctness-2a1c6bfa` | Primary divergence uses the range of numeric primary finding counts from non-solo arms only when at least two counts exist. | scripts/lib/bakeoff/summary.mjs |
| `REQ-correctness-2aab634f` | Each Claude depth ceiling equals its Claude visible-token budget plus the shared reasoning headroom for that tier. | scripts/lib/brainstorm/depth-config.mjs |
| `REQ-correctness-2ad22e6c` | Azure GPT and embedding clients require a configured deployment for their respective purpose. | scripts/lib/openai-client.mjs |
| `REQ-correctness-2b1b625b` | Convergence-state writes accept work item IDs only when they match the lowercase UUIDv7 format. | scripts/lib/store/learning-decisions.mjs |
| `REQ-correctness-2b4a15bc` | Supersession rejects self-references and checks that both topics exist in the same repository before updating the old topic. | scripts/lib/store/debt.mjs |
| `REQ-correctness-2b609cfb` | The browser prerequisite check runs independently of whether the repo has adopted consistency mode. | scripts/check-setup.mjs |
| `REQ-correctness-2b83bff9` | Audit-run detail pages link to the reference and telemetry pages using the parent-directory prefix. | scripts/lib/dashboard/render.mjs |
| `REQ-correctness-2b88a0ee` | When the Home source status is absent, the Home section receives missing-optional rather than an OK status. | scripts/lib/dashboard/render.mjs |
| `REQ-correctness-2b9a7cc5` | A diff base is selected for stamping only when coverage changed or an explicit base was resolved, and the base is a full object ID. | scripts/lib/finalize-outcomes.mjs |
| `REQ-correctness-2ba7401f` | Human overrides accept only accepted, dismissed, or severity_adjusted outcomes. | scripts/campaign.mjs |
| `REQ-correctness-2bbf76b7` | Evaluation run listings use descending creation time and run ID for ordering and cursor pagination. | scripts/lib/store/model-eval.mjs |
| `REQ-correctness-2be74589` | A persona-to-audit match requires a combined score of at least 0.6 and positive contributions from both file and keyword signals. | scripts/lib/persona/audit-correlator.mjs |
| `REQ-correctness-2c5b5035` | A batch is incomplete when its stop reason is max_tokens or length, even if every summary slot is populated. | scripts/symbol-index/summarise.mjs |
| `REQ-correctness-2c811d44` | Arm-set semantic validation permits zero or one primary arm but reports more than one. | scripts/lib/comparison/arms.mjs |
| `REQ-correctness-2c9320ea` | processFindings normalizes each truthy file path and assigns a fingerprint before applying suppression. | scripts/lib/audit/findings-pipeline.mjs |
| `REQ-correctness-2c987417` | Without a launch DSN, the first local layer naming either DSN key supplies all database-group keys when any layer names a DSN. | scripts/lib/shared-cloud-config.mjs |
| `REQ-correctness-2cba8faf` | A grouped duplication finding lists the unique paths from both sides of all grouped matches. | scripts/lib/audit/duplication-report.mjs |
| `REQ-correctness-2cc255aa` | Round discovery returns only artifacts parsed as belonging to the requested session with a non-null round, sorted by ascending round. | scripts/lib/audit/transcript.mjs |
| `REQ-correctness-2cd899d5` | Plan audit structured results contain at most 25 findings and 20 ambiguities. | scripts/openai-audit.mjs |
| `REQ-correctness-2ce67616` | The debt report describes affected-file commits as a possible staleness signal, not proof that a finding was fixed. | scripts/debt-review.mjs |
| `REQ-correctness-2d0522aa` | A report with no successful stacks and at least one error derives the ERROR_ALL_STACKS_FAILED state. | scripts/lib/arch-intent/adapter-contract.mjs |
| `REQ-correctness-2d2d6015` | Trailer input validation accepts only canonicalized skills present in the supplied skill-name list. | scripts/lib/commit-trailers.mjs |
| `REQ-correctness-2d4404ed` | Map rendering uses the package name when available, falling back to the checkout directory name. | scripts/requirements.mjs |
| `REQ-correctness-2d4fb1db` | Reduce error categories not explicitly mapped, including incomplete, map to model_error. | scripts/lib/schemas.mjs |
| `REQ-correctness-2d80e08f` | Gate-only runs reject pre-gate artifacts that record failed generation cells. | scripts/solo-control-audit.mjs |
| `REQ-correctness-2db70492` | A failed prior-run anchor lookup propagates the error rather than treating it as a missing anchor. | scripts/symbol-index/refresh-mode.mjs |
| `REQ-correctness-2e350ad7` | A bakeoff run rejects arm labels outside the registered arm set. | scripts/final-review-bakeoff.mjs |
| `REQ-correctness-2e54e769` | React Router discovery composes relative child paths with their parent and leaves absolute child paths independent. | scripts/lib/nav/adapters/react-router.mjs |
| `REQ-correctness-2e5fcbf0` | Arm declarations reject unexpected fields and require a nonempty model and a shadow or primary mode. | scripts/lib/comparison/arms.mjs |
| `REQ-correctness-2e986e48` | Transcript construction merges entries from all explicitly supplied ledgers. | scripts/build-audit-transcript.mjs |
| `REQ-correctness-2ec7d6fe` | The explicit-file cruise receives only symbol-inventory files with a recognized source extension, matched case-insensitively. | scripts/spikes/observed-graph-discovery-spike.mjs |
| `REQ-correctness-2ed3c3bc` | Visual contract reads and writes reject token sources that name undeclared themes, including draft writes. | scripts/lib/visual/contract.mjs |
| `REQ-correctness-2f8ef208` | Solo commit records include an expected cell count equal to passes times chunks times repeats. | scripts/solo-control-audit.mjs |
| `REQ-correctness-2f93f4c3` | A summary arm cost is null if any complete snapshot lacks a numeric cost for that arm. | scripts/lib/bakeoff/summary.mjs |
| `REQ-correctness-2fa264b5` | Override keys must have the canonical requirement ID format. | scripts/lib/requirements/schema.mjs |
| `REQ-correctness-2fd20f90` | A resolved concrete citation with a planned marker is reported as a stale-planned-marker finding. | scripts/check-docs-refs.mjs |
| `REQ-correctness-2fef1e8a` | Diff line counts exclude patch file-header lines beginning with +++ or ---. | scripts/lib/audit/legacy-production-audit.mjs |
| `REQ-correctness-300f067e` | Azure domain-summary cache identities include the backend kind, endpoint host, and deployment model. | scripts/symbol-index/summarise-domains.mjs |
| `REQ-correctness-3025dbc4` | The SDK wrapper translates requestOptions.timeoutMs to the SDK timeout option. | scripts/lib/anthropic-client.mjs |
| `REQ-correctness-3050698e` | The convergence oracle reports divergence if the implementation's high, medium or quickFix threshold differs from the gate parameters. | scripts/lib/gate-honesty/oracles.mjs |
| `REQ-correctness-3099c639` | The dataset freshness hash includes both blind adjudication CSVs and the blind map. | scripts/cheap-triager-validate.mjs |
| `REQ-correctness-30d21013` | The repo-root guard accepts a linked worktree only when cwd is its top level and both checkouts have the same main worktree. | scripts/lib/assert-repo-root.mjs |
| `REQ-correctness-30f47b5f` | Dashboard build commands exit non-zero when a commanded target is degraded. | scripts/build-dashboard.mjs |
| `REQ-correctness-3102fcb1` | Environment setting edits must reject keys outside the supported dotenv name characters. | scripts/lib/env-setting.mjs |
| `REQ-correctness-312e7292` | Event metrics are derived after sorting by parsed timestamp, with timestamp spelling used to break ties. | scripts/lib/debt-events.mjs |
| `REQ-correctness-3165b978` | Manifest file hashes use the prefix "sha256:" followed by 64 lowercase hexadecimal characters. | scripts/lib/sync-manifest.mjs |
| `REQ-correctness-318f8e52` | Drift and duplicate-cluster calls use their legacy RPC signatures when minLines is falsy. | scripts/lib/db/rpc.mjs |
| `REQ-correctness-31d3e573` | A JSON mutation must target an existing field whose current value differs from the poison value. | scripts/check-gate-poison-pills.mjs |
| `REQ-correctness-320b5615` | Before publication, an atomic-write failure attempts temporary-file cleanup and propagates the original error. | scripts/lib/file-io.mjs |
| `REQ-correctness-329c1473` | Pragma parsing rejects an empty or whitespace-only reason and returns accepted reasons trimmed. | scripts/lib/duplicate-justification-pragma.mjs |
| `REQ-correctness-32e119c1` | Observed dependencies exclude edges with malformed endpoints, untagged endpoints, or identical source and target domains. | scripts/lib/observed-deps.mjs |
| `REQ-correctness-3359c131` | When expectStderr is set, the poison run's combined stderr and stdout must contain that text. | scripts/check-gate-poison-pills.mjs |
| `REQ-correctness-339c3874` | Content clipping is not reported when the detected overflow has an ellipsis, accepted wrap, or horizontal scroll escape. | scripts/lib/visual/layout-physics.mjs |
| `REQ-correctness-33e68b0a` | A CLI oracle reports divergence when its child errors, is signaled, exits with an unexpected status, or lacks required stderr text. | scripts/lib/gate-honesty/oracles.mjs |
| `REQ-correctness-33ee0e23` | Symbols without a domain tag are grouped under _other. | scripts/lib/arch-render.mjs |
| `REQ-correctness-34209ed5` | The render-marker instruction prohibits treating standalone renderer markers as source evidence or quoting them in lineQuote. | scripts/lib/prompt-seeds.mjs |
| `REQ-correctness-346ba8d2` | A null contamination predicate does not by itself exclude a dismissed finding from ground truth. | scripts/lib/store/model-ab.mjs |
| `REQ-correctness-34bc8073` | Matched coverage averages numeric coverages in the selected cohort and is null when none are numeric. | scripts/lib/bakeoff/summary.mjs |
| `REQ-correctness-34d10b4f` | A failed base capture excludes the device-theme state from perState and records it in missingStates. | scripts/lib/visual/extract.mjs |
| `REQ-correctness-34dea14a` | Python boundaries associate a pending decorator block with the following top-level function or class. | scripts/lib/language-profiles.mjs |
| `REQ-correctness-34e27ced` | Navigation target enumeration skips nested functions that rebind the iteration parameter name. | scripts/lib/nav/extract.mjs |
| `REQ-correctness-34e6eeb4` | Attributed candidates are filtered when the introducer diff is unreadable or exceeds the configured size bound. | scripts/defect-harvest.mjs |
| `REQ-correctness-352b93c2` | Adjacency decision mapping fails if an expected candidate ID is missing, duplicated, or accompanied by an unknown ID. | scripts/lib/audit/adjacency-report.mjs |
| `REQ-correctness-353279ac` | Audit evidence with invalid JSON, an invalid run ID, or an unparseable timestamp is classified as malformed. | scripts/lib/commit-trailers.mjs |
| `REQ-correctness-3532fb03` | Comments alone cannot make the CLI flag detector recognize an unknown-flag guard. | scripts/check-cli-flags.mjs |
| `REQ-correctness-353586e5` | Plan audit structured results limit principle coverage to the inclusive range 0 through 100. | scripts/openai-audit.mjs |
| `REQ-correctness-356b2e7a` | Source-repository detection returns true only when root package.json has the name 'claude-engineering-skills'. | scripts/lib/sync-manifest.mjs |
| `REQ-correctness-35bb688a` | The orphan audit uses the supplied audit base, defaulting to HEAD~1 only when the base is null or undefined. | scripts/lib/audit/orphan-pass.mjs |
| `REQ-correctness-35d99fa2` | Setting the active embedding model rejects dimensions that are not positive integers, even when cloud storage is disabled. | scripts/lib/store/arch/snapshots.mjs |
| `REQ-correctness-35de2b2b` | A root package.json qualifies as JavaScript only when it parses and has at least one dependency or devDependency. | scripts/lib/repo-stack.mjs |
| `REQ-correctness-36193bb0` | Verification probes the auth sentinel after each captured base and activation state until a hit is found. | scripts/lib/nav/verify.mjs |
| `REQ-correctness-36641eec` | Drift report statuses are limited to GREEN, AMBER, RED and INSUFFICIENT_DATA. | scripts/lib/symbol-index-contracts.mjs |
| `REQ-correctness-366500b6` | Every scanned test mentioning AUDIT_DB_TEST_URL must be either enrolled or exempt, but not both. | scripts/check-db-suite-enrolment.mjs |
| `REQ-correctness-3681e831` | Local artifacts are sourced from the main checkout when its root can be resolved, and otherwise from the pushing checkout. | scripts/prepush-check.mjs |
| `REQ-correctness-368383cc` | A shared H2 section with differing bodies after whitespace normalization produces an error finding. | scripts/check-context-drift.mjs |
| `REQ-correctness-36eff945` | The final result combines quick-fix warnings from backend, frontend, and sustainability results. | scripts/lib/audit/run-finalization.mjs |
| `REQ-correctness-37113c0a` | Replay rejects an empty or non-string decision type and requires callable candidate and reward functions. | scripts/lib/learning/replay.mjs |
| `REQ-correctness-37233e43` | A citation receives an ok verdict only when its normalized pinned excerpt matches the current lines at the cited position. | scripts/lib/doc-citations.mjs |
| `REQ-correctness-37aadb70` | Linter overlap requires matching normalized file paths and line numbers within five lines. | scripts/lib/audit/finding-assembly.mjs |
| `REQ-correctness-37b133b8` | Sync rejects a canonical lacking the required canonical self-description. | scripts/sync-shared-audit-refs.mjs |
| `REQ-correctness-37bfb3cf` | Embedding responses must contain a nonempty vector of the requested dimension with only finite numeric elements. | scripts/lib/embed-text.mjs |
| `REQ-correctness-37dd855d` | Rewrapped provider errors preserve any status, code, headers, and cause supplied by the original error. | scripts/lib/audit/llm-helpers.mjs |
| `REQ-correctness-37f8b4bd` | Plan extraction reports unresolved citations in missing rather than adding them to found. | scripts/lib/plan-paths.mjs |
| `REQ-correctness-38259778` | When a reference section exists, skill lint reports unlisted Markdown files under non-hidden references/ and examples/ directories. | scripts/lib/skill-refs-parser.mjs |
| `REQ-correctness-3835ebf1` | Active exclusion reads omit exclusions that have been lifted. | scripts/lib/store/campaign.mjs |
| `REQ-correctness-384f5fec` | A whole-segment globstar followed by a slash matches zero or more directory segments. | scripts/lib/glob-match.mjs |
| `REQ-correctness-38683649` | A pure-deletion hunk contributes both its new-side insertion position and the following line as adjacency anchors. | scripts/lib/audit/adjacency-detector.mjs |
| `REQ-correctness-388ff205` | Pair links require two distinct session IDs and three non-negative integer counts. | scripts/lib/store/persona.mjs |
| `REQ-correctness-391e507f` | Adjudicator extraction requires nonblank finding text and severity and rejects additional input fields. | scripts/lib/model-eval/structured-extractor.mjs |
| `REQ-correctness-39a7c06d` | Array iteration target enumeration does not resolve array or named callback bindings declared more than once in the file. | scripts/lib/nav/extract.mjs |
| `REQ-correctness-39a7d8d7` | A full-scope visual gate passes the all-surfaces option to finding scoping. | scripts/visual-audit.mjs |
| `REQ-correctness-39edf3f6` | A live model matching a provider's tier pattern is reported missing if its provider parser cannot parse it. | scripts/check-model-freshness.mjs |
| `REQ-correctness-3a03a1ed` | Superseded attempts do not participate in the snapshot's audited identity comparison. | scripts/lib/campaign/promote.mjs |
| `REQ-correctness-3a73f18d` | Issue history returns all events for the resolved issue ordered by created_at and id ascending. | scripts/lib/store/upstream-issues.mjs |
| `REQ-correctness-3b082d96` | The Knip gate compares files, dependencies, devDependencies, unlisted, and unresolved findings, excluding exports and types. | scripts/knip-gate.mjs |
| `REQ-correctness-3b405ea0` | Internally constructed Stage 1 and Stage 2 decisions are validated before being appended, and validation failures throw. | scripts/lib/audit/stage1-triage.mjs, scripts/lib/audit/final-adjudication.mjs |
| `REQ-correctness-3bda41ee` | The V3 producer schema factory rejects a missing, non-array or empty ID list. | scripts/lib/schemas.mjs |
| `REQ-correctness-3bdefb97` | The Python egress extension allowlist derives from the Python taxonomy and excludes .pyi stubs. | scripts/lib/sensitive-egress-gate.mjs |
| `REQ-correctness-3be78b6d` | A top-level bold bullet ends the preceding phase bullet, even when the new bullet is not a phase. | scripts/plan-file-coverage-check.mjs |
| `REQ-correctness-3c0303ee` | Nearest-neighbour searches exclude the supplied run ID and finding ID when provided. | scripts/lib/semantic-suppression.mjs |
| `REQ-correctness-3c33e59a` | Dependency reachability is checked through ancestor node_modules directories from the script directory. | scripts/check-deps.mjs |
| `REQ-correctness-3c392f33` | After successful passed-gate verification, the compared tree is recorded as the audited tree. | scripts/ship-commit.mjs |
| `REQ-correctness-3c772098` | Each reconciliation bucket contains unique, sorted destinations. | scripts/lib/nav/verify.mjs |
| `REQ-correctness-3c832fad` | Prompt normalization rejects mixed legacy and structured prompt fields as a non-retryable configuration error. | scripts/lib/audit/llm-helpers.mjs |
| `REQ-correctness-3cf94f84` | A DOM-flip capture fails if the flip is no longer live or its pin is exhausted after style collection. | scripts/lib/visual/extract.mjs |
| `REQ-correctness-3cfd2435` | Producer-boundary malformed candidates and diff-contradicted candidates have separate reported counts. | scripts/lib/audit/tiered-pipeline.mjs |
| `REQ-correctness-3d3e22bc` | The readiness check starts a new counted run when the next outcome timestamp is more than five minutes after the previous one. | scripts/phase7-check.mjs |
| `REQ-correctness-3d69aa23` | Null config digests and plan hashes do not by themselves disqualify legacy arm runs from succeeding. | scripts/lib/store/campaign.mjs |
| `REQ-correctness-3da33a20` | Snapshot audited identity is taken from the transcript and is not replaced with the working tree identity when missing. | scripts/bakeoff-collect.mjs |
| `REQ-correctness-3dab7973` | Writer registration rejects empty IDs, missing replay functions and nonpositive or noninteger schema versions. | scripts/lib/durable-write.mjs |
| `REQ-correctness-3dc88038` | Auditor arms with divergent or incomplete selection stamps are marked not comparable when at least two successful arms have results. | scripts/lib/model-eval/manifest-driver.mjs |
| `REQ-correctness-3dfc8481` | For a verified clean bundle with valid distance, freshness is stale if distance is positive and current if it is zero. | scripts/lib/upstream/commands.mjs |
| `REQ-correctness-3e16e95b` | A derived arm is marked replicate exactly when the campaign scoring predicate says it is not scored. | scripts/lib/bakeoff/arms.mjs |
| `REQ-correctness-3e4fd43a` | Final-review counts sum numeric group counts only for actionable classifications and ignore non-finite or non-positive counts. | scripts/lib/final-review-credit.mjs |
| `REQ-correctness-3e9c50a5` | Snapshot file paths include both indexed symbol paths and importer paths, scoped to the requested repository and refresh. | scripts/lib/store/arch/symbols.mjs |
| `REQ-correctness-3ef43ad1` | A fresh audit runs from a snapshot of the pushed commit rather than the consumer working tree. | scripts/install-prepush-hook.mjs |
| `REQ-correctness-3f0f1698` | Intent embedding generation passes the active model and dimension to the embedding provider. | scripts/lib/neighbourhood-query.mjs |
| `REQ-correctness-3f322f08` | Severity is marked miscalibrated only when at least three HIGH outcomes exist and their acceptance rate is below the MEDIUM rate. | scripts/meta-assess.mjs |
| `REQ-correctness-3f68b97e` | When the last parsed index is unavailable after truncation, the highest populated index is treated as the potentially cut summary. | scripts/symbol-index/summarise.mjs |
| `REQ-correctness-3f6f5280` | An active Azure profile rejects Claude API shapes other than openai and anthropic. | scripts/lib/config.mjs |
| `REQ-correctness-3f9f84cc` | Coverage validation rejects duplicate normalized file identities and a changedTotal that differs from the ledger length. | scripts/lib/audit/file-coverage.mjs |
| `REQ-correctness-3fbd51cc` | Primary bakeoff arms explicitly disable the shadow reviewer in their derived environment. | scripts/lib/bakeoff/arms.mjs |
| `REQ-correctness-3fce5317` | An overridden ceiling is flagged as below the prose budget only when it is finite and less than the tier's shared visible-token budget. | scripts/lib/brainstorm/depth-config.mjs |
| `REQ-correctness-401906b2` | A superseded attempt with no numeric cost records null rather than zero. | scripts/lib/bakeoff/spawn.mjs |
| `REQ-correctness-4055645f` | A final-review regression combined with dismissal or deferral classifies as an integrity warning. | scripts/lib/final-review-credit.mjs |
| `REQ-correctness-409fc01b` | File references extracted from a section are normalized and returned in first-appearance order. | scripts/lib/finding-match.mjs |
| `REQ-correctness-40caba58` | An acceptance section ends at the next heading of equal or higher level and includes deeper subsections. | scripts/lib/plan-criteria-parser.mjs |
| `REQ-correctness-40d9ccb9` | A stage-one mechanical ledger entry has source stage1-mechanical, outcome dismissed, and a nonempty disproof. | scripts/lib/schemas.mjs |
| `REQ-correctness-40e25a61` | The symbol embedding vector formatter rejects non-arrays and non-finite or non-numeric elements. | scripts/lib/store/arch/_shared.mjs |
| `REQ-correctness-40ebd568` | Tiered-shadow window progress is computed from compared runs rather than total runs. | scripts/lib/dashboard/collect-telemetry.mjs |
| `REQ-correctness-41492fe6` | The pre-call estimate includes assembled context and accounts for two debate calls when debate is requested with two providers. | scripts/brainstorm-round.mjs |
| `REQ-correctness-41732e80` | Ground truth excludes dismissed findings with auto_dismissed, needs_triage, or fix-now user actions. | scripts/lib/store/model-ab.mjs |
| `REQ-correctness-41ca6566` | Non-store metrics use the last configured number of outcomes in their existing order. | scripts/meta-assess.mjs |
| `REQ-correctness-41f634a9` | An explicit-only edge is classified as semantic only when its source appears in the root cruise's modules. | scripts/spikes/observed-graph-discovery-spike.mjs |
| `REQ-correctness-42136d2a` | Cohort adjudication overhead includes all recorded attempts and reports unknown spend if any attempt is unpriced. | scripts/lib/store/campaign.mjs |
| `REQ-correctness-4224a497` | Fields using the shared count contract accept only non-negative integers. | scripts/lib/dashboard/schema.mjs |
| `REQ-correctness-422661a4` | Code transcripts remove falsey entries and duplicates from the supplied changedFiles list. | scripts/lib/audit/transcript.mjs |
| `REQ-correctness-424788f5` | When both audit-bound fields and an external ID are valid, the decision key uses the audit-bound fields. | scripts/lib/learning/decision-logger.mjs |
| `REQ-correctness-4266965c` | The swap-eval role schema accepts auditor and adjudicator, but not final_review_shadow. | scripts/lib/model-eval/contracts.mjs |
| `REQ-correctness-4269609e` | Name-status parsing records rename and copy destinations as paths and their source paths as renamedFrom. | scripts/lib/audit/file-coverage.mjs |
| `REQ-correctness-42892d59` | Unexpected overlap excludes ancestor-descendant pairs and pairs where either node permits overlap. | scripts/lib/visual/layout-physics.mjs |
| `REQ-correctness-43001f3f` | The visual configuration digest incorporates both the contract digest and the adapter version. | scripts/lib/visual/schema.mjs |
| `REQ-correctness-431a931d` | Fallback duplication matches require overlap of at least 0.85 and at least 25 tokens on each side. | scripts/lib/audit/duplication-report.mjs |
| `REQ-correctness-431cf5dc` | Matched aggregation selects the largest cohort, breaks ties by ascending cohort name, and reports excluded cohorts and row counts. | scripts/lib/bakeoff/summary.mjs |
| `REQ-correctness-435104b9` | A skill entry point's related skill is the most frequent referring skill, with alphabetical tie-breaking. | scripts/lib/dashboard/collect-cli.mjs |
| `REQ-correctness-4351786d` | An unreadable or invalid explicitly supplied linter configuration causes exit code 3. | scripts/claudemd-lint.mjs |
| `REQ-correctness-43a3d5b0` | A base-side claim for an added file or a head-side claim for a deleted file is classified as contradicted. | scripts/lib/audit/diff-path-map.mjs |
| `REQ-correctness-43c35716` | Reasoning-token fields are not charged separately from output tokens in cost calculations. | scripts/lib/model-pricing.mjs |
| `REQ-correctness-44599ff0` | An arm is eligible only when it is not underpowered, its false rate is at most 0.33, and its noise rate is at most 0.5. | scripts/lib/solo-control/scoring.mjs |
| `REQ-correctness-44807e85` | An enabled non-alternate stylesheet link without an applied sheet makes the settle barrier fail. | scripts/lib/visual/extract.mjs |
| `REQ-correctness-44e8670e` | scoreDefectLocalization must compute correct as a maximum-cardinality one-to-one matching of eligible candidate-rubric edges, so the match count is invariant under permutation of either input array. | scripts/lib/model-eval/deterministic-scorer.mjs |
| `REQ-correctness-4579b2f3` | The trust-safety purpose is marked at-risk when its attributed HIGH count or refused-secret count is positive. | scripts/lib/dashboard/collect-telemetry.mjs |
| `REQ-correctness-45a3ae56` | Without an explicit root override, the Phase 14 decision document is resolved relative to the summary module rather than the working directory. | scripts/lib/audit/tiered-shadow-summary.mjs |
| `REQ-correctness-45a3d3c0` | Supersession rejects self-references and requires both topics to exist in the local authoritative ledger view. | scripts/lib/debt-ledger.mjs |
| `REQ-correctness-45a8d610` | Every local registry entry must have truthy name, alias, and path fields or loading fails. | scripts/lib/consumer-repos.mjs |
| `REQ-correctness-45b18085` | A superseded cohort derives the SUPERSEDED state even when it has also been declared inconclusive. | scripts/lib/campaign/verdict.mjs |
| `REQ-correctness-460d37a7` | The Mermaid linter reports an error when a recognized graph or flowchart edge uses a declared subgraph ID as an endpoint. | scripts/lint-plan-mermaid.mjs |
| `REQ-correctness-46299be9` | Dismissed cloud adjudication events default a missing dismiss reason class to unclassified. | scripts/lib/outcome-sync.mjs |
| `REQ-correctness-46323209` | Color coverage counts eligible controls separately from those with origin evidence on an audited property. | scripts/lib/visual/unadapted-color.mjs |
| `REQ-correctness-46cbd81e` | Status lint does not flag a plan solely because its valid status is terminal. | scripts/check-plan-status.mjs |
| `REQ-correctness-46f5edcb` | Session loading rejects V2 records whose non-null session ID differs from the requested session. | scripts/lib/brainstorm/session-store.mjs |
| `REQ-correctness-470ec5d8` | Finding references may be deduplicated by fingerprint only within an individual terminal observation, so each terminal observation contributes an independent set of scoring rows. | scripts/lib/model-eval/finalize-shadow-eval.mjs |
| `REQ-correctness-4775dd9a` | A required discovery generator failure preserves the discovery generator outcomes when invoking failure handling. | scripts/lib/audit/tiered-pipeline.mjs |
| `REQ-correctness-47d1d2b5` | The incumbent must match exactly one scored arm by exact model identity or the shared family-ambiguity predicate. | scripts/lib/comparison/arms.mjs |
| `REQ-correctness-4806adca` | Expected exporter enumeration rejects duplicate telemetry aliases. | scripts/lib/consumer-repos.mjs |
| `REQ-correctness-4859e850` | The harvester CLI does not output or write a report whose outcomes fail reconciliation with the selected commits. | scripts/defect-harvest.mjs |
| `REQ-correctness-488bd3f6` | Gemini schema conversion removes unsupported schema keywords recursively without removing identically named fields from properties maps. | scripts/lib/schemas.mjs |
| `REQ-correctness-48cadee9` | A pass-selection decision for a run with zero findings resolves to low-yield with reward zero. | scripts/learning/backfill-outcomes.mjs |
| `REQ-correctness-48dbf119` | The git changed-line search escapes regex metacharacters in the topic before passing it to -G. | scripts/explain-history.mjs |
| `REQ-correctness-48dffb9d` | The architecture-map renderer reports the UTF-8 byte length of its returned Markdown. | scripts/lib/arch-render.mjs |
| `REQ-correctness-490b65a1` | A judge session is conformant only after two successful passes. | scripts/lib/arm-eval/judge.mjs |
| `REQ-correctness-491ad242` | Migration ledger hashes are SHA-256 hashes of file bytes with CRLF folded to LF. | scripts/setup-postgres.mjs |
| `REQ-correctness-4948bcff` | When cloud storage is enabled, a priced adjudication attempt requires a finite numeric cost. | scripts/lib/store/campaign.mjs |
| `REQ-correctness-49888a13` | The perceivability predicate embedded in the click-test DOM scanner must remain statement-equivalent to the canonical PERCEIVABLE_SOURCE after line-ending and whitespace normalization. | scripts/lib/browser/perceivable.mjs |
| `REQ-correctness-49a360cc` | Postgres normalization uses transient message matching only when no error code was selected from the cause chain. | scripts/lib/db/errors.mjs |
| `REQ-correctness-49d79834` | SDK client creation fails when no effective API credential is available. | scripts/lib/anthropic-client.mjs |
| `REQ-correctness-49dc30c7` | A matched P0 persona finding is classified as severity_understated when its audit finding has LOW or MEDIUM severity. | scripts/lib/persona/audit-correlator.mjs |
| `REQ-correctness-49f4be83` | Recognized citation pins outside 7–40 lowercase hexadecimal characters are reported as malformed with reason bad-revision. | scripts/lib/doc-citations.mjs |
| `REQ-correctness-4a3a1b1c` | A check reports attention if any step exits nonzero, fails to launch, or is killed by a signal. | scripts/maintenance-checks.mjs |
| `REQ-correctness-4a60ffcc` | The OpenAI client factory rejects purposes other than gpt, embed, and foundry-claude. | scripts/lib/openai-client.mjs |
| `REQ-correctness-4a61f7e0` | Equivalence is reported only when both the explicit-file and root cruises succeed. | scripts/spikes/observed-graph-discovery-spike.mjs |
| `REQ-correctness-4a83b04d` | Attributed candidates are filtered when the proposed introducer is not an ancestor of the fix or cannot be resolved. | scripts/defect-harvest.mjs |
| `REQ-correctness-4a8d2fe2` | Each comparison role's controls schema rejects unknown fields, including fields belonging only to another role. | scripts/lib/comparison/controls.mjs |
| `REQ-correctness-4ac6f9a0` | Recall is the fraction of resolved positive probes with an expected or alternate symbol among their returned records. | scripts/lib/arch-memory/calibrate.mjs |
| `REQ-correctness-4b213ee5` | The Azure Claude model is taken from the configured deployment rather than passed through model resolution. | scripts/brainstorm-round.mjs |
| `REQ-correctness-4b6167b1` | Security-strategy incident blocks without an ID or description, and duplicate incident IDs, must be excluded from parsed incidents and produce a corresponding warning. | scripts/security-memory/parse-strategy.mjs |
| `REQ-correctness-4b80abaa` | An unmapped top-border color is reported only when the first theme's top border has a visible style and positive finite width. | scripts/lib/visual/theme-parity.mjs |
| `REQ-correctness-4b867523` | Every replicate must match a scored arm's model exactly or through the shared family-ambiguity predicate. | scripts/lib/comparison/arms.mjs |
| `REQ-correctness-4b87ecf2` | Incremental coverage uses the recorded unit key, falling back to the commit SHA for legacy entries. | scripts/solo-control-audit.mjs |
| `REQ-correctness-4b993d6a` | A pattern with a language guard is evaluated only when that guard matches the supplied file path. | scripts/lib/quickfix-patterns.mjs |
| `REQ-correctness-4ba363c9` | When both save-mode topic and insight are read from stdin, they must be separated by a newline-delimited ---END-TOPIC--- marker. | scripts/brainstorm-round.mjs |
| `REQ-correctness-4ba646c8` | The brainstorm envelope is validated against the write schema before it is emitted or written to --out. | scripts/brainstorm-round.mjs |
| `REQ-correctness-4c0b30b7` | Agent and human verdict writers reject unsupported outcomes and incoherent method-outcome pairs before checking cloud availability. | scripts/lib/store/campaign.mjs |
| `REQ-correctness-4c65fdda` | The workflow cadence check requires GITHUB_TOKEN and invokes the doctor in strict mode. | scripts/maintenance-checks.mjs |
| `REQ-correctness-4c72c84a` | Only fixed and verified remediation states count as fixed in final-review classification. | scripts/lib/final-review-credit.mjs |
| `REQ-correctness-4cc881e5` | Flattening drops provenance labels and returns locale-sorted string targets for each retained source. | scripts/lib/observed-deps.mjs |
| `REQ-correctness-4ce3542c` | Description extraction strips two leading spaces from each block line and removes trailing newlines without removing trailing spaces. | scripts/lib/skill-description-lint.mjs |
| `REQ-correctness-4d33b854` | Triage uses a canonical repository root when realpath resolution succeeds. | scripts/security-triage.mjs |
| `REQ-correctness-4d486c8f` | An empty initial brainstorm take makes the combination non-conformant without running synthesis. | scripts/lib/arm-eval/producers/brainstorm.mjs |
| `REQ-correctness-4dbe1408` | Migration directory resolution uses the current installation layout and does not fall back to the other layout's directory. | scripts/lib/db/schema-realization.mjs |
| `REQ-correctness-4dd0698d` | Worksheet attempt resolution returns the highest recorded attempt for the row, or zero if none exists. | scripts/lib/store/campaign.mjs |
| `REQ-correctness-4e038cef` | An eligible snapshot is marked identityVerified false if any contributing revision is unverified. | scripts/lib/campaign/promote.mjs |
| `REQ-correctness-4e08f48a` | Campaign progress metrics are computed from entries whose campaignId matches the resolved scope. | scripts/lib/bakeoff/progress.mjs |
| `REQ-correctness-4e18e25f` | A control arm must not match the incumbent model exactly or through the shared family-ambiguity predicate. | scripts/lib/comparison/arms.mjs |
| `REQ-correctness-4e971921` | The read-only migration check reports behind only when bundled filenames are definitely absent from the applied ledger. | scripts/lib/db/schema-realization.mjs |
| `REQ-correctness-4ece206f` | Declared provider-forwardable auditor dials are marked unapplied on tier-a-b and follow provider-reported support on tier-c. | scripts/lib/comparison/controls.mjs |
| `REQ-correctness-4ece9b80` | Sink-window masking starts at line 1 and ends at the sink window's final line. | scripts/lib/security/predicates.mjs |
| `REQ-correctness-4ed4e748` | A failing run reports failed files as unknown when the guard report cannot identify all of them within the repository root. | scripts/run-tests.mjs |
| `REQ-correctness-4ef5ea11` | A plan is conformant only if it is nonblank, exceeds 200 characters and has a parseable intent block. | scripts/lib/arm-eval/producers/plan.mjs |
| `REQ-correctness-4f124720` | Each shipped-merges subject has a sha7 of 4 to 64 lowercase hexadecimal characters. | scripts/lib/dashboard/schema.mjs |
| `REQ-correctness-4f1b7629` | Diff-path IDs are sequential zero-padded ordinals assigned in input section order. | scripts/lib/audit/diff-path-map.mjs |
| `REQ-correctness-4f50ee5b` | When domain rules exist, the architecture roster is the sorted union of rule target domains and string-valued codeless domains. | scripts/lib/dashboard/collect-reference.mjs |
| `REQ-correctness-4f6bb290` | Spend projection includes recorded superseded attempts as well as the current attempt for each present declared arm. | scripts/lib/bakeoff/summary.mjs |
| `REQ-correctness-4febc227` | Median calculation excludes null, undefined, empty strings and non-finite numeric conversions while retaining measured zeroes. | scripts/cache-hitrate-check.mjs |
| `REQ-correctness-4ffacf73` | Different stacking layers do not produce unexpected-overlap findings unless the tile-text exception applies. | scripts/lib/visual/layout-physics.mjs |
| `REQ-correctness-5026270e` | Bare module specifiers are classified as external rather than resolved against repository files. | scripts/lib/module-graph.mjs |
| `REQ-correctness-5028a2cc` | A policy-exception deferral requires an approver and a policy reference. | scripts/debt-auto-capture.mjs |
| `REQ-correctness-508e0367` | An importer-fetch failure passes a null importer map to the renderer to avoid false importer labels. | scripts/symbol-index/render-mermaid.mjs |
| `REQ-correctness-509d12fb` | Git inventory combines tracked and untracked unignored paths and excludes paths reported deleted from the working tree. | scripts/lib/repo-inventory.mjs |
| `REQ-correctness-509d9854` | Infrastructure scope reports flag as its admission source when both the flag and source-repository condition hold. | scripts/lib/audit-scope.mjs |
| `REQ-correctness-50a084ac` | Surfaced-event match counts are summed per topic, with a missing or null matchCount contributing one. | scripts/lib/debt-events.mjs |
| `REQ-correctness-51097a71` | A cited-source excerpt is marked truncated when its line or character budget omits content. | scripts/lib/campaign/cited-source.mjs |
| `REQ-correctness-516024a1` | Raw extraction items with assertions shorter than 8 or longer than 500 characters fail item validation. | scripts/lib/requirements/schema.mjs |
| `REQ-correctness-516b6f55` | Dashboard rendering validates the input for the requested page kind before building sections. | scripts/lib/dashboard/render.mjs |
| `REQ-correctness-51c7301a` | A topic's occurrences equal the number of distinct run IDs in its surfaced events since its latest resolution. | scripts/lib/debt-events.mjs |
| `REQ-correctness-52214ac6` | Report bodies must be nonblank and no more than 65536 UTF-8 bytes. | scripts/lib/upstream/commands.mjs |
| `REQ-correctness-525d8b60` | A resolved pragma retains its reason, file-and-symbol target, and file-and-line source. | scripts/lib/duplicate-justification-pragma.mjs |
| `REQ-correctness-5274fa65` | Source-repository candidates qualify only if scripts/sync-to-repos.mjs exists beneath them. | scripts/lib/shared-cloud-config.mjs |
| `REQ-correctness-5279ec66` | A failed snapshot symbol count is reported as unknown rather than zero in drift and duplicates reports. | scripts/symbol-index/drift.mjs, scripts/symbol-index/duplicates.mjs |
| `REQ-correctness-52aa1573` | Live finding assembly does not mutate the supplied per-state nodes when assigning default scope. | scripts/lib/visual/findings.mjs |
| `REQ-correctness-52c9063c` | The database query must select only runs at or after the cutoff with at least two rounds and a non-null hit rate. | scripts/cache-hitrate-check.mjs |
| `REQ-correctness-52cec405` | A triage write is rejected when no round can be determined from the flag, result, or filename. | scripts/write-ledger-entries.mjs |
| `REQ-correctness-52de2313` | A pinned Playwright install uses an exact version and is verified against installed Playwright peer versions afterward. | scripts/lib/install/deps.mjs |
| `REQ-correctness-5326163a` | Debate results accept the same provider states as ordinary provider results, including blocked and truncated. | scripts/lib/brainstorm/schemas.mjs |
| `REQ-correctness-53847039` | Reroll detection uses nonempty shadow request IDs when available and otherwise uses both request fingerprints and request identities. | scripts/lib/bakeoff/summary.mjs |
| `REQ-correctness-53ca1eb5` | Invalid neighbourhood query arguments fail with BAD_INPUT before repository lookup. | scripts/lib/neighbourhood-query.mjs |
| `REQ-correctness-54029b8c` | The orphan detector receives an ANALYZED_PARTIAL scope when the derived architecture state is ANALYZED_PARTIAL. | scripts/lib/audit/orphan-pass.mjs |
| `REQ-correctness-544fc800` | A collapsed scoring cluster uses the best member label in the order proven, actionable, plausible, false. | scripts/lib/solo-control/scoring.mjs |
| `REQ-correctness-546f730d` | Discovery response ingestion clamps JSON-schema limits before validating the findings schema. | scripts/model-eval-discovery.mjs |
| `REQ-correctness-546fc77b` | An import graph is fresh only when its walk-start commit equals the requested HEAD and its populated flag is true. | scripts/lib/store/arch/imports.mjs |
| `REQ-correctness-5497d6cd` | Friction logging rejects a missing or whitespace-only message before attempting storage. | scripts/friction-log.mjs |
| `REQ-correctness-54c35c9e` | The language context stores repository file paths after normalization. | scripts/lib/language-profiles.mjs |
| `REQ-correctness-550bc8bb` | A local false-positive pattern takes precedence over a cloud pattern with the same persisted key. | scripts/lib/suppression-policy.mjs |
| `REQ-correctness-559189c8` | The brainstorm OpenAI adapter creates its client using the audit Azure configuration and the gpt purpose. | scripts/lib/brainstorm/openai-adapter.mjs |
| `REQ-correctness-559dbf3d` | Finding severity is restricted to HIGH, MEDIUM or LOW. | scripts/lib/schemas.mjs |
| `REQ-correctness-55cf10c0` | Merged architecture violations include violations from every successful stack adapter. | scripts/lib/arch-intent/adapter-contract.mjs |
| `REQ-correctness-55d81745` | SARIF ingestion rejects documents whose version is not 2.1.0. | scripts/lib/security/sarif.mjs |
| `REQ-correctness-560457d4` | When present, mcpManagedServers must be nonempty, sorted, unique, and contain only nonempty strings. | scripts/lib/sync-manifest.mjs |
| `REQ-correctness-563ff1c9` | Successful auditor attempts report untracked usage as null rather than zero-valued usage. | scripts/lib/model-eval/executors.mjs |
| `REQ-correctness-56553039` | A requested explicit spec with no test results receives a summary and is not marked passed. | scripts/ux-lock-run.mjs |
| `REQ-correctness-56875f87` | An empty local DSN counts as naming a DSN when selecting the database-group layer. | scripts/lib/shared-cloud-config.mjs |
| `REQ-correctness-576d1121` | A poison run fails the pill if it errors, has no exit status, or exits zero. | scripts/check-gate-poison-pills.mjs |
| `REQ-correctness-578aad7c` | Every finding returned by the quickfix pass is marked is_quick_fix true before finalization. | scripts/lib/audit/legacy-production-audit.mjs |
| `REQ-correctness-57a23cbb` | A touched target alone does not exclude a copy-forward edge. | scripts/lib/store/arch/_shared.mjs |
| `REQ-correctness-57a3e42a` | Missing migrations are determined by bundled SQL filename set difference, not by migration counts. | scripts/lib/db/schema-realization.mjs |
| `REQ-correctness-57a8d11b` | A neighbourhood query with an active snapshot but no active embedding model or dimension fails with EMBEDDING_MISMATCH. | scripts/lib/neighbourhood-query.mjs |
| `REQ-correctness-580bee4e` | Offline adjudication rejects adjudications bound to a different report run ID. | scripts/model-eval-auditor.mjs |
| `REQ-correctness-5841269e` | The per-run finding overlap rate is overlapCount divided by legacyFindingCount plus onlyTieredCount when that denominator is positive. | scripts/lib/audit/tiered-shadow-summary.mjs |
| `REQ-correctness-5893f7ab` | Postgres unique violations normalize to non-retryable integrity errors rather than unconditional safe-to-ignore outcomes. | scripts/lib/db/errors.mjs |
| `REQ-correctness-58b43ad8` | A null file restriction means an unrestricted extraction; an empty array produces an empty restriction manifest. | scripts/symbol-index/refresh-subprocess.mjs |
| `REQ-correctness-58bbaa3f` | CLI calls reject parameters that receive a failing faithfulness verdict before launching a subprocess. | scripts/lib/anthropic-client.mjs |
| `REQ-correctness-58c33181` | React Router destination discovery deduplicates entries with the same normalized ID and source file. | scripts/lib/nav/adapters/react-router.mjs |
| `REQ-correctness-58d785e9` | Skill shadow detection must compare target surfaces against the intended bundle names, including in dry runs. | scripts/sync-to-repos.mjs |
| `REQ-correctness-590c8908` | Gap assessments are returned in candidate order, with an unassessed placeholder for each candidate omitted by the provider. | scripts/lib/requirements/gap-challenge.mjs |
| `REQ-correctness-591ae807` | A resolved scope's expectedScope must be a string or null, and its expectedConfigDigest must be a string, null, or undefined. | scripts/lib/bakeoff/scope.mjs |
| `REQ-correctness-592b3698` | When domain rules exist, symbol copy-forward reapplies them to carried file paths. | scripts/symbol-index/refresh.mjs |
| `REQ-correctness-593fc32e` | A paired CLAUDE.md H2 heading outside the configured allowlist produces an error finding. | scripts/check-context-drift.mjs |
| `REQ-correctness-59433d4a` | An unavailable debt source produces an UNVERIFIABLE report rather than an empty-ledger report. | scripts/debt-review.mjs |
| `REQ-correctness-596d2da2` | Evaluation runs can be created only with a non-terminal status. | scripts/lib/store/model-eval.mjs |
| `REQ-correctness-596efed1` | Deprecated model IDs are remapped before logical-tier classification and model description. | scripts/lib/model-resolver.mjs |
| `REQ-correctness-597db180` | A criterion is fixed only when at least one test matches and every matching test is expected to pass and ends passed or expected. | scripts/lib/playwright-runner.mjs |
| `REQ-correctness-597e8591` | The persona migration must copy only columns present in both source rows and the target table, while JSON and JSONB values must be serialized before parameter binding. | scripts/migrations/2026-05-20-persona-test-to-audit-loop.mjs |
| `REQ-correctness-5982ebd8` | Persona and session upserts report a write failure when the database returns no row ID. | scripts/lib/store/persona.mjs |
| `REQ-correctness-59c74e33` | A returned symbol matches a probe when it matches either the expected symbol or an alternate. | scripts/lib/arch-memory/calibrate.mjs |
| `REQ-correctness-59f091ec` | Visual scorecard violation counts include only gate-eligible findings for each surface. | scripts/lib/visual/render.mjs |
| `REQ-correctness-5a48e0b5` | Dashboard output files are written atomically to fixed paths under dashboard/. | scripts/build-dashboard.mjs |
| `REQ-correctness-5a4d8782` | A validation manifest must pass only when every graded high-dismissal and omission-dismissal stratum, and the aggregate graded false-dismissal rate, are at or below their thresholds. | scripts/lib/solo-control/cheap-triager-validate.mjs |
| `REQ-correctness-5a65adf9` | Cloud-config resolution treats an empty process value as present rather than automatically falling back to a file value. | scripts/lib/shared-cloud-config.mjs |
| `REQ-correctness-5a88ae77` | Each navigate journey step must specify exactly one of url or routeKey. | scripts/lib/persona-test/schemas.mjs |
| `REQ-correctness-5aa23359` | A planned marker separated from a citation by a tab or newline alone does not attach to that citation. | scripts/check-docs-refs.mjs |
| `REQ-correctness-5b3ad4fa` | The stale-surface check compares every configured shadowing surface against the same owned skill names. | scripts/check-stale-skill-surface.mjs |
| `REQ-correctness-5b5e1d0a` | A nonempty brainstorm Gemini response with finish reason MAX_TOKENS is labeled truncated and retains its text. | scripts/lib/brainstorm/gemini-adapter.mjs |
| `REQ-correctness-5b6edb57` | An undecided dismissal re-raise identified by findUndecidedReRaises rejects the batch. | scripts/write-ledger-entries.mjs |
| `REQ-correctness-5b70d151` | Structured extraction selects its output schema from the validated role rather than accepting a caller-selected schema. | scripts/lib/model-eval/structured-extractor.mjs |
| `REQ-correctness-5bd55c6c` | Session loading treats only records without a schemaVersion property as legacy V1 records. | scripts/lib/brainstorm/session-store.mjs |
| `REQ-correctness-5bd563dc` | Reduce error categories schema and empty map to parse_error; timeout maps to timeout; truncated maps to budget_exceeded. | scripts/lib/schemas.mjs |
| `REQ-correctness-5c17ea09` | Entry-point discovery treats source files directly under scripts and bin as entry points without blanket-exempting nested files. | scripts/lib/audit/diff-scope-resolver.mjs |
| `REQ-correctness-5c66758a` | The local test container image is pinned by digest. | scripts/db-test-container.mjs |
| `REQ-correctness-5c675234` | An empty importer list is rendered as unknown when the import graph is not populated and as internal when it is populated. | scripts/lib/arch-render.mjs |
| `REQ-correctness-5c718248` | A successful adjudicator arm scores all prepared ground-truth rows and computes an oracle screen verdict. | scripts/lib/model-eval/executors.mjs |
| `REQ-correctness-5c818aa3` | Heartbeat ticks do not overlap, and no further tick is scheduled after the wrapped operation settles. | scripts/symbol-index/refresh.mjs |
| `REQ-correctness-5c877aff` | A citation scan with --require-citations fails when no pinned citations are parsed. | scripts/check-doc-citations.mjs |
| `REQ-correctness-5d5d909b` | Azure OpenAI evaluation routes target the candidate's deployment ID rather than the ambient production deployment. | scripts/lib/model-eval/provider-adapter.mjs |
| `REQ-correctness-5d6c6210` | Each Gemini arm receives the semantic-hash-deduplicated findings from its applicable upstream generation stages. | scripts/lib/audit-shadow.mjs |
| `REQ-correctness-5d790954` | For events tied at the latest timestamp, the reconciliation snapshot prefers reopened over other event types. | scripts/lib/store/debt.mjs |
| `REQ-correctness-5dc3ed1e` | Manifest check mode fails when the target is absent or differs from the complete regenerated serialization. | scripts/build-manifest.mjs |
| `REQ-correctness-5df45468` | Geometry drift is reported only for matched nodes not marked undisplayed in either theme. | scripts/lib/visual/theme-parity.mjs |
| `REQ-correctness-5dffade8` | Coverage passes only when the distinct diff paths exactly equal the resolved required file set. | scripts/plan-file-coverage-check.mjs |
| `REQ-correctness-5e057c94` | Audit infrastructure classification recognizes listed basenames only directly under scripts/ or scripts/lib/. | scripts/lib/audit-scope.mjs |
| `REQ-correctness-5e1e03ff` | The sync check reports SYNCING only when the identified repository has at least one recorded audit run. | scripts/check-sync.mjs |
| `REQ-correctness-5e233b2d` | Triage does not mark evidence stale solely because a scan time or file commit time is unavailable. | scripts/security-triage.mjs |
| `REQ-correctness-5e4a9199` | canonicalizeEol replaces each CRLF byte pair with LF and leaves all other bytes unchanged. | scripts/lib/file-io.mjs |
| `REQ-correctness-5e5ab857` | Layout physics ignores nodes marked undisplayed and nodes without rectangles. | scripts/lib/visual/layout-physics.mjs |
| `REQ-correctness-5e5d6079` | Pragma resolution considers only candidates with a definition ID in the pragma's own file. | scripts/lib/duplicate-justification-pragma.mjs |
| `REQ-correctness-5e6b9180` | Color normalization maps transparent to 0,0,0,0 and returns null for unrecognized color formats. | scripts/lib/visual/tokens.mjs |
| `REQ-correctness-5e70fcd7` | Whitespace normalization converts nullish inputs to an empty string and collapses whitespace runs in other string-coercible inputs. | scripts/lib/text-normalize.mjs |
| `REQ-correctness-5e8a338d` | An accepted-permanent deferral requires an approver and approval timestamp. | scripts/debt-auto-capture.mjs |
| `REQ-correctness-5e954864` | A valid judge pass supplies an integer score from 1 through 5 for every scorable dimension of every output. | scripts/lib/arm-eval/judge.mjs |
| `REQ-correctness-5eb0ea76` | Discovery scope applies map budgets after sensitive sections have been filtered out. | scripts/lib/audit/discovery-diff-scope.mjs |
| `REQ-correctness-5ed2ee0a` | A report with at least one successful stack and at least one error derives the ANALYZED_PARTIAL state. | scripts/lib/arch-intent/adapter-contract.mjs |
| `REQ-correctness-5ed7e4c0` | Pragma parsing accepts comment markers //, #, /* and <!-- only after optional leading whitespace. | scripts/lib/duplicate-justification-pragma.mjs |
| `REQ-correctness-5f29a27d` | The Docker probe distinguishes persistent timeouts from non-timeout failures and retries only timeouts. | scripts/db-suites-gate.mjs |
| `REQ-correctness-5f40c9ab` | An extraction batch fails when the model response lacks a top-level requirements array. | scripts/lib/requirements/extract.mjs |
| `REQ-correctness-5f47d75a` | A severity bucket with no outcomes has a null acceptance rate and a false measured flag. | scripts/meta-assess.mjs |
| `REQ-correctness-5f68aefd` | Debate results retain the adapter's provider state instead of remapping it to a transport error. | scripts/brainstorm-round.mjs |
| `REQ-correctness-5f6e80a6` | A null auditedBranch denotes detached evidence, while an absent auditedBranch is rejected as pre-bundle evidence. | scripts/lib/worktree-identity.mjs |
| `REQ-correctness-5faad983` | Citation extraction does not treat a cross-repository path or a suffix of a longer path word as a local citation. | scripts/check-docs-refs.mjs |
| `REQ-correctness-5faf5aca` | Symbol listing, symbol counting, and layering-violation listing reject missing repository or refresh IDs before checking cloud availability. | scripts/lib/store/arch/symbols.mjs |
| `REQ-correctness-5fb2d182` | Section locus keys are lowercased, deduplicated and prefixed with section:. | scripts/lib/finding-match.mjs |
| `REQ-correctness-5fcbcf84` | Domain tagging must normalize path separators, match complete paths rather than partial paths, and return the first matching valid rule's domain. | scripts/lib/symbol-index/domain-tagger.mjs |
| `REQ-correctness-60002f86` | countLinesOrNull returns null when a file reports zero size but the zero-size probe reads content. | scripts/lib/file-io.mjs |
| `REQ-correctness-6000732e` | Source and destination files differing only in line endings are treated as unchanged. | scripts/regenerate-skill-copies.mjs |
| `REQ-correctness-60197c2f` | Legacy reuse and extend outcomes inspect the candidate directory's git history over the 30 minutes after the decision. | scripts/learning/backfill-outcomes.mjs |
| `REQ-correctness-60242d25` | A non-null metadata convergence round takes precedence over the separate convergence lookup. | scripts/lib/dashboard/collect-audit-run.mjs |
| `REQ-correctness-6024b81b` | Splitting an oversized file preserves its body exactly when its parts are joined with newline separators. | scripts/lib/requirements/extract.mjs |
| `REQ-correctness-60297eae` | Execution metadata accepts a nonnegative integer ledgerInvalidEntryCount when present. | scripts/lib/schemas.mjs |
| `REQ-correctness-603a25fb` | Mermaid node IDs include a 16-hex-character SHA-256 prefix derived from the full identity key. | scripts/lib/arch-render.mjs |
| `REQ-correctness-608d54b2` | Cost breakdowns accept only generation, extraction, and judge phase keys, and may omit phases with no events. | scripts/lib/model-eval/cost.mjs |
| `REQ-correctness-60b34bd8` | Batched embedding writes retain the last input row for each constructed conflict key. | scripts/lib/store/arch/symbols.mjs |
| `REQ-correctness-60bd1364` | A suppressed or context-rejected multiline candidate does not prevent later candidates of the same pattern from matching. | scripts/lib/quickfix-patterns.mjs |
| `REQ-correctness-6114b441` | Activation-derived captures add placement evidence without contributing to the declared-container presence probe. | scripts/lib/nav/verify.mjs |
| `REQ-correctness-617c49dc` | Gate 2C exempts private runtime entries only when the consumer has a private runtime. | scripts/lib/sync-isolation-verify.mjs |
| `REQ-correctness-618332a2` | An unreadable directory in the filesystem inventory produces a warning and marks the inventory incomplete. | scripts/lib/repo-inventory.mjs |
| `REQ-correctness-619e33cd` | Coverage counts cruisable inventory files present in the baseline graph as covered and the remaining inventory files as missed. | scripts/spikes/observed-graph-discovery-spike.mjs |
| `REQ-correctness-61bde94f` | Non-aliased shadowing names absent from the supplied ownership set are classified as orphans rather than shadowed. | scripts/lib/skill-surface-identity.mjs |
| `REQ-correctness-61ff63eb` | Visual findings with the same class, surface, node, device, theme and property are deduplicated, keeping the first. | scripts/lib/visual/findings.mjs |
| `REQ-correctness-620edb5a` | Container readiness requires a successful host-side Postgres connection before workload execution. | scripts/db-test-container.mjs |
| `REQ-correctness-62419c27` | Report severity must be BLOCKER, HIGH, MEDIUM, or LOW. | scripts/lib/upstream/commands.mjs |
| `REQ-correctness-62642028` | JSONL values are accepted as records only when they are non-null, non-array objects with a boolean legacyOk field. | scripts/lib/audit/tiered-shadow-summary.mjs |
| `REQ-correctness-62edf792` | Tier-A/B recall divides caught known-defect cases by the number of cases, not by generated findings. | scripts/model-eval-auditor.mjs |
| `REQ-correctness-6303c3d2` | Geometry drift is suppressed on a surface whose node-key multiplicities differ between the two captures. | scripts/lib/visual/theme-parity.mjs |
| `REQ-correctness-6316ae60` | Required count fields are validated even when absent; null or undefined optional counts are skipped. | scripts/lib/command-input.mjs |
| `REQ-correctness-6375a097` | Content canonicalization replaces CRLF pairs with LF before returning UTF-8 bytes. | scripts/lib/canonical-hash.mjs |
| `REQ-correctness-63c0f6af` | Plan status tokens match case-insensitively only when followed by an allowed separator or the end of the value. | scripts/lib/plan-status.mjs |
| `REQ-correctness-63cdc3fa` | The OpenRouter factory rejects a missing configured API key before delegating client construction. | scripts/lib/openai-client.mjs |
| `REQ-correctness-6419dfab` | Deployment-not-found and model-not-found signals take precedence over Responses-unsupported signals and are classified as fatal. | scripts/lib/openai-responses-capability.mjs |
| `REQ-correctness-64bc9c68` | Suite mode runs migrations and checks schema parity before running isolated or destructive database suites. | scripts/db-test-container.mjs |
| `REQ-correctness-64f0db6a` | Domains with unknown symbol counts render an unknown indicator rather than a numeric zero or a filled bar. | scripts/lib/dashboard/sections/architecture.mjs |
| `REQ-correctness-6511cad0` | Missing required packages or a missing required environment variable make the dependency check unsuccessful. | scripts/check-deps.mjs |
| `REQ-correctness-655ea064` | The sync check counts bandit arms globally and false-positive patterns for the identified repository. | scripts/check-sync.mjs |
| `REQ-correctness-658f861f` | The display path normalizes to the first extracted file key and preserves the cited case when normalization changes only case. | scripts/lib/finding-match.mjs |
| `REQ-correctness-659d4269` | Duplication review usage includes usage from failed batches as well as successful batches. | scripts/lib/audit/duplication-pass.mjs |
| `REQ-correctness-66184918` | Domain summary cache hits require matching composition hash, prompt version, and generating model identity. | scripts/symbol-index/summarise-domains.mjs |
| `REQ-correctness-6689fc44` | The architecture renderer resolves and validates the minimum-lines floor before initializing the learning store. | scripts/symbol-index/render-mermaid.mjs |
| `REQ-correctness-66910252` | A valid judge pass contains every expected output label exactly once. | scripts/lib/arm-eval/judge.mjs |
| `REQ-correctness-67a628c7` | When only the legacy ledger exists, reads preserve duplicate topic IDs so they remain detectable. | scripts/lib/debt-ledger.mjs |
| `REQ-correctness-67be5aa2` | Drafted navigation layers must include only container selectors evidenced with at least two distinct non-dynamic navigation targets. | scripts/lib/nav/bootstrap-draft.mjs |
| `REQ-correctness-67c98630` | Finalization validates its input before assembling findings. | scripts/lib/audit/run-finalization.mjs |
| `REQ-correctness-67f3f77f` | The discovery producer schema restricts finding path IDs to IDs in the eligible diff-path map. | scripts/model-eval-discovery.mjs |
| `REQ-correctness-6806c447` | Pragma parsing rejects targets whose file or symbol contains an angle bracket or brace. | scripts/lib/duplicate-justification-pragma.mjs |
| `REQ-correctness-6806e183` | Plan status parsing rejects Implemented as ambiguous rather than treating it as active or terminal. | scripts/lib/plan-status.mjs |
| `REQ-correctness-68a2abac` | The round-one accepted-value share is null when total accepted value is zero. | scripts/ledger-decompose.mjs |
| `REQ-correctness-68d5030c` | Adjacency candidate findings are marked mechanical exactly when their rationale is falsy. | scripts/lib/audit/adjacency-report.mjs |
| `REQ-correctness-68ebd279` | The domain map digest is the SHA-256 hex digest of JSON-serialized rule pattern and domain pairs in their original order. | scripts/lib/observed-deps.mjs |
| `REQ-correctness-68f7ad50` | When supplied, the auditor's rounds value must be a positive integer. | scripts/model-eval-auditor.mjs |
| `REQ-correctness-69240679` | Controls-applied evidence omits auditor control fields that were not declared. | scripts/lib/comparison/controls.mjs |
| `REQ-correctness-69284b04` | Dependency repair determines whether attempted packages were restored by re-probing reachability, not by the installer exit status. | scripts/check-deps.mjs |
| `REQ-correctness-69eb7243` | Home needs overflow equals the total number of needs minus the number of displayed rows. | scripts/lib/dashboard/schema.mjs |
| `REQ-correctness-6a0382c6` | A cloud shadow observation read filters by the supplied repo IDs and lookback window. | scripts/lib/store/tiered-shadow.mjs |
| `REQ-correctness-6a2c436d` | Embedding requests use the configured target dimension and the resolved provider request model. | scripts/symbol-index/embed.mjs |
| `REQ-correctness-6a2d5d26` | Coverage outcome and class counts are derived from ledger entries rather than accumulated independently. | scripts/lib/audit/file-coverage.mjs |
| `REQ-correctness-6a67f989` | Neighbourhood banding receives the repository calibration floor and the query normalization mode. | scripts/lib/neighbourhood-query.mjs |
| `REQ-correctness-6a91a67b` | An ineligible event-wiring diff returns SKIPPED_INELIGIBLE without running the detector. | scripts/lib/audit/event-wiring-pass.mjs |
| `REQ-correctness-6abb9bb9` | A debt entry is classified as upstream-owned only when it cites at least one file and every cited file is upstream-owned. | scripts/lib/debt-review-helpers.mjs |
| `REQ-correctness-6b05907c` | Analytics and budget costing charge cache-write tokens at 1.25 times the input rate. | scripts/lib/model-pricing.mjs |
| `REQ-correctness-6b12e3c1` | When present, the audit result's attempted-pass count is a nonnegative integer. | scripts/lib/schemas.mjs |
| `REQ-correctness-6b16e237` | The learning weekly review runs outcome backfill with stats rebuilding before the review step. | scripts/maintenance-checks.mjs |
| `REQ-correctness-6b2f7a10` | An explicit push-range base that does not resolve to a commit must fail rather than fall back to an inferred base. | scripts/lib/push-range.mjs |
| `REQ-correctness-6b6f4da3` | Failure to write the suite-run record does not change the test verdict. | scripts/run-tests.mjs |
| `REQ-correctness-6bb256b6` | Plan extraction deduplicates found entries that resolve to the same repository path. | scripts/lib/plan-paths.mjs |
| `REQ-correctness-6bdd4463` | Generated final-review adjudication and fix commands explicitly use the item's bucket, mapping nullish buckets to primary. | scripts/lib/final-review-credit.mjs |
| `REQ-correctness-6bf31b72` | An extraction with zero eligible files or zero cruised files cannot produce a verified graph verdict. | scripts/lib/symbol-index/graph-verdict.mjs |
| `REQ-correctness-6c162eb2` | Successful LLM assessments retain the deterministic window and metrics rather than model-supplied values. | scripts/meta-assess.mjs |
| `REQ-correctness-6c16cbd8` | The synchronizer applies managed .gitattributes and .gitignore blocks before writing the journal or payload. | scripts/sync-to-repos.mjs |
| `REQ-correctness-6c17b2e1` | Finding counts include only findings that gatesForCount marks as gating, using mechanical diff scope. | scripts/audit-loop.mjs |
| `REQ-correctness-6c2d12fe` | An upsert row spread does not suppress findings for explicitly visible nullable keys or omitted scope columns. | scripts/lib/lint/on-conflict.mjs |
| `REQ-correctness-6c4efc65` | Git inventory is collected from the repository root even when the requested base directory is a subdirectory. | scripts/lib/repo-inventory.mjs |
| `REQ-correctness-6c9628c2` | When a valid input-token count exceeds every tier bound, tiered pricing selects the last tier. | scripts/lib/model-pricing.mjs |
| `REQ-correctness-6ca3f408` | Gate 5 fails when a referenced npm script invokes an isolated tooling path that does not exist. | scripts/lib/sync-isolation-verify.mjs |
| `REQ-correctness-6d27401d` | A bandit pass reward is the arithmetic mean of finding rewards, with missing rewards counted as zero. | scripts/bandit.mjs |
| `REQ-correctness-6d39085b` | Absolute contrast emits no finding for a node explicitly hidden or explicitly marked as having no text. | scripts/lib/visual/theme-parity.mjs |
| `REQ-correctness-6dae0e19` | Ground truth excludes dismissed findings with a sustain event or a semantic re-raise duplicate rationale. | scripts/lib/store/model-ab.mjs |
| `REQ-correctness-6dafa98a` | Baseline generation runs each available detected stack adapter and skips adapters reported as missing. | scripts/arch-intent-bootstrap.mjs |
| `REQ-correctness-6dcd7eeb` | Every usage event records a finite positive FX rate. | scripts/lib/audit/usage-event.mjs |
| `REQ-correctness-6e339d07` | Repeated canonical locator and nonempty engine-field pairs produce a merge error listing their contributing fragment paths. | scripts/build-surfaces-manifest.mjs |
| `REQ-correctness-6eb3da28` | An unattributed edge whose entry point is a declared anchor is attributed to that entry point alone. | scripts/lib/nav/model.mjs |
| `REQ-correctness-6ebcd00b` | The cloud convergence record uses the assembled detector-aware convergence verdict rather than recalculating a finding-only verdict. | scripts/lib/audit/run-persistence.mjs |
| `REQ-correctness-6ec46709` | Friction severity defaults to note and accepts only note, annoyance, or blocker. | scripts/friction-log.mjs |
| `REQ-correctness-6ecec1f6` | Run cost uses per-request pricing when available and falls back to aggregate pricing only when per-request pricing is absent. | scripts/lib/audit/finding-assembly.mjs |
| `REQ-correctness-6eded702` | The learning-store barrel does not expose the security module's non-callable _internals object. | scripts/learning-store.mjs |
| `REQ-correctness-6eed8d7f` | The summary envelope counts incomplete and truncated first attempts separately from split retries. | scripts/symbol-index/summarise.mjs |
| `REQ-correctness-6f0e975d` | When a required discovery generator fails in shadow mode, the pipeline must throw TieredUnavailableError and must not invoke the legacy production audit fallback. | scripts/lib/audit/discovery-fallback.mjs |
| `REQ-correctness-6f68a21d` | Duplicate collection IDs must produce merge errors listing the contributing fragment paths. | scripts/build-surfaces-manifest.mjs |
| `REQ-correctness-6f892527` | The orphan pass reports SKIPPED_NO_GRAPH when the architecture report or its nonempty JS/TS file graph is absent. | scripts/lib/audit/orphan-pass.mjs |
| `REQ-correctness-6fa96670` | Rendered extension-allowlist descriptions are derived from the extractor's default allowlist. | scripts/lib/arch-render.mjs |
| `REQ-correctness-6fa9d739` | Brainstorm Gemini error classification prioritizes abort failures over HTTP and malformed errors. | scripts/lib/brainstorm/gemini-adapter.mjs |
| `REQ-correctness-6fc6826c` | Canary findings from the quality wave are resolved before finalization and ledger suppression. | scripts/lib/audit/legacy-production-audit.mjs |
| `REQ-correctness-6fe0eb78` | Tier A/B recall counts a case as caught only when a proven or actionable finding matches that case's known-defect ID. | scripts/model-eval-auditor.mjs |
| `REQ-correctness-6fe18b0b` | Discovery evaluation records malformed and contradicted prepared findings as separate counts. | scripts/model-eval-discovery.mjs |
| `REQ-correctness-6ff771aa` | A theme application that returns false excludes the device-theme state from perState and records it in missingStates. | scripts/lib/visual/extract.mjs |
| `REQ-correctness-6ffcb662` | Vector serialization rejects empty arrays and vectors containing non-finite values. | scripts/lib/semantic-suppression.mjs |
| `REQ-correctness-70131743` | C# import resolution returns no path dependencies rather than guessing from namespaces. | scripts/lib/language-profiles.mjs |
| `REQ-correctness-7022d216` | scoreBinaryClassification must return null rather than a zero-valued derived rate when its denominator is zero, including for precision, recall, F1, accuracy, and false-positive rate. | scripts/lib/model-eval/deterministic-scorer.mjs |
| `REQ-correctness-703217ce` | The shared path resolver uses lstat to check lexical-path existence before resolving or classifying the target. | scripts/lib/path-validation.mjs |
| `REQ-correctness-703fae0a` | DOM stabilisation succeeds only after two consecutive claim signatures match. | scripts/lib/ux-lock/capture.mjs |
| `REQ-correctness-707cf9de` | Resolution trails exclude ledger entries with no adjudication outcome or a pending outcome. | scripts/lib/audit/transcript.mjs |
| `REQ-correctness-70ae6cbf` | An entry whose campaign scope cannot be resolved is not considered complete. | scripts/bakeoff-collect.mjs |
| `REQ-correctness-70bf6252` | Severity-weighted precision includes plausible and false cluster severity weights in its denominator. | scripts/lib/solo-control/scoring.mjs |
| `REQ-correctness-70cdf661` | Azure GPT and embedding clients use the SDK's AzureOpenAI client with the purpose-specific deployment and API version. | scripts/lib/openai-client.mjs |
| `REQ-correctness-7107979c` | Duplication coverage is marked unmeasured when gaps or omitted probes, pairs or strong matches are recorded. | scripts/lib/audit/duplication-detector.mjs |
| `REQ-correctness-7123558f` | Mermaid symbol IDs use the record ID when present and otherwise use the file path and symbol name separated by NUL. | scripts/lib/arch-render.mjs |
| `REQ-correctness-7138ac26` | Summary prompts instruct the model to describe truncated bodies from the portion shown and reserve <no body> for genuinely empty bodies. | scripts/symbol-index/summarise.mjs |
| `REQ-correctness-71468f9d` | The decision winner is selected only from trusted arms with at least 90% of the best trusted value. | scripts/lib/solo-control/scoring.mjs |
| `REQ-correctness-7151ff96` | Renamed and copied evidence anchors require nonempty oldFile and newFile values. | scripts/lib/schemas.mjs |
| `REQ-correctness-71995e63` | Writer registration rejects a non-function rowKey or non-boolean telemetry flag when supplied. | scripts/lib/durable-write.mjs |
| `REQ-correctness-71caefe1` | A run created with pending_shadow status must have the adjudicator role. | scripts/lib/store/model-eval.mjs |
| `REQ-correctness-71cd9c29` | A render has no file bodies when its full and truncated file lists are both empty, regardless of footer text. | scripts/lib/audit-scope.mjs |
| `REQ-correctness-7200f56f` | Audit-store writer registration marks itself complete only after all registrations succeed. | scripts/lib/audit-store-writers.mjs |
| `REQ-correctness-7259b873` | A failed sync subprocess stops refresh before consumer status is displayed and returns a nonzero exit. | scripts/sync-refresh.mjs |
| `REQ-correctness-72a9e569` | Repeating a managed gitignore update with the same patterns returns noop when the resulting content is unchanged. | scripts/lib/sync-gitignore.mjs |
| `REQ-correctness-72b05d03` | Bundle-generated stores and files under a .husky/_ directory are classified as non-code before filename or extension rules. | scripts/lib/file-taxonomy.mjs |
| `REQ-correctness-72b727f0` | Fallback exclusions are counted separately over all comparisons with tieredRunStatus equal to fallback_legacy. | scripts/lib/audit/tiered-shadow-summary.mjs |
| `REQ-correctness-72d092c0` | Breadcrumb append rejects records without a nonempty string memory_name. | scripts/lib/friction/breadcrumb.mjs |
| `REQ-correctness-73164586` | The freshness check rejects live catalogs with unknown provider keys or provider entries that are not arrays of nonempty strings. | scripts/check-model-freshness.mjs |
| `REQ-correctness-741182ce` | A color is not reported as an unmapped token if its provenance uses a token in either theme. | scripts/lib/visual/theme-parity.mjs |
| `REQ-correctness-74480e00` | Only dismissed ledger entries become ledger exclusions. | scripts/lib/suppression-policy.mjs |
| `REQ-correctness-7450a5a4` | Adjacency unmeasured bounds contain at most one record per bound name. | scripts/lib/audit/adjacency-compose.mjs |
| `REQ-correctness-745f81f5` | Distribution summaries calculate p50 and p90 by linear interpolation over sorted rewards. | scripts/lib/learning/replay.mjs |
| `REQ-correctness-74602b6d` | Effective database ports are canonicalized using decimal parseInt when the result is between 1 and 65535. | scripts/lib/db/client.mjs |
| `REQ-correctness-74632176` | emit sets a nonzero exit code for an ok:false object unless softFail is explicitly enabled. | scripts/lib/cli-io.mjs |
| `REQ-correctness-7499a3c0` | The final result records infrastructure admission as true only when allowInfraScope is exactly true. | scripts/lib/audit/run-finalization.mjs |
| `REQ-correctness-74c8258f` | A null duplication scope includes all diff paths, while an empty scope includes none. | scripts/lib/audit/duplication-pass.mjs |
| `REQ-correctness-74feb93b` | The isolation inventory check fails if any consumer inventory path changes after source-to-destination-to-source mapping. | scripts/check-isolation-inventory.mjs |
| `REQ-correctness-7502d8e6` | Security statistics are queried using the canonical repository row resolved from the current repository UUID. | scripts/lib/dashboard/collect-telemetry.mjs |
| `REQ-correctness-750ab4c3` | Plan-run completion uses an explicit non-null cost estimate before deriving one from usage. | scripts/lib/audit/plan-audit-cloud.mjs |
| `REQ-correctness-7525ecb4` | A failed adjudication spend write produces a warning rather than silently reporting complete overhead. | scripts/campaign.mjs |
| `REQ-correctness-75752957` | An architecture report is clean only if it has no violations, unmapped files, dead intent, or per-stack errors. | scripts/lib/arch-intent/adapter-contract.mjs |
| `REQ-correctness-76759577` | Autofix processes at most one finding per normalized line number in each canonical file group. | scripts/lib/claudemd/autofix.mjs |
| `REQ-correctness-76ae155f` | Azure route configuration rejects unknown fields and duplicate profile-role pairs. | scripts/lib/model-eval/route-catalog.mjs |
| `REQ-correctness-76c3b393` | Verdict severity counts include only findings that count toward the verdict and pass the scope gate. | scripts/lib/audit/finding-assembly.mjs |
| `REQ-correctness-76e03297` | A loader-created environment file pin is rediscovered for the child's working directory rather than treated as an operator pin. | scripts/lib/load-shared-env.mjs |
| `REQ-correctness-773f6324` | Audit effectiveness with no correlation signals is reported as missing-optional rather than as a successful zero-signal measurement. | scripts/lib/dashboard/collect-telemetry.mjs |
| `REQ-correctness-7742f7c5` | EOL pin computation includes the sync receipt even when it is absent from the supplied destination list. | scripts/lib/sync-eol-pins.mjs |
| `REQ-correctness-774d35d2` | In-scope file selection ignores non-string and empty entries and processes each distinct path at most once. | scripts/lib/final-review/scope.mjs |
| `REQ-correctness-7761ef9f` | The orphan pass returns resolver states SKIPPED_NO_BASELINE and SKIPPED_PATCH_ONLY_MODE without running the detector. | scripts/lib/audit/orphan-pass.mjs |
| `REQ-correctness-776349e0` | In EOL pin globs, a single star does not cross directory separators, while a double star can. | scripts/lib/sync-eol-pins.mjs |
| `REQ-correctness-778aef63` | With --no-tests, the effective gate is waived for fresh evidence and not-run otherwise. | scripts/ship-commit.mjs |
| `REQ-correctness-77d2d83f` | A tiered-shadow comparison specifies both eligible-count fields or neither, and each specified count is a nonnegative integer. | scripts/lib/gate-honesty/schema.mjs |
| `REQ-correctness-78093d3c` | Replay propagates decision-read failures rather than reporting them as an empty measured sample. | scripts/lib/learning/replay.mjs |
| `REQ-correctness-78249228` | Changed enforcement-candidate lines in contracted skills are checked for contract disposition when structural checks pass. | scripts/check-gate-contracts.mjs |
| `REQ-correctness-7837f045` | The retrospective findings query includes the total eligible count in each returned row before applying the cap. | scripts/lib/semantic-suppression.mjs |
| `REQ-correctness-78575c0c` | Installer progress does not contaminate check-deps JSON output on stdout. | scripts/check-deps.mjs |
| `REQ-correctness-78800b3b` | A manifest entry whose destination is absent after manifest writing is reported as a target error. | scripts/sync-to-repos.mjs |
| `REQ-correctness-78aab055` | A replay policy module must export a function as default or policy; a callable default takes precedence. | scripts/learning/replay.mjs |
| `REQ-correctness-78abbbb5` | Valid audit evidence is fresh only when its timestamp is strictly later than HEAD's committer timestamp. | scripts/lib/commit-trailers.mjs |
| `REQ-correctness-79180e42` | Coverage denominator size-stat failures are excluded and reported as an optimistic measurement warning. | scripts/symbol-index/extract.mjs |
| `REQ-correctness-7926d672` | getLatestRefreshRun reports a query failure with ok false rather than as a successful empty result. | scripts/lib/store/arch/refresh-runs.mjs |
| `REQ-correctness-793ca602` | Sandbox dependency installation fails if npm cannot spawn, exits nonzero, or leaves no node_modules/.package-lock.json. | scripts/prepush-check.mjs |
| `REQ-correctness-79ddce74` | Usage events with missing usage have null cost, and unpriced models also produce null cost. | scripts/lib/model-eval/cost.mjs |
| `REQ-correctness-79ef7beb` | The OSS client path rejects a missing base URL or API key before constructing a client. | scripts/lib/openai-client.mjs |
| `REQ-correctness-79f794d6` | Discovered solo units use the audited SHA and audited tree together as their resume key. | scripts/solo-control-audit.mjs |
| `REQ-correctness-7a28f741` | Automatic equivalence links accept only semantic-suppress or concern-v1 as their creator. | scripts/lib/store/model-ab.mjs |
| `REQ-correctness-7a48bc01` | Only backtick-quoted names in level-three headings within the first Domains section count as documented domains. | scripts/check-architecture-intent-drift.mjs |
| `REQ-correctness-7a84cc2a` | Symbols unresolved when the retry budget is exhausted remain null with a budget-exhaustion reason. | scripts/symbol-index/summarise.mjs |
| `REQ-correctness-7a9cc8cc` | Normal Knip gating fails for either net-new findings or baseline entries that are no longer present. | scripts/knip-gate.mjs |
| `REQ-correctness-7abe1a4c` | An expect_clean report is marked partial when its budget stops or any case generation fails. | scripts/model-eval-auditor.mjs |
| `REQ-correctness-7ac45f4d` | A memory, agent-context or gated scan requesting non-pin kinds fails when zero gated references are measured. | scripts/check-doc-citations.mjs |
| `REQ-correctness-7b33f293` | A clean duplication report with ineligible changed files has an INELIGIBLE summary rather than a clean summary. | scripts/lib/audit/duplication-pass.mjs |
| `REQ-correctness-7b8cd2bd` | The clone updater runs npm ci when the pull reports changed dependency manifests or npm ls reports an unhealthy dependency tree. | scripts/update-auditloop.mjs |
| `REQ-correctness-7ba78c14` | Adjudicator output requires a true_positive or false_positive verdict and a nonblank rationale of at most 2000 characters. | scripts/lib/model-eval/structured-extractor.mjs |
| `REQ-correctness-7bab51b2` | A nearby-constrained candidate qualifies only if at least one configured token matches its context window. | scripts/lib/quickfix-patterns.mjs |
| `REQ-correctness-7bc2d3f0` | A floor-bearing RPC reports FLOOR_UNSUPPORTED on SQLSTATE 42883 only if its exact schema-qualified signature is absent. | scripts/lib/db/rpc.mjs |
| `REQ-correctness-7bd855c4` | Progress reports incomplete-snapshot spend separately from complete-snapshot spend. | scripts/lib/bakeoff/progress.mjs |
| `REQ-correctness-7c107d78` | Paginated decision reads throw on a failed page rather than returning a partial sample. | scripts/lib/store/learning-decisions.mjs |
| `REQ-correctness-7c3f0346` | Accepted-value totals and breakdowns include only findings whose adjudication outcome is accepted. | scripts/ledger-decompose.mjs |
| `REQ-correctness-7c54290d` | Colons in a pragma filename or reason do not determine the git grep record's line-field boundary. | scripts/lib/duplicate-justification-pragma.mjs |
| `REQ-correctness-7c578642` | A pinned citation whose resolved commit is not an ancestor of HEAD is unresolvable with reason not-ancestor. | scripts/lib/doc-citations.mjs |
| `REQ-correctness-7ce3b419` | Routed findings with locations require canonical paths, repo-relative paths, and path classifications. | scripts/lib/security/sarif.mjs |
| `REQ-correctness-7cff9ffe` | OSS evaluation requests with forwarded dials require a backend that supports the requested parameters. | scripts/lib/model-eval/provider-adapter.mjs |
| `REQ-correctness-7d217f2f` | A processed record is emitted only after a non-Python file is admitted, parsed and classified successfully. | scripts/symbol-index/extract.mjs |
| `REQ-correctness-7d303ce7` | Affected-path ownership is unknown when no manifest with file entries is available. | scripts/lib/upstream/commands.mjs |
| `REQ-correctness-7da5637a` | Candidate route resolution rejects invalid roles and invalid candidate specifications. | scripts/lib/model-eval/route-catalog.mjs |
| `REQ-correctness-7df4401f` | A resolved human-authored pragma takes priority over a path exemption for the same definition. | scripts/symbol-index/refresh.mjs |
| `REQ-correctness-7dfcf46d` | An entry is incomplete unless its contract epoch is e3-scoped-envelope. | scripts/lib/bakeoff/summary.mjs |
| `REQ-correctness-7e0a3435` | Report titles must be nonblank and no longer than 200 characters after trimming. | scripts/lib/upstream/commands.mjs |
| `REQ-correctness-7e8a4c25` | Cohort evidence reports the latest arm-run time as null when there are no included arm runs. | scripts/lib/store/campaign.mjs |
| `REQ-correctness-7ea46bf7` | Successful node_modules link detachment requires observing that the link path no longer exists. | scripts/lib/prepush-sandbox-cleanup.mjs |
| `REQ-correctness-7ecd0c81` | The audit result schema accepts complete, incomplete, fallback_legacy, skipped_no_eligible_files, and failed_invalid_diff_input run statuses. | scripts/lib/schemas.mjs |
| `REQ-correctness-7ed2c73b` | A friction row's source_hash must be the SHA-256 hash of the file content. | scripts/lib/memory-paths.mjs |
| `REQ-correctness-7ed747de` | Fresh evidence is content-verifiable, and stale evidence is content-verifiable only when it has an audited tree. | scripts/lib/commit-trailers.mjs |
| `REQ-correctness-7f580d6f` | Duplicate surface IDs must produce merge errors listing the contributing fragment paths. | scripts/build-surfaces-manifest.mjs |
| `REQ-correctness-7fba7d1c` | Auditor controls require exactly one generation round and a tool policy of 'none'. | scripts/lib/comparison/controls.mjs |
| `REQ-correctness-7fe0c00e` | Refresh mode and prior-snapshot scope are finalized after acquiring the per-repository refresh lock. | scripts/symbol-index/refresh.mjs |
| `REQ-correctness-7ff70beb` | Evidence anchors require a nonempty quote of at most 1000 characters. | scripts/lib/schemas.mjs |
| `REQ-correctness-802dcb51` | Neighbourhood queries require nonempty repoUuid and intentDescription strings. | scripts/lib/symbol-index-contracts.mjs |
| `REQ-correctness-80513438` | Generation serializes its working-directory-sensitive operations and releases the queue even when they fail. | scripts/lib/model-eval/arm-generation.mjs |
| `REQ-correctness-80999ba6` | Manual duplicate adjudication and automatic equivalence writes use the same transaction lock. | scripts/lib/store/model-ab.mjs |
| `REQ-correctness-80beb6e9` | Detector match keys use the file and trimmed matched text rather than a line number. | scripts/lib/audit/detector.mjs |
| `REQ-correctness-80c9864b` | An incremental refresh without an explicit anchor derives it from the prior published run's walk-start commit. | scripts/symbol-index/refresh-mode.mjs |
| `REQ-correctness-80f520cd` | A failed architecture LLM call preserves the ANALYZED_PARTIAL state when the mechanical analysis was partial. | scripts/lib/audit/architecture-pass.mjs |
| `REQ-correctness-80fd6bac` | Missing or nonnumeric finding rounds are reported as unknown rather than counted as round one. | scripts/ledger-decompose.mjs |
| `REQ-correctness-8130dabf` | Persona outcomes are unmeasured if the summary read fails, cloud is explicitly off, or the session ID is absent. | scripts/lib/dashboard/collect-telemetry.mjs |
| `REQ-correctness-8142e6d3` | An orphan finding is left-orphan if its path existed at baseline and born-orphan otherwise. | scripts/lib/audit/orphan-introduced.mjs |
| `REQ-correctness-8180f0cd` | Every test file claimed by an executable gate must contain that gate's ID as text. | scripts/lib/gate-honesty/schema.mjs |
| `REQ-correctness-81d5980f` | A script-level exemption covers a check-chain script only when that script has exactly one terminal command. | scripts/check-gate-poison-pills.mjs |
| `REQ-correctness-82047fcb` | Refresh retention classes are limited to active, rollback, weekly_checkpoint, transient and aborted. | scripts/lib/symbol-index-contracts.mjs |
| `REQ-correctness-82669823` | Left-orphan fingerprints include all normalized removed callers in locale-independent sorted order. | scripts/lib/audit/findings-pipeline.mjs |
| `REQ-correctness-82fa4a78` | A contrast parity delta requires both matched nodes to have hasText explicitly true and neither to be marked undisplayed. | scripts/lib/visual/theme-parity.mjs |
| `REQ-correctness-836c6df7` | Gap reassessment fails before writing the ledger if the assessment count differs from the target count. | scripts/requirements.mjs |
| `REQ-correctness-83d1119b` | Deleted-file hunks must not be attributed to the preceding file in the parsed diff. | scripts/lib/diff-annotation.mjs |
| `REQ-correctness-83eddb32` | Visual divergence age is null when either date is unparseable; otherwise it is whole elapsed days clamped to zero. | scripts/lib/visual/drift.mjs |
| `REQ-correctness-840007f3` | The latest refresh lookup selects the most recently started run for the repository, breaking ties by descending ID. | scripts/lib/store/arch/refresh-runs.mjs |
| `REQ-correctness-843358d3` | A batch ledger entry requires a nonempty topicId and a recognized severity, but not a ruling. | scripts/lib/schemas.mjs |
| `REQ-correctness-844cea31` | Copied coverage retains a failed or timed-out extraction verdict rather than replacing it with a stale verdict. | scripts/lib/store/arch/coverage.mjs |
| `REQ-correctness-84509028` | Observed dependency targets are unique and sorted with localeCompare for each source domain. | scripts/lib/observed-deps.mjs |
| `REQ-correctness-847dab36` | An unreadable persona outcome ledger is displayed as unknown open counts rather than zero open counts. | scripts/lib/dashboard/sections/persona-tests.mjs |
| `REQ-correctness-849a68bf` | Every candidate has at least one provenance entry with a nonempty file name. | scripts/lib/requirements/schema.mjs |
| `REQ-correctness-84a3063d` | Leverage scoring counts each resolved topic ID at most once and ignores IDs absent from the debt index. | scripts/lib/debt-review-helpers.mjs |
| `REQ-correctness-84bb5723` | Automatic equivalence writes resolve the canonical fingerprint to its root and reject a root equal to the duplicate. | scripts/lib/store/model-ab.mjs |
| `REQ-correctness-84bbc5f1` | Non-null verdict metrics must be finite, and recall, falsePositiveRate and f1 must be between zero and one inclusive. | scripts/lib/model-eval/verdict.mjs |
| `REQ-correctness-84c11f8b` | Diff-scope partitioning admits a valid file string exactly when resolveReferenceExtension returns a non-null value. | scripts/lib/diff-scope-admission.mjs |
| `REQ-correctness-84cb2083` | Agent verdicts accept only verified or unverifiable as their method. | scripts/lib/store/campaign.mjs |
| `REQ-correctness-84d89954` | Auditor case selection derives its seed from the corpus version, auditor role, and evaluation tier. | scripts/model-eval-auditor.mjs |
| `REQ-correctness-84e05c0f` | The discovery diff-path map is derived from the run context's diff text before generators run. | scripts/lib/audit/tiered-pipeline.mjs |
| `REQ-correctness-85210901` | The plan coverage checker rejects plans without a recognized Implementation Phases heading or phase bullets. | scripts/plan-file-coverage-check.mjs |
| `REQ-correctness-85808c0c` | Repository identity reconciliation rejects a supplied name whose basename differs from the ambient name. | scripts/lib/repo-scope.mjs |
| `REQ-correctness-859187af` | File-import recording reports the sum of database row counts rather than the number of attempted edges. | scripts/lib/store/arch/imports.mjs |
| `REQ-correctness-85abd6e6` | Project ownership is resolved by searching upward from the file and honoring marker precedence within a directory. | scripts/lib/linter.mjs |
| `REQ-correctness-85af8aca` | Pill copies contain working-tree contents of tracked files, excluding tracked files deleted from the working tree. | scripts/check-gate-poison-pills.mjs |
| `REQ-correctness-85d46814` | Attributed candidates already present in the curated buggy-commit and fix-commit pairs are filtered out. | scripts/defect-harvest.mjs |
| `REQ-correctness-85d5f46d` | Existing audit run IDs are looked up across all campaign arm runs rather than within a single snapshot or arm. | scripts/lib/store/campaign.mjs |
| `REQ-correctness-85f7ed1b` | Stage 1 clamps oversized triage-input strings to schema limits before validating the input. | scripts/lib/audit/stage1-triage.mjs |
| `REQ-correctness-86069993` | Analysis-time rule states that differ only in object key order do not produce a rule_changed event. | scripts/campaign.mjs |
| `REQ-correctness-8693708a` | Audit input loading rejects results without a findings array and ledgers without an entries array, while accepting bare-array ledgers. | scripts/lib/finalize-outcomes.mjs |
| `REQ-correctness-86a8b735` | Sticky issue lookup requests labeled issues in all states and identifies an existing issue by its body marker. | scripts/learning/weekly-review.mjs |
| `REQ-correctness-86b822c8` | A banner marker elsewhere in the file does not by itself suppress insertion at the top. | scripts/lib/sync-banner.mjs |
| `REQ-correctness-86d7a994` | Git-history occurrence counts are used only when the event-derived distinct run count is absent or zero. | scripts/debt-pr-comment.mjs |
| `REQ-correctness-87331225` | An unreadable spill or lost directory makes the spill summary unavailable rather than reporting an empty queue. | scripts/lib/durable-write.mjs |
| `REQ-correctness-87b91ee5` | A message trailer block is recognized only in the last paragraph, and that paragraph cannot comprise the whole message. | scripts/lib/commit-trailers.mjs |
| `REQ-correctness-87d1c66d` | A debt entry upsert reports failure if the affected row count differs from the number of validated rows. | scripts/lib/store/debt.mjs |
| `REQ-correctness-87f654ef` | Auditor promotion cost comparisons select candidate and baseline cost rows by arm ID rather than model reference alone. | scripts/model-eval-auditor.mjs |
| `REQ-correctness-8800783d` | An extraction timeout is recorded as a timed-out coverage assessment using the configured hard timeout. | scripts/symbol-index/refresh.mjs |
| `REQ-correctness-8813b879` | Check-chain extraction must fail when a referenced npm script does not exist. | scripts/check-gate-poison-pills.mjs |
| `REQ-correctness-88663b60` | A gradeable generator fails if any run has stage0Verified less than or equal to zero. | scripts/verify-anchor-contract.mjs |
| `REQ-correctness-88859057` | Removing an environment setting must remove all real assignments of the target key. | scripts/lib/env-setting.mjs |
| `REQ-correctness-88bdc8e3` | Issue listing rejects a supplied cursor missing either createdAt or id when cloud storage is enabled. | scripts/lib/store/upstream-issues.mjs |
| `REQ-correctness-8900d08a` | A confirmed Stage 2 verdict produces confirmed_dismissal when Stage 1 recorded a mechanical or severity-escalated dismissal. | scripts/lib/audit/final-adjudication.mjs |
| `REQ-correctness-8951048c` | The skill candidate diff uses fixed path prefixes and disables external diff and text conversion. | scripts/check-gate-contracts.mjs |
| `REQ-correctness-8991507e` | Transcript generation rejects an invalid explicit audit mode and fails when no mode can be resolved. | scripts/build-audit-transcript.mjs |
| `REQ-correctness-899dbf4b` | Ancestor clipping ignores overhangs of at most one pixel and overhangs spanning the entire node extent. | scripts/lib/visual/layout-physics.mjs |
| `REQ-correctness-89ad9d61` | When a diff audit supplies fork information, requirement freshness is checked against the resolved fork point. | scripts/lib/requirements/context.mjs |
| `REQ-correctness-89ae6e53` | Copied coverage from an extraction that did not fail or time out receives the unknown/stale_measurement verdict. | scripts/lib/store/arch/coverage.mjs |
| `REQ-correctness-89b4571a` | A recognized trailer block contains only trailer lines and whitespace-led continuations of preceding trailers. | scripts/lib/commit-trailers.mjs |
| `REQ-correctness-89b489e1` | Reconciliation and single-reservation release update only ledger entries still in reserved status. | scripts/lib/store/model-ab.mjs |
| `REQ-correctness-89c9bee0` | Every enrolled DB suite must name an existing scanned test file. | scripts/check-db-suite-enrolment.mjs |
| `REQ-correctness-89f16dfc` | Modified-file evidence anchors require nonempty, equal oldFile and newFile values. | scripts/lib/schemas.mjs |
| `REQ-correctness-8a2795d2` | Provider-error cells do not count as conformance attempts in solo runs. | scripts/solo-control-audit.mjs |
| `REQ-correctness-8a3fe7d4` | After a repository insert error, repo UUID resolution re-reads the canonical row and returns it if a concurrent insert succeeded. | scripts/lib/store/repo.mjs |
| `REQ-correctness-8a55a0ff` | Sync rejects a rendered copy if it still contains the canonical self-description. | scripts/sync-shared-audit-refs.mjs |
| `REQ-correctness-8a5f4744` | Occurrence matching searches only the supplied inclusive mapped base-line range, not the whole file. | scripts/lib/vcs.mjs |
| `REQ-correctness-8a6cdb4f` | The provenance resolver considers background shorthand declarations as candidates for background-color. | scripts/lib/visual/provenance-resolver.mjs |
| `REQ-correctness-8aa873eb` | Markdown cell escaping converts pipes to escaped pipes, newlines to spaces, and removes carriage returns. | scripts/lib/arch-render.mjs |
| `REQ-correctness-8ab2a54b` | The backfill stages mappings only from identifiable P0 or P1 findings in the selected repository's sessions. | scripts/lib/store/persona-outcomes-hash-backfill.mjs |
| `REQ-correctness-8ad0621c` | A pragma resolves to the earliest candidate declaration strictly below it and at most five lines away. | scripts/lib/duplicate-justification-pragma.mjs |
| `REQ-correctness-8aeec200` | The dependency-cruiser package is selected by walking upward from the target repository and taking the first installation with a package.json. | scripts/spikes/observed-graph-discovery-spike.mjs |
| `REQ-correctness-8b3dd57a` | Friction notes sort blocker, annoyance, and note severities in that order, with newest first within each severity. | scripts/learning/weekly-review.mjs |
| `REQ-correctness-8bce1ec2` | Gemini flash-lite IDs are classified separately from flash IDs. | scripts/lib/model-resolver.mjs |
| `REQ-correctness-8bdf9dd5` | If dependency-cruiser cannot be found by walking upward from the target repository, loading it fails rather than borrowing the spike repository's installation. | scripts/spikes/observed-graph-discovery-spike.mjs |
| `REQ-correctness-8c6a472f` | Gate-only runs refuse partial-scope pre-gate context unless the artifact records exactly one generation chunk. | scripts/solo-control-audit.mjs |
| `REQ-correctness-8c79ab92` | Test and documentation-example callers do not count as live callers when detecting introduced orphans. | scripts/lib/audit/orphan-introduced.mjs |
| `REQ-correctness-8cc4fa9d` | With allSurfaces enabled, visual changed-scope resolution must include only findings attributed to a declared surface. | scripts/lib/visual/changed-scope.mjs |
| `REQ-correctness-8ccf2f13` | A nonzero CLI process exit is reported as an error rather than normalized as a successful response. | scripts/lib/anthropic-client.mjs |
| `REQ-correctness-8cd991af` | A comparison upsert refuses to resume an existing key when its subject differs, including null versus non-null. | scripts/lib/store/model-eval.mjs |
| `REQ-correctness-8d41e738` | Gemini billed output tokens equal valid candidate tokens plus valid thought tokens when their sum is finite. | scripts/lib/gemini-usage.mjs |
| `REQ-correctness-8d4470ef` | A fragment with invalid JSON causes the manifest build to throw an error identifying the fragment path. | scripts/build-surfaces-manifest.mjs |
| `REQ-correctness-8d44c2ad` | Banner injection preserves a leading UTF-8 BOM before the banner and original content. | scripts/lib/sync-banner.mjs |
| `REQ-correctness-8d8ce810` | Strict skill packaging must return only SKILL.md and Markdown files at most two directory levels deep under references/ or examples/, sorted deterministically by relative path. | scripts/lib/skill-packaging.mjs |
| `REQ-correctness-8d94d1c3` | Neighbourhood embedding cache keys distinguish normalizer ID, normalization prompt version, and normalization mode. | scripts/lib/neighbourhood-query.mjs |
| `REQ-correctness-8dc0aa2b` | Gate 2B fails for missing or unreadable manifest entries, even when they match an override. | scripts/lib/sync-isolation-verify.mjs |
| `REQ-correctness-8e38c1e0` | Rebuttal structured results accept only sustain, overrule, or compromise as a GPT ruling. | scripts/openai-audit.mjs |
| `REQ-correctness-8e435386` | A persona stats update reports success only when at least one persona row was updated. | scripts/lib/store/persona.mjs |
| `REQ-correctness-8e585417` | A replay result that is not applied does not increment the artifact retry count. | scripts/lib/durable-write.mjs |
| `REQ-correctness-8e7a354c` | Null values in update and delete predicates produce IS NULL conditions. | scripts/lib/db/query.mjs |
| `REQ-correctness-8e995cea` | Detector checks search each detector's full declared glob scope rather than only changed files. | scripts/lib/audit/detector.mjs |
| `REQ-correctness-8f0583d2` | Relative registered consumer paths resolve against the main checkout when the module runs in a recognized linked worktree. | scripts/lib/consumer-repos.mjs |
| `REQ-correctness-8f2ce77a` | Repository resolution uses repo_uuid as the logical lookup key and returns audit_repos.id as repoRowId. | scripts/lib/store/repo.mjs |
| `REQ-correctness-8f39335e` | A record declaring schemaVersion cannot fall back to the legacy V1 branch of the brainstorm output schema. | scripts/lib/brainstorm/schemas.mjs |
| `REQ-correctness-8f475d6a` | Each parsed phase bullet must contain a Files: marker. | scripts/plan-file-coverage-check.mjs |
| `REQ-correctness-8f827985` | Dead-intent analysis uses mapped repository paths without restricting them to source-file extensions. | scripts/lib/arch-intent/adapter-contract.mjs |
| `REQ-correctness-8f88c9d1` | Attribution coverage excludes malformed and same-domain edges from the attributable-edge denominator. | scripts/lib/symbol-index/graph-coverage.mjs |
| `REQ-correctness-8fc3e99e` | Overlap counts use distinct nonempty primary files within each run and exclude other final-review passes from audit findings. | scripts/lib/model-eval/shadow-overlap.mjs |
| `REQ-correctness-902a14aa` | Resolved local Python imports are checked against allowed domain dependencies, excluding self-edges. | scripts/lib/arch-intent/adapters/python.mjs |
| `REQ-correctness-908e6862` | Cost per known defect is null with status undefined when the arm matches zero known defects. | scripts/lib/solo-control/scoring.mjs |
| `REQ-correctness-90ac95db` | Event-wiring symmetry fingerprints depend on the finding kind and event name, not the dispatch file or triggers. | scripts/lib/audit/findings-pipeline.mjs |
| `REQ-correctness-913c671c` | Analytics and budget costing select price tiers using sanitized uncached, cache-write, and cache-read input tokens together. | scripts/lib/model-pricing.mjs |
| `REQ-correctness-917224aa` | Diff scope compares the resolved base commit against the working tree and also collects untracked non-ignored files. | scripts/openai-audit.mjs |
| `REQ-correctness-9181b2e6` | An issue page returns a next cursor only when an additional matching row exists. | scripts/lib/store/upstream-issues.mjs |
| `REQ-correctness-91c4a571` | Findings from completed projects remain available for normalization when the overall project-tool result is non-OK. | scripts/lib/linter.mjs |
| `REQ-correctness-91cead1c` | A debt entry read throws on query failure rather than reporting an empty result. | scripts/lib/store/debt.mjs |
| `REQ-correctness-91ea5988` | Decision clusters are keyed by assignment and canonical ID, rather than canonical ID alone. | scripts/lib/model-ab-decision.mjs |
| `REQ-correctness-92451a6d` | Analytics pricing reports model price availability independently of whether usage is meterable. | scripts/lib/model-pricing.mjs |
| `REQ-correctness-924f3414` | Capture completeness reports missing-optional with unmeasured cost when learning is disabled or cloud is unavailable. | scripts/lib/dashboard/collect-telemetry.mjs |
| `REQ-correctness-9262a44d` | Suppression statistics are null before round 2 rather than reporting zero counts. | scripts/lib/audit/run-persistence.mjs |
| `REQ-correctness-9284e745` | A contradictory gap verdict with no remaining valid conflict links is coerced to none. | scripts/lib/requirements/gap-challenge.mjs |
| `REQ-correctness-928542b8` | An audit-run build with a missing or invalid run pointer exits non-zero without writing an audit-run page. | scripts/build-dashboard.mjs |
| `REQ-correctness-928c5746` | Audit mode inference returns plan or code only for session IDs beginning with audit-plan- or audit-code-, respectively. | scripts/lib/audit/transcript.mjs |
| `REQ-correctness-92a3a1a1` | Each finding participates in at most one matched pair per match run. | scripts/lib/finding-match.mjs |
| `REQ-correctness-92a8b498` | The selected Stage 1 call exposes its attributed model through modelId. | scripts/lib/audit/tiered-model-selection.mjs |
| `REQ-correctness-92f67ffb` | Audit result stamping sets round only when the supplied round is a positive integer. | scripts/lib/finalize-outcomes.mjs |
| `REQ-correctness-92fc1526` | A final passing Playwright attempt is marked flaky when an earlier attempt was neither passed nor skipped. | scripts/lib/playwright-runner.mjs |
| `REQ-correctness-9331e9e0` | First-deferral lookup only returns candidates with a lowercase 40-character hexadecimal SHA. | scripts/lib/debt-git-history.mjs |
| `REQ-correctness-937005bc` | Shown duplication matches with the same changed-side path, name, and kind produce one review finding. | scripts/lib/audit/duplication-report.mjs |
| `REQ-correctness-93e7d2f7` | An admitted Python file without a Python admission collector increments the parse-failure count. | scripts/symbol-index/extract.mjs |
| `REQ-correctness-93f6783e` | Band calibration samples embeddings from the newly published snapshot after publication. | scripts/symbol-index/refresh.mjs |
| `REQ-correctness-949b4eed` | A Playwright run with a truthy parsed report is classified OK regardless of the subprocess exit code. | scripts/lib/playwright-runner.mjs |
| `REQ-correctness-94bd0f11` | CODEOWNERS lookup must use the first existing file in the precedence order .github/CODEOWNERS, CODEOWNERS, then docs/CODEOWNERS. | scripts/lib/owner-resolver.mjs |
| `REQ-correctness-94dcb820` | The initial and retry refresh lock openings use the same repository, mode, walk start commit and ownership rule epoch. | scripts/symbol-index/refresh-lock.mjs |
| `REQ-correctness-94dcccc8` | Successful wrapped store writes report applied true and the driver's row count, including zero matched rows. | scripts/lib/store/learning-decisions.mjs |
| `REQ-correctness-94e4d1df` | The learning adapter uses Gemini only when both a Gemini client and a Gemini JSON schema are supplied. | scripts/lib/llm-wrappers.mjs |
| `REQ-correctness-9534dca3` | A shadow finding total is null unless both matched bucket components are numeric; otherwise it is their sum. | scripts/lib/bakeoff/summary.mjs |
| `REQ-correctness-9541187d` | A graph with attributable edges but zero attributed edges cannot produce a verified verdict. | scripts/lib/symbol-index/graph-verdict.mjs |
| `REQ-correctness-954e4353` | Audit-store receipt handling rethrows the original error object when a store receipt contains an error. | scripts/lib/audit-store-writers.mjs |
| `REQ-correctness-960a6ddc` | A matcher cohort digest includes schema version, threshold, coverage floor and enabled status, with numeric controls formatted to four decimals. | scripts/lib/bakeoff/summary.mjs |
| `REQ-correctness-966afebc` | Bedrock client construction rejects a missing AWS region. | scripts/lib/anthropic-client.mjs |
| `REQ-correctness-971c3416` | The terminal issue listing returns all fixed and wont_fix issues without a page limit. | scripts/lib/store/upstream-issues.mjs |
| `REQ-correctness-97464630` | Without a finite self-reported cost, an unpriced or unmeterable usage event has unavailable reliability and null costs. | scripts/lib/audit/usage-event.mjs |
| `REQ-correctness-975ae57f` | Git-history occurrence counts union legacy pickaxe matches and per-entry file commits by commit SHA. | scripts/lib/debt-git-history.mjs |
| `REQ-correctness-975fcd1a` | A summary outcome is successful only when its purpose summary is a nonblank string. | scripts/symbol-index/refresh.mjs |
| `REQ-correctness-97b5c1e9` | Reduced envelope accounting uses code-render statistics from the final render that produced the returned prompt. | scripts/lib/final-review/envelope.mjs |
| `REQ-correctness-97cb2963` | The backfill stages and classifies source outcomes and session mappings in a repeatable-read transaction. | scripts/lib/store/persona-outcomes-hash-backfill.mjs |
| `REQ-correctness-97f570f3` | Usage is marked captured only when both input and output token counts have valid values under the shared count validator. | scripts/lib/model-eval/cost.mjs |
| `REQ-correctness-9832675b` | The aggregate efficacy status is the worst rule status in the order findings, unverified, clean, skipped. | scripts/lib/efficacy-lints.mjs |
| `REQ-correctness-98453369` | A decision-grade comparison requires numeric eligible counts for both pipelines and a positive eligible count on at least one side. | scripts/lib/audit/tiered-shadow-summary.mjs |
| `REQ-correctness-987959c5` | Missing shadow buckets are recorded as null rather than as a measured zero. | scripts/bakeoff-collect.mjs |
| `REQ-correctness-98dc08a8` | The seeding recommendation must use the seed-ON median rather than combining seed-ON, seed-OFF, and unknown cohorts. | scripts/cache-hitrate-check.mjs |
| `REQ-correctness-991c02f3` | Arm configurations reject unknown top-level fields and unknown generation fields. | scripts/lib/audit-arms.mjs |
| `REQ-correctness-99510994` | A failed final-review process or unreadable final-review result makes the full audit exit 2. | scripts/audit-full.mjs |
| `REQ-correctness-996f7a88` | Convergence predictions remain pending when run data is unavailable or contains no finite stopping-round signal. | scripts/learning/backfill-outcomes.mjs |
| `REQ-correctness-99873bfc` | Recognized generated compound suffixes classify as non-code before their last extension is considered. | scripts/lib/file-taxonomy.mjs |
| `REQ-correctness-99c011d1` | Repository name reconciliation treats names with the same last nonempty slash-separated segment as equivalent. | scripts/lib/repo-scope.mjs |
| `REQ-correctness-99c03cb9` | Final-review bakeoff counts findings missing any required finding field as noncompliant. | scripts/final-review-bakeoff.mjs |
| `REQ-correctness-9a295d9a` | A hard source parse failure returns a null AST, an error message, and an empty recoveredErrors array. | scripts/lib/ast.mjs |
| `REQ-correctness-9ae20ebb` | Solo findings with the same category, resolved file, and detail hash are included at most once per unit. | scripts/solo-control-audit.mjs |
| `REQ-correctness-9af850be` | The pass-selection outcome counts kept high and medium findings only when they are in the diff and not dismissed. | scripts/lib/audit/run-persistence.mjs |
| `REQ-correctness-9b009d12` | The partition conserves each side's count across matched, side-only and unmatchable findings. | scripts/lib/finding-match.mjs |
| `REQ-correctness-9b3cf7d2` | Stratified auditor selection seed-shuffles severity groups and draws from them in sorted round-robin order. | scripts/model-eval-auditor.mjs |
| `REQ-correctness-9b506cc1` | An unrecognized non-null user_action classifies as unknown before remediation state is considered. | scripts/lib/final-review-credit.mjs |
| `REQ-correctness-9ba7fd0a` | Prior-round artifact resolution requires round 2 or later and a result filename whose embedded round matches the supplied round. | scripts/lib/finalize-outcomes.mjs |
| `REQ-correctness-9bc02215` | The hook reads push-update stdin once and retains it for downstream lane checks. | scripts/install-prepush-hook.mjs |
| `REQ-correctness-9bddc79b` | Local telemetry cadence must be weekly or on-demand. | scripts/lib/consumer-repos.mjs |
| `REQ-correctness-9c4a483c` | Provider selection is rejected if applying the OpenAI-only filter leaves no providers. | scripts/brainstorm-round.mjs |
| `REQ-correctness-9c5d1b74` | Path normalization preserves parent traversal for paths outside the working directory on the same filesystem root. | scripts/lib/file-io.mjs |
| `REQ-correctness-9cda66b1` | A paired CLAUDE.md without an AGENTS.md import, or the declared and hash-matched slim import, in its first 30 lines produces an import error. | scripts/check-context-drift.mjs |
| `REQ-correctness-9ce9fd55` | Event-wiring symmetry findings require at least one recognized trigger and explicit advisory enforcement. | scripts/lib/schemas.mjs |
| `REQ-correctness-9d396680` | A pass-selection decision remains pending when its run has findings but none have been adjudicated. | scripts/learning/backfill-outcomes.mjs |
| `REQ-correctness-9d86400a` | Arm IDs, derived terms, and terms shorter than three characters are matched only at alphanumeric-and-hyphen token boundaries. | scripts/lib/store/campaign.mjs |
| `REQ-correctness-9db1a09c` | A limited cloud shadow read selects the newest observations and returns the selected rows oldest first. | scripts/lib/store/tiered-shadow.mjs |
| `REQ-correctness-9db5ed3b` | Run adjudication counts are refreshed from the store rather than overwritten with the current round's counts. | scripts/lib/outcome-sync.mjs |
| `REQ-correctness-9dfeceac` | Verdict normalization rejects inputs that fail the adjudication verdict schema. | scripts/lib/campaign/adjudicate.mjs |
| `REQ-correctness-9e0e9d3e` | When a network pattern has multiple resolved timeouts, the runner uses the largest timeout for that pattern. | scripts/persona-consistency-run.mjs |
| `REQ-correctness-9e1675a1` | Review marks an active experiment stale when its parent revision is no longer the pass's active revision. | scripts/evolve-prompts.mjs |
| `REQ-correctness-9e4e4862` | Intent embedding generation rejects routes identified as EMBEDDING_MISMATCH before calling the embedding provider. | scripts/lib/neighbourhood-query.mjs |
| `REQ-correctness-9e641f02` | The annotated-context string wrapper must return the same context as the detailed reader for the same inputs. | scripts/lib/diff-annotation.mjs |
| `REQ-correctness-9ea80d85` | Unmeasured per-arm aggregate values render as a dash rather than zero. | scripts/lib/bakeoff/progress.mjs |
| `REQ-correctness-9ee037b0` | An auditor child is classified as budget-stopped only when both the budget-stop exit code and a budgetStop body are present. | scripts/lib/model-eval/executors.mjs |
| `REQ-correctness-9f0c998c` | The auditor accepts temperature only if it is finite, nonnegative, and canonicalizable to six decimal places. | scripts/model-eval-auditor.mjs |
| `REQ-correctness-9f14ab74` | The default pinned GLM arm disables provider fallback and requires the z-ai fp8 route. | scripts/model-eval-discovery.mjs |
| `REQ-correctness-9f3f2965` | isSameFile identifies existing hard links as the same file by comparing device and inode. | scripts/lib/file-io.mjs |
| `REQ-correctness-9fc45aca` | A non-verified coverage banner reports missing extraction measurements rather than implying zero dropped files. | scripts/lib/dashboard/sections/architecture.mjs |
| `REQ-correctness-9fd361a9` | OWNERSHIP_UNVERIFIED is recognized as both a measurement-degrading marker and a control marker. | scripts/lib/audit/control-markers.mjs |
| `REQ-correctness-9fd753e5` | Azure Foundry and deployment-qualified API versions are configured by separate environment variables. | scripts/lib/config.mjs |
| `REQ-correctness-9fe10d95` | priceFor checks the exact OSS model ID before family-table pricing keys. | scripts/lib/model-pricing.mjs |
| `REQ-correctness-9fed36c6` | An auditor prompt or schema identity is marked applied only on tier-c when it matches the corresponding live hash. | scripts/lib/comparison/controls.mjs |
| `REQ-correctness-a0281dfe` | Playwright's Chromium binary is reported present only if its resolved executable path exists. | scripts/check-setup.mjs |
| `REQ-correctness-a09db5ad` | Finding-match similarity thresholds and the coverage floor are clamped to the inclusive range 0 through 1. | scripts/lib/config.mjs |
| `REQ-correctness-a0c4e8b3` | An absent telemetry source status does not count as missing-optional for the page-level empty placeholder. | scripts/lib/dashboard/render.mjs |
| `REQ-correctness-a0d1b46f` | A discovered plan is malformed when its date is missing or unparseable, or its parsed status is invalid. | scripts/lib/dashboard/collect-reference.mjs |
| `REQ-correctness-a0f06a7b` | Rendered inline links to paths outside the target skill directory use upstream URLs rather than relative paths. | scripts/sync-shared-audit-refs.mjs |
| `REQ-correctness-a1056e1c` | Ownership regression detection compares valid timestamps as instants and reports a prior manifest with fewer files than the watermark. | scripts/lib/sync-manifest.mjs |
| `REQ-correctness-a1256634` | A JSON mutation must reject artifacts whose formatting differs from the runner's serialization after newline normalization. | scripts/check-gate-poison-pills.mjs |
| `REQ-correctness-a18a9646` | A cached intent embedding is accepted only when its cached value is an array. | scripts/lib/neighbourhood-query.mjs |
| `REQ-correctness-a2170f7b` | A cache breakpoint whose estimated text length is below the model family minimum produces a high-confidence inertness finding. | scripts/lib/efficacy-lints.mjs |
| `REQ-correctness-a2233032` | Duplication findings include finalized deterministic findings independently of pair-review outcomes. | scripts/lib/audit/duplication-pass.mjs |
| `REQ-correctness-a26cd1c9` | A granted GitHub permission group with alternatives is reported as granting at least one alternative, not all of them. | scripts/check-setup.mjs |
| `REQ-correctness-a2ed46b1` | Concurrent first calls to getPool share one initialization and the resulting pool. | scripts/lib/db/client.mjs |
| `REQ-correctness-a31184a7` | Cluster reads select one cohort and one matcher version rather than mixing matcher versions. | scripts/lib/store/campaign.mjs |
| `REQ-correctness-a34eec3f` | Every purpose ID referenced by domainPurposes exists in the purpose configuration. | scripts/lib/dashboard/schema.mjs |
| `REQ-correctness-a35134b5` | Path classification normalizes slash direction, drive prefixes, case and a leading ./ before matching. | scripts/lib/sensitive-paths.mjs |
| `REQ-correctness-a36534ac` | Lock acquisition must create the lock file exclusively and include the process ID, a random token, and an acquisition timestamp. | scripts/lib/file-lock.mjs |
| `REQ-correctness-a37ed21b` | Geometry comparability identifies surfaces with differing captured undefined-element states or node-key multiplicities. | scripts/lib/visual/theme-parity.mjs |
| `REQ-correctness-a3a56f4e` | Decision results report counts of unrecognized severities and missing or unrecognized remediation states across input finding rows. | scripts/lib/model-ab-decision.mjs |
| `REQ-correctness-a3c6e351` | Explicit file allowlists are deduplicated in first-seen order before exclusions are applied. | scripts/lib/audit-scope.mjs |
| `REQ-correctness-a3e18871` | Instruction-backed audit briefs include a section-coverage line describing the input used. | scripts/lib/context.mjs |
| `REQ-correctness-a418af14` | Both local and LLM refactor plans are ranked by the leverage helper rather than trusting model-generated scores. | scripts/debt-review.mjs |
| `REQ-correctness-a44675b7` | Historical complete runs include every comparison with tieredRunStatus equal to complete, regardless of epoch or eligible-count fields. | scripts/lib/audit/tiered-shadow-summary.mjs |
| `REQ-correctness-a49f9699` | Discovery availability summaries include only successful-attempt latencies in their latency quantiles. | scripts/model-eval-discovery.mjs |
| `REQ-correctness-a4c2d461` | Campaign calibration sampleRate must be finite and between 0.1 and 1 inclusive. | scripts/lib/campaign/config.mjs |
| `REQ-correctness-a4e0f464` | A human override without an explicit target uses the latest live agent verdict for the finding or refuses if none exists. | scripts/lib/store/campaign.mjs |
| `REQ-correctness-a4f0a36d` | Cloud adjudication events use only sustain, overrule, or compromise as their ruling. | scripts/lib/outcome-sync.mjs |
| `REQ-correctness-a51d7675` | Forward and inverse path mapping round-trip every legal source path after separator normalization. | scripts/lib/sync-path-map.mjs |
| `REQ-correctness-a549cb01` | The OpenAI adapter reports thinkingTokens as null when the provider does not report an integer reasoning-token count. | scripts/lib/brainstorm/openai-adapter.mjs |
| `REQ-correctness-a559df30` | For declarations of equal importance, the resolver reverses origin and layer precedence for important declarations. | scripts/lib/visual/provenance-resolver.mjs |
| `REQ-correctness-a56c6d12` | Undelivered-entry detection returns sorted manifest paths for which the supplied existence check is false. | scripts/lib/sync-manifest.mjs |
| `REQ-correctness-a57d47bb` | The database presence probe checks the public schema for the requested table and view names. | scripts/check-setup.mjs |
| `REQ-correctness-a5944c0e` | Stage 1 decisions distinguish budget_exhausted from mechanical dismissal, escalation and confirmed survival. | scripts/lib/schemas.mjs |
| `REQ-correctness-a63bb869` | A citation is marked moved only when its pinned excerpt occurs exactly once in the current file at a different line. | scripts/lib/doc-citations.mjs |
| `REQ-correctness-a664eecf` | Azure route pricing configuration accepts registered sentinels rather than concrete model IDs. | scripts/lib/model-eval/route-catalog.mjs |
| `REQ-correctness-a6763c4f` | Failure to remove an envelope after a successful live write does not change the written outcome. | scripts/lib/durable-write.mjs |
| `REQ-correctness-a67dc550` | Local event replay skips malformed or schema-invalid lines and reports their count on stderr. | scripts/lib/debt-events.mjs |
| `REQ-correctness-a68bfdf9` | Invalid, nonpositive, fractional, or nonfinite maintenance interval values produce a warning and use the default interval. | scripts/maintenance-checks.mjs |
| `REQ-correctness-a6c4bddc` | When a diff is available, duplication eligibility is calculated from the paths passed to the detector. | scripts/lib/audit/duplication-pass.mjs |
| `REQ-correctness-a6f4f5d8` | Slashless model IDs beginning with gemini- or gemini. route to Google, case-insensitively. | scripts/lib/arm-eval/producers/model-call.mjs |
| `REQ-correctness-a6ffee27` | Plan production rejects an empty task or an arm without at least one model. | scripts/lib/arm-eval/producers/plan.mjs |
| `REQ-correctness-a74bcfbc` | Each shared depth ceiling equals its visible-token budget plus its reasoning headroom. | scripts/lib/brainstorm/depth-config.mjs |
| `REQ-correctness-a750f179` | Plan-run pricing returns null rather than zero when usage is absent or the model cannot be priced. | scripts/lib/audit/plan-audit-cloud.mjs |
| `REQ-correctness-a7533c8e` | Gate 6 passes only when the consumer manifest layout is isolated. | scripts/lib/sync-isolation-verify.mjs |
| `REQ-correctness-a7861aa5` | Every successful model-evaluation transport validates its parsed output against the supplied schema. | scripts/lib/model-eval/provider-adapter.mjs |
| `REQ-correctness-a7b5d731` | An adjudication adds an acceptable alternative only when that symbol is present in the probe's returned records. | scripts/lib/arch-memory/calibrate.mjs |
| `REQ-correctness-a7beaf45` | Diff parsing must decode Git C-quoted paths, including octal-escaped UTF-8 bytes. | scripts/lib/diff-annotation.mjs |
| `REQ-correctness-a7ea34c0` | Criteria counts are accepted only if they are finite, non-negative safe integers; zero is valid. | scripts/lib/command-input.mjs |
| `REQ-correctness-a7ef48ce` | Unknown parser availability is reported as unknown with a null unparseable count, not as complete availability. | scripts/lib/symbol-index/graph-coverage.mjs |
| `REQ-correctness-a89948d4` | Local metrics count only outcomes newer than the cutoff and label only those with a non-null accepted value. | scripts/audit-metrics.mjs |
| `REQ-correctness-a8f6aa4f` | The Sonnet probe uses the SDK backend regardless of the ambient Claude backend setting. | scripts/verify-anchor-contract.mjs |
| `REQ-correctness-a8f71f51` | The emitted preflight artifact hash is calculated from the written artifact bytes. | scripts/grok-effort-preflight.mjs |
| `REQ-correctness-a913971b` | An explicit repo ID is returned as the scope without resolving or translating ambient identity. | scripts/lib/repo-scope.mjs |
| `REQ-correctness-a94ba2c3` | Unless inheritance is explicitly retained, unchanged parent-injected values are removed before a child loads its local environment. | scripts/lib/load-shared-env.mjs |
| `REQ-correctness-a953e1b8` | An arm clears the effectiveness floor only when its accepted rate is positive and at least the incumbent rate minus the floor margin. | scripts/lib/campaign/verdict.mjs |
| `REQ-correctness-aa3f6cd3` | Passing arms are ranked by descending quality score without incorporating cost into that score. | scripts/lib/model-ab-decision.mjs |
| `REQ-correctness-ab2c1261` | Adjudicator scoring reports null total cost if any scored row has unknown cost. | scripts/lib/model-eval/adjudicator-executor.mjs |
| `REQ-correctness-ab7e5ba9` | A criterion is still_broken when an expected-to-pass test has a final assertion failure. | scripts/lib/playwright-runner.mjs |
| `REQ-correctness-ab9d0cac` | Usage events accept only openai, anthropic, gemini, and oss as providers. | scripts/lib/audit/usage-event.mjs |
| `REQ-correctness-ab9daa53` | Symbol and incident neighbourhood queries reject missing embeddings and embeddings other than arrays of 768 finite numbers. | scripts/lib/db/rpc.mjs |
| `REQ-correctness-ac0b08f7` | A trackable synced destination without an EOL pin aborts the target before payload writes. | scripts/sync-to-repos.mjs |
| `REQ-correctness-ac5f69f9` | Supplied optional criteria counts may not sum to more than the first required count. | scripts/lib/command-input.mjs |
| `REQ-correctness-ac665544` | The text shadow report renders missing cost, latency, and overlap statistics as no data rather than zero. | scripts/tiered-shadow-report.mjs |
| `REQ-correctness-ac97711c` | Learning statistics use the canonical repository ID when resolvable and otherwise fall back to the repository name. | scripts/lib/dashboard/collect-telemetry.mjs |
| `REQ-correctness-aca0ecd5` | Chunk coverage credits item source ranges but does not credit the extracted import block. | scripts/lib/audit/map-reduce-scheduler.mjs |
| `REQ-correctness-acd8c66f` | The drift pragma candidate query and cap decision use the same candidate-pool limit. | scripts/symbol-index/drift.mjs |
| `REQ-correctness-ad139a35` | When intent scoring is disabled, judge sessions omit intent dimensions and report them as unscored. | scripts/lib/arm-eval/judge.mjs |
| `REQ-correctness-ad572f82` | Each valid positive probe identifies its expected symbol by both file path and symbol name. | scripts/lib/arch-memory/calibrate.mjs |
| `REQ-correctness-adc461dc` | Cohort evidence reports recorded cluster thresholds rather than substituting the current configuration threshold. | scripts/lib/store/campaign.mjs |
| `REQ-correctness-ae2b3f02` | A live arm run with a non-null config digest or plan hash succeeds only if that value matches the corresponding expected value. | scripts/lib/store/campaign.mjs |
| `REQ-correctness-ae70e43c` | The container CLI rejects ports outside the integer range 1 through 65535. | scripts/db-test-container.mjs |
| `REQ-correctness-aebccdaa` | Finding matching uses shared loci and a similarity threshold to select candidate pairs. | scripts/lib/finding-match.mjs |
| `REQ-correctness-af000746` | Malformed requirements ledger JSON is reported as invalid rather than as a missing ledger. | scripts/lib/dashboard/collect-telemetry.mjs |
| `REQ-correctness-af111ef6` | Home data rejects unknown keys in its strict objects, including cards, measurements, chips, needs, and validated detailed values. | scripts/lib/dashboard/schema.mjs |
| `REQ-correctness-af34ddf1` | Brainstorm mode rejects simultaneous --with-arch and --no-arch flags. | scripts/brainstorm-round.mjs |
| `REQ-correctness-af6bb862` | Python import resolution recognizes both source and stub files for modules and packages. | scripts/lib/language-profiles.mjs |
| `REQ-correctness-af8470db` | Fresh or stale evidence failing the branch-history provenance check is treated as absent. | scripts/ship-commit.mjs |
| `REQ-correctness-afcc8409` | Admission stat errors and parsing failures are counted separately in extraction statistics. | scripts/symbol-index/extract.mjs |
| `REQ-correctness-b09a1e2d` | A successful tier summary is published only after the linked node_modules postcondition has been checked. | scripts/prepush-check.mjs |
| `REQ-correctness-b09c4a12` | Registry merging rejects local entries that collide with each other by name or alias. | scripts/lib/consumer-repos.mjs |
| `REQ-correctness-b0cb8eba` | Measured persona pending-verification totals sum the P0 and P1 pending-verification counts. | scripts/lib/dashboard/collect-telemetry.mjs |
| `REQ-correctness-b141b89c` | Unexpected Git failures in staleness history lookups stop the report with status 2 instead of being treated as missing history. | scripts/context-staleness.mjs |
| `REQ-correctness-b17a66d7` | A failed cloud lookup for a locally missing debt entry is reported as an operational error, not as an absent entry. | scripts/debt-resolve.mjs |
| `REQ-correctness-b17f6add` | Absent extraction produces an unknown graph verdict with reason not_measured. | scripts/lib/symbol-index/graph-verdict.mjs |
| `REQ-correctness-b20378cd` | Malformed CLI JSON, non-object output, and successful envelopes without a string result are rejected. | scripts/lib/anthropic-client.mjs |
| `REQ-correctness-b25f760e` | The provenance resolver reports token use from the winning declaration rather than from any losing declaration. | scripts/lib/visual/provenance-resolver.mjs |
| `REQ-correctness-b25fc374` | The coverage ledger records one file per normalized changed-path identity and flags duplicate changed paths as invariant violations. | scripts/lib/audit/file-coverage.mjs |
| `REQ-correctness-b270527e` | For a new branch or rewritten history, the hook attempts to use the merge-base with origin/main as the push base. | scripts/install-prepush-hook.mjs |
| `REQ-correctness-b270cc84` | Summary finding maps contain the declared arms of the corresponding solo or non-solo category and mark arms with no observations unknown. | scripts/lib/bakeoff/summary.mjs |
| `REQ-correctness-b27127cb` | Findings outside the three special fingerprint kinds use the shared semanticId function. | scripts/lib/audit/findings-pipeline.mjs |
| `REQ-correctness-b27b75cd` | A mismatched citation is marked drifted when its pinned excerpt is absent or occurs more than once in the current file. | scripts/lib/doc-citations.mjs |
| `REQ-correctness-b28a4dd4` | Quickfix aggregation ignores decisions whose pattern is not a nonblank string. | scripts/lib/learning/quickfix-stats.mjs |
| `REQ-correctness-b2c0cbd8` | A priced arm run is rejected unless costUsd is a finite number. | scripts/lib/store/campaign.mjs |
| `REQ-correctness-b2c59c6b` | The C# build configuration disables incremental builds. | scripts/lib/language-profiles.mjs |
| `REQ-correctness-b2c70a93` | Surface listings include directories and symlinks resolving to directories, but exclude dangling symlinks and other entries. | scripts/lib/skill-surface-identity.mjs |
| `REQ-correctness-b318f4f1` | Attribution rejects unknown stages and arm-specific stages without an explicit valid arm that declares the stage. | scripts/lib/audit-arms.mjs |
| `REQ-correctness-b32f50c8` | GitHub permission results sharing a requirement are aggregated using the worst observed verdict. | scripts/check-setup.mjs |
| `REQ-correctness-b342036d` | Memory-health fires no metric trigger when the findings count is below the configured minimum. | scripts/memory-health.mjs |
| `REQ-correctness-b359fde3` | More than two non-advisory MEDIUM findings yield NEEDS_FIXES when no non-advisory HIGH finding exists. | scripts/lib/audit/findings-pipeline.mjs |
| `REQ-correctness-b3967e4a` | Review and statistics use the last stored record for each experiment ID. | scripts/evolve-prompts.mjs |
| `REQ-correctness-b3976663` | isPathContained returns false when either argument is not a string. | scripts/lib/path-validation.mjs |
| `REQ-correctness-b3c31716` | Safety-flag polarity affects CLI flag triage but does not exempt detected drift from gating. | scripts/check-cli-flags.mjs |
| `REQ-correctness-b3efad55` | A grouped duplication finding is mechanical only when every grouped match is direct or fallback. | scripts/lib/audit/duplication-report.mjs |
| `REQ-correctness-b4009035` | Adjacency accumulates reported usage across bouncer callback calls instead of replacing earlier usage. | scripts/lib/audit/adjacency-pass.mjs |
| `REQ-correctness-b4058b82` | Symbol copy-forward reads the source snapshot only when its refresh belongs to the supplied repository. | scripts/lib/store/arch/symbols.mjs |
| `REQ-correctness-b40a8f45` | When no structural boundary is found, the degraded import head contains whole lines rather than a partial line. | scripts/lib/code-analysis.mjs |
| `REQ-correctness-b4bffb76` | A UUID lookup with no result or no row ID produces unknown-repo rather than a scoped result. | scripts/lib/repo-scope.mjs |
| `REQ-correctness-b4c1fdb6` | An observation is eligible for scoring only if it references at least one finding and every referenced finding belongs to the supplied repository and has user_action accepted-permanent or dismissed. | scripts/lib/model-eval/finalize-shadow-eval.mjs |
| `REQ-correctness-b4f7c5a4` | A git-verifiable exemption date that differs from the derived package.json history must fail the poison gate. | scripts/check-gate-poison-pills.mjs |
| `REQ-correctness-b50dc9cf` | The full-DOM sweep prunes subtrees rooted at elements already captured by the contracted surface pass. | scripts/lib/visual/extract.mjs |
| `REQ-correctness-b53db21a` | A planned code audit rejects a caller-supplied requirements rubric intro. | scripts/lib/requirements/context.mjs |
| `REQ-correctness-b5b22f8b` | Recorded context, choice and outcome are snapshotted before queue admission so later caller mutations cannot alter them. | scripts/lib/learning/decision-logger.mjs |
| `REQ-correctness-b5ec10d5` | withRequestCost derives costUsd from usage when usage exists and costUsd is undefined. | scripts/lib/model-pricing.mjs |
| `REQ-correctness-b5fe39f7` | Stale clusters sort by oldest last-seen time first. | scripts/learning/weekly-review.mjs |
| `REQ-correctness-b614942d` | Controlled lift must be null when either median is unavailable or the control median is not positive. | scripts/cache-hitrate-check.mjs |
| `REQ-correctness-b66d022c` | Flush summaries distinguish permanently dropped entries from outboxed evictions and backpressure rejections. | scripts/lib/learning/decision-logger.mjs |
| `REQ-correctness-b66e8adb` | Only accepted findings contribute to a cluster's severity, best quality multiplier and regression flag. | scripts/lib/model-ab-decision.mjs |
| `REQ-correctness-b73d7653` | The architecture audit pass validates findings using the producer finding schema rather than the persisted finding schema. | scripts/lib/schemas.mjs |
| `REQ-correctness-b778d799` | Replay defaults to a 30-day window and rejects invalid explicit --since durations. | scripts/learning/replay.mjs |
| `REQ-correctness-b7dc118d` | Promoting alternative evidence must return a new envelope whose canonical detail and evidence fields come from that alternative, keeping the prior canonical claim as a verificationFailed alternative. | scripts/lib/audit/candidate-envelope.mjs |
| `REQ-correctness-b884c8d9` | Reading or marking the import-graph populated flag throws when either refreshId or repoId is missing. | scripts/lib/store/arch/imports.mjs |
| `REQ-correctness-b89e6f9e` | Route evidence includes lineage source, lineage status, independence eligibility, and judge tier. | scripts/lib/model-eval/route-catalog.mjs |
| `REQ-correctness-b8a09fae` | A preflight disposition is inconclusive unless exactly three low and three high trials have finite reasoning-token counts and succeed. | scripts/grok-effort-preflight.mjs |
| `REQ-correctness-b8c21a99` | Configuration rejects unknown keys at the top level and in each predicate and bounds object. | scripts/lib/security/sarif.mjs |
| `REQ-correctness-b91054f8` | Hydrated added-file anchors have null oldFile, and deleted-file anchors have null newFile. | scripts/lib/audit/diff-path-map.mjs |
| `REQ-correctness-b92a915a` | Terminal updates match the run ID, repository ID and expected non-terminal status. | scripts/lib/store/model-eval.mjs |
| `REQ-correctness-b98267bc` | Zero-finding diagnostics distinguish an absent shadow verdict from a recorded empty verdict and a truthy verdict. | scripts/lib/bakeoff/summary.mjs |
| `REQ-correctness-b9b45736` | Ledger reads hydrate recurrence and escalation fields from events rather than trusting persisted values. | scripts/lib/debt-ledger.mjs |
| `REQ-correctness-b9fc2721` | An OpenAI failure classified as an abort is reported as timeout before HTTP status classification. | scripts/lib/brainstorm/openai-adapter.mjs |
| `REQ-correctness-ba2d6db3` | Visual history lookup returns the earliest parseable capture date for each drift key. | scripts/lib/visual/drift.mjs |
| `REQ-correctness-ba5864f2` | MSBuild diagnostics duplicated at the same file, position, code, and message are emitted once. | scripts/lib/linter.mjs |
| `REQ-correctness-bae30f99` | Flow manifests must pass structural schema validation before they are returned as flows. | scripts/lib/dashboard/collect-reference.mjs |
| `REQ-correctness-baf02b5c` | The V3 producer schema remains free of refinements that cannot be expressed in its provider-facing JSON Schema. | scripts/lib/schemas.mjs |
| `REQ-correctness-bafab16a` | Comparative false-accept delta floors compare the absolute difference between candidate and baseline false-positive rates. | scripts/lib/model-eval/verdict.mjs |
| `REQ-correctness-bb0aaeb2` | The file-reference regex tries the hook-script path alternative before the extension-based alternative. | scripts/lib/language-profiles.mjs |
| `REQ-correctness-bb3ae8af` | Only destinations under the consumer tooling directory are exempt from EOL pin coverage. | scripts/lib/sync-eol-pins.mjs |
| `REQ-correctness-bb423fd7` | Loading a cached repo profile also synchronizes it to the findings module. | scripts/lib/context.mjs |
| `REQ-correctness-bb7d0a34` | When a debt entry is absent locally and a repository is available, the resolver searches the cloud store before declaring it missing. | scripts/debt-resolve.mjs |
| `REQ-correctness-bbcfe71c` | Cloud initialization succeeds only after a pool exists and a connectivity query against audit_repos succeeds. | scripts/lib/store/repo.mjs |
| `REQ-correctness-bbd93d7d` | Explicit --max-tokens and --timeout-ms values must be positive finite integers. | scripts/brainstorm-round.mjs |
| `REQ-correctness-bc19108b` | Symbol kinds are limited to function, class, component, hook, route, method, constant, type and other. | scripts/lib/symbol-index-contracts.mjs |
| `REQ-correctness-bc385102` | First-deferral lookup compares the first legacy pickaxe match with the first entry-file addition by commit timestamp. | scripts/lib/debt-git-history.mjs |
| `REQ-correctness-bc3b8a43` | When session and debt entries share a topic ID, the merged ledger uses the session entry and marks it as session-sourced. | scripts/lib/debt-ledger.mjs |
| `REQ-correctness-bc529618` | Each skill's legacy path, sha, and size fields refer to its SKILL.md entry. | scripts/build-manifest.mjs |
| `REQ-correctness-bc67f360` | Without a reference section, non-hidden entries in references/ or examples/ cause skill lint to fail. | scripts/lib/skill-refs-parser.mjs |
| `REQ-correctness-bc6a7330` | The merged manifest has version 1 and includes both surfaces and collections arrays. | scripts/build-surfaces-manifest.mjs |
| `REQ-correctness-bc970ee8` | Envelope accounting records whether ambient repository context was successfully elided from request identity. | scripts/gemini-review.mjs |
| `REQ-correctness-bcd5c3b9` | The preview-gate vocabulary must remain a frozen closed set containing only `pre_merge_required`, `post_merge_warning`, and `not_applicable`. | scripts/lib/preview-gate-vocabulary.mjs |
| `REQ-correctness-bd12794b` | The audit-run collector checks metadata before findings and returns run_not_found without querying findings when metadata is null. | scripts/lib/dashboard/collect-audit-run.mjs |
| `REQ-correctness-bd4d3272` | A fixed transition requires a commit that resolves to an object ID through resolveFixCommit. | scripts/lib/upstream/commands.mjs |
| `REQ-correctness-bd8be8cb` | The flag detector treats a detected assertKnownFlags call with a string-literal options argument as unguarded. | scripts/check-cli-flags.mjs |
| `REQ-correctness-bd9d6aba` | Text reports explicitly label mechanically refuted wrongly dismissed findings as refuted. | scripts/gemini-review.mjs |
| `REQ-correctness-bda6110d` | Flattened Playwright results use the final attempt's status and sum durations across all attempts. | scripts/lib/playwright-runner.mjs |
| `REQ-correctness-bde3dcd6` | A persisted or hydrated debt entry requires classification or a nonblank classificationUnavailableReason. | scripts/lib/schemas.mjs |
| `REQ-correctness-bdee24d5` | An empty finding comparison returns null coverage and a not-applicable verdict. | scripts/lib/finding-match.mjs |
| `REQ-correctness-be3ad901` | Reconciled events and events without a topicId do not contribute to derived topic metrics. | scripts/lib/debt-events.mjs |
| `REQ-correctness-be55ca33` | V3 commission findings require an anchor, while V3 omission findings require a triggerAnchor and causalChain. | scripts/lib/schemas.mjs |
| `REQ-correctness-be60be87` | Only conformant outputs with an output hash are passed to the session judge or plan cross-checks. | scripts/lib/arm-eval/run.mjs |
| `REQ-correctness-bea17b88` | Suppression statistics represent an unavailable ledger as unavailable rather than as a ledger with zero entries. | scripts/lib/audit/run-persistence.mjs |
| `REQ-correctness-bea845a1` | After a truncated response, the last parsed summary in response order is retried even when it is nonblank. | scripts/symbol-index/summarise.mjs |
| `REQ-correctness-beccec25` | An explicit depth other than shallow, standard, or deep throws an unknown-depth error, except that null or undefined means no override. | scripts/lib/brainstorm/depth-config.mjs |
| `REQ-correctness-bf69047c` | The production candidate adapter returns reversed only when wrongly_dismissed contains the reviewed finding ID. | scripts/lib/audit/final-adjudication.mjs |
| `REQ-correctness-bf802a0d` | Validated trailer values include the evidence run ID only when the evidence is content-verifiable. | scripts/lib/commit-trailers.mjs |
| `REQ-correctness-bf9aa22d` | File-hash computation reports invalid paths, missing entries, and non-files rather than including them in the hash map. | scripts/lib/sync-manifest.mjs |
| `REQ-correctness-bf9bc0a5` | Normalized and routed finding schemas reject disagreement between sink resolution and sink location presence. | scripts/lib/security/sarif.mjs |
| `REQ-correctness-bfa8029c` | The provenance resolver ranks important declarations above non-important declarations. | scripts/lib/visual/provenance-resolver.mjs |
| `REQ-correctness-bfaf3cdf` | Orphan-introduced findings have MEDIUM severity and retain allRemovedCallers, defaulting it to an empty array. | scripts/lib/schemas.mjs |
| `REQ-correctness-bfe6a51a` | The checked-in symbol map must be labeled as potentially predating HEAD rather than stamped as freshly generated at HEAD. | scripts/lib/repo-context.mjs |
| `REQ-correctness-bffaa999` | The full audit requires the GPT output file to exist before skipping or running final review. | scripts/audit-full.mjs |
| `REQ-correctness-c003d536` | Generation reads the case from a temporary tree for the specified repository and commit. | scripts/lib/model-eval/arm-generation.mjs |
| `REQ-correctness-c035a323` | A supplied auditor scope or reasoning effort must belong to its corresponding allowed values. | scripts/model-eval-auditor.mjs |
| `REQ-correctness-c05f5356` | Matching file keys include references from affectedFiles, primaryFile, _primaryFile and section. | scripts/lib/finding-match.mjs |
| `REQ-correctness-c0a8ecbb` | Candidate preparation returns a result with its original rawIndex for each finding in an array. | scripts/lib/audit/diff-path-map.mjs |
| `REQ-correctness-c0c28681` | Co-owned JSON destinations are rendered using their existing consumer content when present. | scripts/sync-to-repos.mjs |
| `REQ-correctness-c0d957e4` | Reachability aggregation counts a URL at most once per input session for each persona. | scripts/lib/store/persona.mjs |
| `REQ-correctness-c105d8ce` | Headings inside fenced code blocks do not define the Domains section or document domains. | scripts/check-architecture-intent-drift.mjs |
| `REQ-correctness-c119babb` | Brainstorm mode rejects simultaneous --topic and --topic-stdin flags. | scripts/brainstorm-round.mjs |
| `REQ-correctness-c152e3b3` | A home health chip is measured exactly when its state is not unmeasured. | scripts/lib/dashboard/schema.mjs |
| `REQ-correctness-c192936f` | Selection and drift lint read plans from the pushed commit when the push range is trusted and readable. | scripts/check-plan-status.mjs |
| `REQ-correctness-c1e0a50a` | Verified gate evaluation rejects converged when committed and audited trees match and committed-tree identity is provable. | scripts/lib/commit-trailers.mjs |
| `REQ-correctness-c20258d5` | Mark-fixed reports success only after reading back every requested topic with remediationState fixed. | scripts/write-ledger-entries.mjs |
| `REQ-correctness-c22a56aa` | Scored symbol records require score and hopScore values between 0 and 1 inclusive. | scripts/lib/symbol-index-contracts.mjs |
| `REQ-correctness-c22cf8d3` | Debt review checks actionable entries for affected-file commits since filing before clustering. | scripts/debt-review.mjs |
| `REQ-correctness-c26a92f6` | toShellExitCode maps zero to zero and every other or non-integer status to a nonzero low-byte exit code. | scripts/lib/cli-io.mjs |
| `REQ-correctness-c279fae8` | A nonempty pass-selection outcome is useful at reward 0.5 or above and low-yield below 0.5. | scripts/learning/backfill-outcomes.mjs |
| `REQ-correctness-c299062a` | The convergence oracle checks that threshold counts converge and that exceeding any one threshold by one does not. | scripts/lib/gate-honesty/oracles.mjs |
| `REQ-correctness-c3276218` | A CLI output envelope with is_error:true causes an error rather than a successful response. | scripts/lib/anthropic-client.mjs |
| `REQ-correctness-c337c6f7` | The decision's best arm is selected from trusted arms, not from all eligible arms. | scripts/lib/solo-control/scoring.mjs |
| `REQ-correctness-c381c1e6` | Visual contracts reject duplicate surface IDs and duplicate theme names. | scripts/lib/visual/schema.mjs |
| `REQ-correctness-c3a5f62f` | The contract digest includes the configured comparison, summary, and evidence-location regions in their declared order. | scripts/lib/audit/tiered-shadow-contract-digest.mjs |
| `REQ-correctness-c3c2dec6` | A failed cloud debt-events read marks recurrence as unmeasured even when cloud entries were read successfully. | scripts/lib/debt-memory.mjs |
| `REQ-correctness-c487bb46` | A requested filtered worktree tree removes the supplied pathspecs from the same temporary index used for the unfiltered tree. | scripts/lib/vcs.mjs |
| `REQ-correctness-c4aeea6f` | Attributed candidates with known, nonempty, disjoint fix and introducer file lists are filtered out. | scripts/defect-harvest.mjs |
| `REQ-correctness-c4e3707b` | An overlay destination must exist in the isolated copy before its fixture is applied. | scripts/check-gate-poison-pills.mjs |
| `REQ-correctness-c4f5b266` | A parseable live model in a sentinel bucket is reported missing only if that bucket lacks a static entry or the model is strictly newer. | scripts/check-model-freshness.mjs |
| `REQ-correctness-c4fe6e2a` | Store-provenance metrics use all resolved outcomes without an additional count-based tail slice. | scripts/meta-assess.mjs |
| `REQ-correctness-c51d7a7b` | Floor probing rethrows the original 42883 error when the requested RPC signature exists. | scripts/lib/db/rpc.mjs |
| `REQ-correctness-c53fc0ac` | For nonempty runs with adjudications, pass-selection reward is acceptedOrFixed divided by total findings. | scripts/learning/backfill-outcomes.mjs |
| `REQ-correctness-c548ab4c` | Contrast parity delta requires exactly two distinct named contract themes and uses their declared order. | scripts/lib/visual/theme-parity.mjs |
| `REQ-correctness-c5536b8c` | The strict-failure predicate classifies parse-error and every diagnostic kind starting with unresolved as failures. | scripts/lib/lint/on-conflict.mjs |
| `REQ-correctness-c564d6b1` | Values of ok shipped-log, shipped-merges, and inflight measurements must match their respective value schemas. | scripts/lib/dashboard/schema.mjs |
| `REQ-correctness-c5757b28` | The Anthropic ping exits unsuccessfully when the first response content has no non-whitespace text. | scripts/anthropic-ping.mjs |
| `REQ-correctness-c5a5157c` | Self-family attribution returns null when either model family cannot be resolved. | scripts/lib/store/campaign.mjs |
| `REQ-correctness-c5d9bcd4` | Campaign completeness requires scored arms, not replicate or control arms. | scripts/lib/campaign/verdict.mjs |
| `REQ-correctness-c5fa3727` | Every terminal command reached by the check chain must have a matching poison-pill contract or an applicable exemption. | scripts/check-gate-poison-pills.mjs |
| `REQ-correctness-c66584a9` | Merged consumer aliases are unique and contain only 1 to 32 lowercase letters, digits, or hyphens. | scripts/lib/consumer-repos.mjs |
| `REQ-correctness-c6690b52` | Cache hit rates are zero when their input-token denominator is zero. | scripts/lib/audit/finding-assembly.mjs |
| `REQ-correctness-c687bddd` | When multiple triage predicates match, the router must select the most restrictive matched bucket according to A before C before D, and must select A when none match. | scripts/lib/security/triage-router.mjs |
| `REQ-correctness-c696642b` | Triage writes reject results with no findings to adjudicate. | scripts/write-ledger-entries.mjs |
| `REQ-correctness-c6e21696` | The clone updater fails dependency repair if package-lock.json is missing or npm ci fails. | scripts/update-auditloop.mjs |
| `REQ-correctness-c73268a7` | Database URL resolution loads the shared environment before reading database configuration. | scripts/lib/db/client.mjs |
| `REQ-correctness-c76601d2` | Explain-history rejects a missing or whitespace-only topic unless help is requested. | scripts/explain-history.mjs |
| `REQ-correctness-c786d15c` | The plans index uses the shared plan-status parser to classify non-summary documents. | scripts/generate-plans-index.mjs |
| `REQ-correctness-c7ae0af1` | Surface applicability uses the current URL pathname and query string, excluding its protocol and host. | scripts/persona-consistency-run.mjs |
| `REQ-correctness-c7b5862a` | Nonempty string deferred run identifiers are compacted before inclusion in debt entries. | scripts/lib/debt-capture.mjs |
| `REQ-correctness-c7c1bfa3` | Without an active Azure profile, a missing resolved OPENAI_API_KEY is an audit setup failure. | scripts/check-setup.mjs |
| `REQ-correctness-c7c33ea1` | Every added diff line is an adjacency anchor, including lines whose diff representation starts with three plus signs. | scripts/lib/audit/adjacency-detector.mjs |
| `REQ-correctness-c7f465a5` | The repo-root guard accepts the directory above the calling script's nearest scripts ancestor. | scripts/lib/assert-repo-root.mjs |
| `REQ-correctness-c83670c1` | Plan audit structured results accept only READY_TO_IMPLEMENT, NEEDS_REVISION, or SIGNIFICANT_GAPS as verdicts. | scripts/openai-audit.mjs |
| `REQ-correctness-c8611ada` | Candidate assertions contain between 8 and 200 characters. | scripts/lib/requirements/schema.mjs |
| `REQ-correctness-c86443b2` | The final result records the number of registered passes in _passes_total, even when no pass failed. | scripts/lib/audit/run-finalization.mjs |
| `REQ-correctness-c8684f37` | Session window counts use currentStart inclusive and now exclusive for current, and priorStart inclusive and currentStart exclusive for prior. | scripts/lib/store/persona.mjs |
| `REQ-correctness-c8788569` | Extension alternations are ordered longest-first to avoid matching a shorter extension prefix first. | scripts/lib/file-taxonomy.mjs |
| `REQ-correctness-c8bbe2bd` | Python import extraction ignores imports appearing inside comments or string literals. | scripts/lib/arch-intent/adapters/python.mjs |
| `REQ-correctness-c8dd7b92` | Test children receive the environment with the declared ambient provider-routing selectors removed. | scripts/run-tests.mjs |
| `REQ-correctness-c8e29fa2` | The requirements section includes only ledger entries whose status is active or absent. | scripts/lib/arm-eval/intent-context.mjs |
| `REQ-correctness-c99374f4` | The architecture orphan graph must retain resolved local static, type-only, and literal dynamic-import edges as caller-to-target relationships. | scripts/lib/arch-intent/adapters/js-ts.mjs |
| `REQ-correctness-c99f04ea` | Two-judge consensus must reject a grading sheet with duplicate blind_id values and exclude rows missing a judge or with an unrecognized label rather than assign them a consensus tier. | scripts/lib/solo-control/cheap-triager-validate.mjs |
| `REQ-correctness-c9d6719a` | A document-only gate accepts only id, kind, reason and optional statedIn and stated fields. | scripts/lib/gate-honesty/schema.mjs |
| `REQ-correctness-c9f5b3d2` | REDUCE merge groups reject unknown references, empty duplicate lists and references reused across merge groups. | scripts/lib/robustness.mjs |
| `REQ-correctness-c9f883e9` | Missing-from-static finding IDs are stable across permutations of the same provider's missing IDs. | scripts/check-model-freshness.mjs |
| `REQ-correctness-ca7e0478` | An explicitly failed run-count refresh makes cloud outcome synchronization report failure. | scripts/lib/outcome-sync.mjs |
| `REQ-correctness-cad1c7cd` | The ledger report states that surfaced findings create survivorship bias and that gate suppressions are not measured. | scripts/ledger-decompose.mjs |
| `REQ-correctness-caf1ff85` | The debt event result reader distinguishes unavailable or failed reads from a successful empty event history. | scripts/lib/store/debt.mjs |
| `REQ-correctness-cb169dbe` | Snapshots with unknown clustering coverage are reported as refused and are not written as cluster sets. | scripts/campaign.mjs |
| `REQ-correctness-cb233a04` | Balanced sample selection alternates true-positive and false-positive rows in input order, filling from either class when the other is exhausted. | scripts/lib/model-eval/adjudicator-executor.mjs |
| `REQ-correctness-cb7cb985` | Every row in a multi-row upsert must have the same set of defined columns. | scripts/lib/db/query.mjs |
| `REQ-correctness-cbd4df24` | Debt-health accepts zero as a numeric environment threshold and warns before falling back on non-finite values. | scripts/debt-health-check.mjs |
| `REQ-correctness-cc05f92e` | The tiered pipeline rejects runs with required subjects rather than silently ignoring them. | scripts/lib/audit/tiered-pipeline.mjs |
| `REQ-correctness-cc1f951e` | When reached and enabled, the surfaces-manifest check refuses the push if verification fails. | scripts/install-prepush-hook.mjs |
| `REQ-correctness-cc436b8b` | Finding metrics must use the canonical finding fingerprint to reconcile raw findings with survivors and suppressed findings. | scripts/lib/audit/orphan-metrics.mjs |
| `REQ-correctness-ccb6c75e` | Plan shadow generation receives the plan content as redactedContext and uses stageType audit-plan. | scripts/openai-audit.mjs |
| `REQ-correctness-cce3dc07` | Invalid staleness threshold arguments stop comparison and exit with status 2. | scripts/context-staleness.mjs |
| `REQ-correctness-ccfb609e` | Orphaned-pragma fingerprints incorporate the normalized path, pragma text and deduplication ordinal, but not the line number. | scripts/lib/audit/findings-pipeline.mjs |
| `REQ-correctness-cd23dfe0` | Finding metadata is populated before ledger suppression even when the merged ledger is empty. | scripts/lib/audit/finding-assembly.mjs |
| `REQ-correctness-cd57f841` | Coverage is reported only when the baseline cruise succeeds. | scripts/spikes/observed-graph-discovery-spike.mjs |
| `REQ-correctness-cd61d382` | A debt entry with deferredReason accepted-permanent requires an approver and a valid approvedAt datetime. | scripts/lib/schemas.mjs |
| `REQ-correctness-cd6a4246` | The control cohort must contain only seed-OFF runs explicitly marked seed-eligible. | scripts/cache-hitrate-check.mjs |
| `REQ-correctness-cd71226b` | Auth liveness is n/a when no storage state was supplied. | scripts/lib/nav/verify.mjs |
| `REQ-correctness-cd75ceac` | A declared arm's non-null config digest must match the expected digest for its snapshot to be complete. | scripts/lib/bakeoff/summary.mjs |
| `REQ-correctness-cd979515` | A trigger phrase is reported as a collision only when it is claimed by more than one skill. | scripts/lib/skill-description-lint.mjs |
| `REQ-correctness-cdbe7238` | OpenAI cost estimation uses the resolved model ID rather than the Azure deployment name. | scripts/lib/brainstorm/openai-adapter.mjs |
| `REQ-correctness-cdcb03c0` | Exact module resolution does not probe extensions or directory index files after a direct match fails. | scripts/lib/module-graph.mjs |
| `REQ-correctness-cddeab69` | Bandit updates reject non-finite or non-numeric rewards without changing arm statistics. | scripts/bandit.mjs |
| `REQ-correctness-cdfdeac4` | Rows without a commit SHA do not contribute to the distinct-code diversity count. | scripts/lib/model-ab-decision.mjs |
| `REQ-correctness-ce05e978` | A non-blocked brainstorm Gemini response with missing or whitespace-only text is labeled empty. | scripts/lib/brainstorm/gemini-adapter.mjs |
| `REQ-correctness-ce2d783d` | Missing summaries are retried in smaller groups while already present, trusted summaries are retained. | scripts/symbol-index/summarise.mjs |
| `REQ-correctness-ce726ce0` | A local registry accepts either an array or an object containing a repos array. | scripts/lib/consumer-repos.mjs |
| `REQ-correctness-ce7f29ef` | A failed cross-theme probe removes affected captured states for that device and records them in missingStates. | scripts/lib/visual/extract.mjs |
| `REQ-correctness-cee2a13b` | Occurrence matching tolerates CRLF and per-line edge whitespace differences but preserves whitespace within lines. | scripts/lib/vcs.mjs |
| `REQ-correctness-cf1941c4` | Extraction coverage counts each cruised eligible file at most once and excludes modules outside the eligible universe. | scripts/lib/symbol-index/graph-coverage.mjs |
| `REQ-correctness-cf2ab9d1` | Provider call timeouts are resolved using that provider's actual max-token ceiling unless an explicit timeout overrides them. | scripts/lib/brainstorm/depth-config.mjs |
| `REQ-correctness-cf2c01b2` | Forced reassessment includes recorded conflict peers in either direction and explicitly requested context in the classifier input. | scripts/lib/requirements/gap-challenge.mjs |
| `REQ-correctness-cf53e7e5` | The human-readable report calculates decision-window progress from compared runs, not total attempts. | scripts/tiered-shadow-report.mjs |
| `REQ-correctness-cf8fbf57` | Directory comparison accepts paths resolving to the same real directory, including symlink aliases. | scripts/lib/assert-repo-root.mjs |
| `REQ-correctness-cfb5ed6e` | Tier A/B false-positive rate counts false and plausible gradings over that arm's graded findings, or zero when it has none. | scripts/model-eval-auditor.mjs |
| `REQ-correctness-cfbbd7a3` | Session round allocation and append occur under the same per-session lock. | scripts/lib/brainstorm/session-store.mjs |
| `REQ-correctness-cfde86a8` | Final-review reasoning effort is normalized to low, medium or high, defaulting to high for other values. | scripts/lib/config.mjs |
| `REQ-correctness-d0079290` | An incremental refresh is promoted to full when a nonempty prior embedding identity differs from the new provenance. | scripts/symbol-index/refresh-mode.mjs |
| `REQ-correctness-d03eb045` | withAssertion marks clipped assertions uncheckable and retains prior checkability for a later complete assertion. | scripts/lib/requirements/schema.mjs |
| `REQ-correctness-d0b4b4fd` | A paired CLAUDE.md without a qualifying AGENTS.md import or valid root slim import produces an error finding. | scripts/check-context-drift.mjs |
| `REQ-correctness-d1066759` | The duplication detector receives untracked files as added files and renames with both current and previous paths. | scripts/lib/audit/duplication-pass.mjs |
| `REQ-correctness-d1458256` | A capture group is rejected when more than half its contracted nodes have unavailable provenance. | scripts/lib/visual/extract.mjs |
| `REQ-correctness-d152c5d6` | Semantic cluster coverage below the configured floor marks the cluster reading unknown and prevents that trigger from firing. | scripts/memory-health.mjs |
| `REQ-correctness-d15b3ad6` | Adjacency decision mapping creates findings only for keep decisions with matching evidence. | scripts/lib/audit/adjacency-report.mjs |
| `REQ-correctness-d17be14f` | Gap classification removes self-references and IDs outside the current candidate set from conflict links. | scripts/lib/requirements/gap-challenge.mjs |
| `REQ-correctness-d192b6b3` | Block-scalar descriptions use the first nonempty indented content line, not a following sibling field. | scripts/build-manifest.mjs |
| `REQ-correctness-d1a4f3a1` | Execution metadata preserves reducePassStatuses as a map from pass names to recognized reduce statuses. | scripts/lib/schemas.mjs |
| `REQ-correctness-d1c3931a` | When a required discovery generator fails outside shadow mode, the result must keep the captured generator outcomes and carry runStatus fallback_legacy with the failure as fallbackReason. | scripts/lib/audit/discovery-fallback.mjs |
| `REQ-correctness-d1cba15f` | The Nothing needs you headline is accepted only when total needs and unmeasured counts are both zero. | scripts/lib/dashboard/schema.mjs |
| `REQ-correctness-d1cd41ac` | A missing, nonfinite, or negative commit distance produces an unknown freshness verdict. | scripts/lib/upstream/commands.mjs |
| `REQ-correctness-d1edcb29` | Resolved model IDs containing a slash route to OpenRouter. | scripts/lib/arm-eval/producers/model-call.mjs |
| `REQ-correctness-d2c9cdf6` | Python lexical preprocessing preserves newline positions so extracted imports retain their physical line numbers. | scripts/lib/arch-intent/adapters/python.mjs |
| `REQ-correctness-d2cc188d` | The deterministic architecture fallback emits a MEDIUM finding for every mechanical boundary violation. | scripts/lib/audit/architecture-pass.mjs |
| `REQ-correctness-d2e27c54` | Reword pairings are ignored when the referenced prior no longer exists in scope or its assertion has changed since pairing. | scripts/lib/requirements/ledger.mjs |
| `REQ-correctness-d2e6d7e2` | Structured prompts require a string system prompt and a nonempty array of user messages with string content. | scripts/lib/audit/llm-helpers.mjs |
| `REQ-correctness-d3179dc7` | A scored symbol requires similarityScore, which may be null or a number between -1 and 1 inclusive. | scripts/lib/symbol-index-contracts.mjs |
| `REQ-correctness-d35bc554` | Orphan suspects include added, copied, or renamed HEAD paths and targets of imports removed by modified, deleted, or renamed callers. | scripts/lib/audit/orphan-introduced.mjs |
| `REQ-correctness-d37a347b` | Working-tree diff resolution compares tracked changes against the selected base and includes untracked nonignored files. | scripts/lib/audit/diff-scope-resolver.mjs |
| `REQ-correctness-d3905bcc` | The flag detector treats a detected assertKnownFlags call with a sliced argv and no explicit from option as unguarded. | scripts/check-cli-flags.mjs |
| `REQ-correctness-d3af41f5` | A domain summary cache hit requires a positive prior symbol count and a count change no greater than 20 percent. | scripts/symbol-index/summarise-domains.mjs |
| `REQ-correctness-d3b19ce6` | The upsert analyzer reports a nullable-conflict-key finding for each conflict-target column classified nullable. | scripts/lib/lint/on-conflict.mjs |
| `REQ-correctness-d3c408bc` | Audited run identity is marked verified only when audited_tree is non-null and supplies the identity. | scripts/lib/store/campaign.mjs |
| `REQ-correctness-d3da35a6` | When total raw findings are positive, a gradeable generator fails if its aggregate malformed-to-raw ratio is at least 0.34. | scripts/verify-anchor-contract.mjs |
| `REQ-correctness-d45d7990` | The triage CLI validates its report against the report schema before rendering or writing it. | scripts/security-triage.mjs |
| `REQ-correctness-d49f9783` | Contracted nodes start with unavailable provenance before CDP collection is attempted. | scripts/lib/visual/extract.mjs |
| `REQ-correctness-d4a163b0` | Each existing canonical Markdown reference has a sync target for every skill registered as its expected consumer, even when the target is absent. | scripts/sync-shared-audit-refs.mjs |
| `REQ-correctness-d4d57df2` | Final-review shadow campaign controls with envelopeScope 'gap' produce a semantic validation issue. | scripts/lib/comparison/controls.mjs |
| `REQ-correctness-d4dbaede` | Each gate exemption must have a nonblank reason, a real calendar date and a recognized date source. | scripts/check-gate-poison-pills.mjs |
| `REQ-correctness-d514271d` | Shared-stage attribution rejects explicit arm tags and derives membership from canonical arm stage declarations. | scripts/lib/audit-arms.mjs |
| `REQ-correctness-d5187655` | A missing ledger is reported as unavailable with reason clean-checkout-sandbox, not as an available empty ledger. | scripts/lib/debt-ledger.mjs |
| `REQ-correctness-d5317be9` | By default, an explicit push range must use the unique merge base of the supplied base and head. | scripts/lib/push-range.mjs |
| `REQ-correctness-d591e6ca` | A graded blind ID absent from the worksheet state causes manifest generation to fail. | scripts/cheap-triager-validate.mjs |
| `REQ-correctness-d5c47858` | A review rejects any non-null role other than adjudicator-only. | scripts/gemini-review.mjs |
| `REQ-correctness-d5e41108` | H2 headings inside fenced code blocks are not treated as sections by the drift checker. | scripts/check-context-drift.mjs |
| `REQ-correctness-d5fb6be2` | Required context subjects are excluded from changed-source required and examined counts. | scripts/lib/audit/file-coverage.mjs |
| `REQ-correctness-d6b449e4` | React Router discovery treats a present dynamic route path as a parameter rather than a pathless layout. | scripts/lib/nav/adapters/react-router.mjs |
| `REQ-correctness-d6d83303` | For an undeclared entry point, navigation attribution collects declared containment ancestors reachable within 12 edges. | scripts/lib/nav/model.mjs |
| `REQ-correctness-d6e59c05` | Unexpected Git ancestry-check failures propagate instead of being classified as unrelated commits. | scripts/defect-harvest.mjs |
| `REQ-correctness-d7789302` | Subject-file collection includes backend, frontend, shared, route, and service paths without duplicates. | scripts/lib/audit-scope.mjs |
| `REQ-correctness-d7953145` | An override entry must specify a decision or replacement assertion; a note alone is invalid. | scripts/lib/requirements/schema.mjs |
| `REQ-correctness-d79f2f34` | Degenerate adjudicator baselines score both constant classifiers against the labels of the supplied sample. | scripts/lib/model-eval/adjudicator-executor.mjs |
| `REQ-correctness-d7eb1858` | Ground-truth reads require a repository ID and validate it as a repository row ID when cloud storage is enabled. | scripts/lib/store/model-ab.mjs |
| `REQ-correctness-d7ecff1a` | The audit.passStats writer refuses a missing, non-integer, or non-positive round without calling the store writer. | scripts/lib/audit-store-writers.mjs |
| `REQ-correctness-d7ede9f2` | When launchNamesDsn is true, only the top local layer contributes database-group keys. | scripts/lib/shared-cloud-config.mjs |
| `REQ-correctness-d7f8d47b` | A classification envelope requires sonarType, effort, sourceKind and sourceName. | scripts/lib/schemas.mjs |
| `REQ-correctness-d80b284d` | Audit pass totals group rows by pass name, count each row as a run, and sort groups by descending run count. | scripts/lib/dashboard/collect-telemetry.mjs |
| `REQ-correctness-d8129cce` | Ledger decomposition reads findings for the requested audit run stage type, defaulting to audit-code. | scripts/ledger-decompose.mjs |
| `REQ-correctness-d82626bc` | Finalization validates the composed result before returning it. | scripts/lib/audit/run-finalization.mjs |
| `REQ-correctness-d85e9a8e` | A successful replay result has measured true only when sampleSize is a finite number greater than zero. | scripts/learning/replay.mjs |
| `REQ-correctness-d879a3db` | Import closure follows resolvable static imports and string-literal dynamic imports transitively. | scripts/lib/module-graph.mjs |
| `REQ-correctness-d890b7b8` | Extraction reports expectedStates as the number of devices multiplied by the number of effective themes. | scripts/lib/visual/extract.mjs |
| `REQ-correctness-d892236a` | An arm receives credit only for its own finding with a terminal accepted or severity_adjusted outcome. | scripts/lib/campaign/verdict.mjs |
| `REQ-correctness-d89ee62d` | The duplicates CLI requests one more cluster than the limit to detect truncation. | scripts/symbol-index/duplicates.mjs |
| `REQ-correctness-d8b73340` | Recovery accepts journals without a version but rejects journals with an unrecognized explicit version. | scripts/lib/install/transaction.mjs |
| `REQ-correctness-d8bbe0f1` | The line-anchor instruction requires exact post-change source quotes and forbids truncating quotes longer than 400 characters. | scripts/lib/prompt-seeds.mjs |
| `REQ-correctness-d8ed314d` | The production judge validates parsed model responses against the judge pass schema before accepting them. | scripts/lib/arm-eval/judge.mjs |
| `REQ-correctness-d8f0346d` | The default repository root for schema checks is resolved from the module location rather than the process working directory. | scripts/lib/db/schema-realization.mjs |
| `REQ-correctness-d8f954a0` | A debt entry cannot name its own topicId as supersededBy. | scripts/lib/schemas.mjs |
| `REQ-correctness-d909c3af` | A criterion is marked skipped only when it has matching tests and all of them are skipped. | scripts/lib/playwright-runner.mjs |
| `REQ-correctness-d95bbd6b` | A hard-negative probe with any record at or above a candidate threshold contributes one false positive to precision. | scripts/lib/arch-memory/calibrate.mjs |
| `REQ-correctness-d964c8d3` | A snapshot is complete only if every required scored arm has a live run and no live run for that arm reports an error. | scripts/lib/campaign/verdict.mjs |
| `REQ-correctness-d97e9e69` | Incident rephrasing uses model output only when it contains one to three failure-mode strings of 20 to 200 characters. | scripts/lib/neighbourhood-query.mjs |
| `REQ-correctness-d9e68c94` | Active exclusions filter cohort arm runs without duplicating runs that match multiple exclusions. | scripts/lib/store/campaign.mjs |
| `REQ-correctness-d9f102e8` | A parsed verdict requires a nonempty worksheet row ID and confidence between zero and one inclusive. | scripts/lib/campaign/adjudicate.mjs |
| `REQ-correctness-d9fb3101` | When both thresholds are selected, the extend threshold is strictly below the reuse threshold. | scripts/lib/arch-memory/calibrate.mjs |
| `REQ-correctness-da2686fd` | Tool findings are filtered to the normalized audited file set before being returned. | scripts/lib/linter.mjs |
| `REQ-correctness-da47d19b` | Usage aggregation validates events and groups them by run ID, role, arm ID, and candidate reference. | scripts/lib/model-eval/cost.mjs |
| `REQ-correctness-daf2d92c` | GitHub origin lookup runs in the target repo directory rather than the caller's working directory. | scripts/check-setup.mjs |
| `REQ-correctness-db15dcef` | Arm-set validation reports duplicate arm IDs and requires at least two scored arms. | scripts/lib/comparison/arms.mjs |
| `REQ-correctness-db57c99c` | Each mapped Python file is indexed under its most-specific matching source root. | scripts/lib/arch-intent/adapters/python.mjs |
| `REQ-correctness-db7bb192` | resolveReferenceExtension returns an extension only for paths classified as source or declarative. | scripts/lib/plan-paths.mjs |
| `REQ-correctness-db8809b1` | When orphan scope eligibility reports changed files but zero eligible files, the pass returns SKIPPED_INELIGIBLE. | scripts/lib/audit/orphan-pass.mjs |
| `REQ-correctness-dbf0292e` | The rmSync site finder recognizes supported named imports and local aliases of imported fs module properties. | scripts/lib/find-rmsync-sites.mjs |
| `REQ-correctness-dc032c8d` | Version comparison prefers newer major and minor versions before applying SKU, preview, and date tie-breaks. | scripts/lib/model-resolver.mjs |
| `REQ-correctness-dc159798` | Added skill content beginning with ++ is treated as hunk content rather than a diff file header. | scripts/check-gate-contracts.mjs |
| `REQ-correctness-dc26e2d7` | Cited-path resolution must prefer an exact inventory match over suffix matches. | scripts/lib/repo-inventory.mjs |
| `REQ-correctness-dc2fa21e` | Unified working-tree diffs use zero context lines and return a failure rather than a truncated success on buffer overflow. | scripts/lib/vcs.mjs |
| `REQ-correctness-dc321c80` | Among near-best arms, the decision ranks by cost per diff, recipients, repeats, then arm ID. | scripts/lib/solo-control/scoring.mjs |
| `REQ-correctness-dc8d2029` | Project tool results retain individual project statuses and aggregate them using the worst tool state. | scripts/lib/linter.mjs |
| `REQ-correctness-dca37153` | An absent, unreadable, or malformed bundle manifest yields no bundle stamp rather than a current-version claim. | scripts/lib/upstream/commands.mjs |
| `REQ-correctness-dcef40cb` | Normalized compiler errors have HIGH severity and BUG classification. | scripts/lib/linter.mjs |
| `REQ-correctness-dcf34bfe` | Findings without matching loci count as unmatchable rather than primary-only or shadow-only. | scripts/lib/finding-match.mjs |
| `REQ-correctness-dcf76427` | The subprocess runner parses each nonempty stdout line as JSON, including a final line without a newline. | scripts/lib/subprocess.mjs |
| `REQ-correctness-dd3689de` | DB suite exemptions must name scanned tests that mention AUDIT_DB_TEST_URL and provide a nonblank reason. | scripts/check-db-suite-enrolment.mjs |
| `REQ-correctness-dd4dcff1` | Clustering returns unknown coverage and no clusters when there are no findings. | scripts/lib/campaign/adjudicate.mjs |
| `REQ-correctness-ddc1491d` | sha256Hex returns the full SHA-256 digest in lowercase hexadecimal. | scripts/lib/canonical-hash.mjs |
| `REQ-correctness-ddc35494` | The finding embedding-space descriptor includes both the resolved provenance ID and the dimension. | scripts/lib/embed-text.mjs |
| `REQ-correctness-ddd5c87b` | Malformed percent-encoding in a dashboard request path receives HTTP 400. | scripts/lib/dashboard/serve.mjs |
| `REQ-correctness-dddb2576` | Citation comparison removes trailing carriage returns and trailing spaces or tabs from each line before comparing excerpts. | scripts/lib/doc-citations.mjs |
| `REQ-correctness-dde65f61` | Injected banner lines use // for .mjs, .js and .cjs destinations and # for .sh, .bash and .py destinations. | scripts/lib/sync-banner.mjs |
| `REQ-correctness-de1621a4` | Tool finding IDs use a single run-wide counter regardless of severity. | scripts/lib/audit/finding-assembly.mjs |
| `REQ-correctness-de183134` | The shadow-window oracle counts only complete rows with numeric eligible counts and a positive eligible count on at least one side. | scripts/lib/gate-honesty/oracles.mjs |
| `REQ-correctness-de21e8c2` | A nonempty class theme or attribute theme returns false when its target selector matches no element. | scripts/lib/visual/extract.mjs |
| `REQ-correctness-de32a763` | Gate IDs are unique within each validated contract, including across document-only and executable gates. | scripts/lib/gate-honesty/schema.mjs |
| `REQ-correctness-de8c4818` | A dedup replacement with changed severity receives a fresh ID from the new severity's counter. | scripts/lib/audit/finding-assembly.mjs |
| `REQ-correctness-deab2aaf` | The local test container image matches the CI db-suite service image. | scripts/db-test-container.mjs |
| `REQ-correctness-decb9e14` | The gate-contract checker validates both skill contracts and CLI gate contracts before reporting success. | scripts/check-gate-contracts.mjs |
| `REQ-correctness-deea076c` | Geometry drift is not emitted when matched nodes have different recorded undefined-element sequences. | scripts/lib/visual/theme-parity.mjs |
| `REQ-correctness-df54a823` | The Stage 0 blame adapter returns null when the base reference or cached base content is unavailable. | scripts/lib/audit/stage0-relevance-context.mjs |
| `REQ-correctness-df736ec4` | File-hash computation normalizes backslashes in manifest keys to forward slashes. | scripts/lib/sync-manifest.mjs |
| `REQ-correctness-dfbe29c0` | The diversity count unions prospective default-variant finding and cost rows by distinct commit SHA and stage type. | scripts/lib/model-ab-decision.mjs |
| `REQ-correctness-dfcb2ede` | When no code-flow terminal is available, a sink resolves from result locations only if exactly one physical location is present. | scripts/lib/security/sarif.mjs |
| `REQ-correctness-e048af19` | Only verified realized-schema results are cached; behind and indeterminate results are not cached. | scripts/lib/db/schema-realization.mjs |
| `REQ-correctness-e086754e` | A contradictory gap assessment names at least one conflicting requirement ID. | scripts/lib/requirements/schema.mjs |
| `REQ-correctness-e096fc45` | Navigation inventory entries with string IDs appear as discovered destinations even when they have no inbound edges. | scripts/lib/nav/model.mjs |
| `REQ-correctness-e103998c` | Debt review uses authoritative entries and local-ledger budgets when constructing the review ledger. | scripts/debt-review.mjs |
| `REQ-correctness-e10f480a` | Reachability queries restrict results to the requested repo and time window and cap sessions per persona before the overall 500-row limit. | scripts/lib/store/persona.mjs |
| `REQ-correctness-e11747bf` | A cohort run must supply comparisonId and armId together or omit both. | scripts/lib/store/model-eval.mjs |
| `REQ-correctness-e1484ed5` | Promotion rejects a snapshot if its live arms resolve no revision or more than one distinct revision. | scripts/lib/campaign/promote.mjs |
| `REQ-correctness-e16673bf` | Usage event construction requires pricingModel and prices usage against it rather than the deployment ID. | scripts/lib/model-eval/cost.mjs |
| `REQ-correctness-e18460e7` | A truncated duplicates page reports a null total; an untruncated page reports its cluster count as the total. | scripts/symbol-index/duplicates.mjs |
| `REQ-correctness-e1bfb2fe` | Source-reading predicates obtain source using the sink's repo-relative path rather than the primary location. | scripts/lib/security/predicates.mjs |
| `REQ-correctness-e1e2c962` | If no local layer names a DSN and launchNamesDsn is false, DB group keys merge individually by layer precedence. | scripts/lib/shared-cloud-config.mjs |
| `REQ-correctness-e206539c` | Drift and duplicate-cluster adapters preserve FLOOR_UNSUPPORTED and attach the original error as cause. | scripts/lib/store/arch/neighbourhood.mjs |
| `REQ-correctness-e22e4469` | A missing `allowedDeps` field in a valid architecture-intent configuration must be represented as null rather than as an empty dependency map. | scripts/lib/arch-intent/load-config.mjs |
| `REQ-correctness-e2632872` | Arms with no agent verdicts do not create calibration-sample shortfalls. | scripts/lib/campaign/verdict.mjs |
| `REQ-correctness-e2962014` | Nav route metadata is bound to a source file only when that file has exactly one discovered destination. | scripts/nav-audit.mjs |
| `REQ-correctness-e2979d95` | When a within-arm threshold is supplied, clustering also matches pairs of findings within each arm at that threshold. | scripts/lib/campaign/adjudicate.mjs |
| `REQ-correctness-e29b1932` | A HIGH finding mapped to multiple distinct purposes contributes its count to each purpose only once. | scripts/lib/dashboard/collect-telemetry.mjs |
| `REQ-correctness-e2d099c6` | Every declared corpus case file must match a changed diff file after path normalization. | scripts/lib/model-eval/known-defect-corpus.mjs |
| `REQ-correctness-e2de6432` | Admitted Python files are routed to the Python stage rather than parsed by ts-morph. | scripts/symbol-index/extract.mjs |
| `REQ-correctness-e2f5f782` | Transcript construction accepts only plan and code audit modes. | scripts/lib/audit/transcript.mjs |
| `REQ-correctness-e3003281` | When no fork information is supplied, requirement freshness is checked against files on disk. | scripts/lib/requirements/context.mjs |
| `REQ-correctness-e3458ce8` | List extraction requires at least two distinct quoted path-shaped tokens. | scripts/lib/audit/finding-verification.mjs |
| `REQ-correctness-e3ab9b51` | clampConfigNumber returns the fallback for unset, empty, or whitespace-only input. | scripts/lib/config.mjs |
| `REQ-correctness-e3dae1f9` | Unread changed lines for partial renders are measured against the union of ranges rendered by completed passes. | scripts/lib/audit/file-coverage.mjs |
| `REQ-correctness-e4013c6d` | Check mode exits with status 1 when a registered canonical is missing or a discovered target differs from its rendered canonical. | scripts/sync-shared-audit-refs.mjs |
| `REQ-correctness-e40d3a19` | Symbol matching ignores case and treats backslashes and forward slashes as equivalent in file paths. | scripts/lib/arch-memory/calibrate.mjs |
| `REQ-correctness-e469a344` | The Azure Claude limits probe uses the SDK backend to obtain HTTP response headers. | scripts/azure-limits.mjs |
| `REQ-correctness-e4b0c246` | Preflight, tier, and shard selection modes cannot be combined with one another or with forwarded arguments. | scripts/run-tests.mjs |
| `REQ-correctness-e4fbd517` | Code-audit shadow passes are derived from the baseline prompt names excluding mechanical waves. | scripts/lib/audit-shadow.mjs |
| `REQ-correctness-e59c2fb1` | Adjudicator ground truth is queried using the resolved repository storage row ID, not the repository UUID. | scripts/lib/model-eval/executors.mjs |
| `REQ-correctness-e5a615ec` | An auditor child exit of zero without a parseable result containing a verdict field is classified as terminal. | scripts/lib/model-eval/executors.mjs |
| `REQ-correctness-e62249b7` | Each pass returns zero-valued usage fields when no usage was captured. | scripts/lib/audit/duplication-pass.mjs, scripts/lib/audit/adjacency-pass.mjs |
| `REQ-correctness-e62bd9a5` | Gate 3 fails on stale command paths only when their source tails are owned according to the consumer manifest. | scripts/lib/sync-isolation-verify.mjs |
| `REQ-correctness-e6476c73` | Local .env stack composition gives the first layer defining a non-DB key precedence, including when its value is empty. | scripts/lib/shared-cloud-config.mjs |
| `REQ-correctness-e67ca09a` | Superseding a prior run requires a comparisonId and armId. | scripts/lib/store/model-eval.mjs |
| `REQ-correctness-e680a474` | No-brainer clusters sort by descending occurrence count, then by most recent last-seen time. | scripts/learning/weekly-review.mjs |
| `REQ-correctness-e69f646a` | Local telemetry aliases contain 1 to 32 lowercase letters, digits or hyphens. | scripts/lib/consumer-repos.mjs |
| `REQ-correctness-e6b298eb` | The cloud shadow report deduplicates resolved repositories by UUID before querying and counting them. | scripts/tiered-shadow-report.mjs |
| `REQ-correctness-e74b9411` | Navigation destination IDs are namespaced by their source app root, except for modal-trigger edge IDs. | scripts/lib/nav/extract.mjs |
| `REQ-correctness-e759abc7` | Range resolution resolves HEAD before resolving an explicit base or deriving an inferred parent. | scripts/lib/worktree-identity.mjs |
| `REQ-correctness-e75e489b` | A nonempty finding comparison below the coverage floor returns an unknown verdict. | scripts/lib/finding-match.mjs |
| `REQ-correctness-e784f1d2` | A populated error parameter naming something other than reasoning_effort prevents the parameter-removal retry. | scripts/lib/brainstorm/openai-adapter.mjs |
| `REQ-correctness-e791ebb3` | Language normalization returns a value from the canonical language list, using other for unknown inputs. | scripts/lib/config.mjs |
| `REQ-correctness-e7aaf771` | Description budget checks report descriptions longer than 1024 characters as over budget. | scripts/lib/skill-description-lint.mjs |
| `REQ-correctness-e7fcd17a` | A live arm's shadowError takes precedence over its error when promotion classifies the arm. | scripts/lib/campaign/promote.mjs |
| `REQ-correctness-e8399fe6` | Automatic selection and drift lint use branch-owned changed files, excluding changes attributed to merges from the default branch. | scripts/check-plan-status.mjs |
| `REQ-correctness-e87f2731` | Evidence normalization returns missing with null evidence fields for null or non-object input. | scripts/lib/schemas.mjs |
| `REQ-correctness-e8b07ef4` | An executable gate's stated claim must occur verbatim in its statedIn file after CRLF is normalized to LF on both sides. | scripts/lib/gate-honesty/schema.mjs |
| `REQ-correctness-e8b65e1a` | File-hash computation excludes scripts/.sync-manifest.json, including a backslash-separated input spelling. | scripts/lib/sync-manifest.mjs |
| `REQ-correctness-e8f53948` | A persisted nav verification result must not be returned as live data when its contract digest differs from the current expected digest or its tool version differs from `NAV_VERIFY_TOOL_VERSION`. | scripts/lib/nav/verify-store.mjs |
| `REQ-correctness-e9129b11` | The version-contract bundle resolves the core and architecture entries with core assets and shippable migrations. | scripts/lib/sync-inventory.mjs |
| `REQ-correctness-e927dc72` | Numbered response lines are mapped to their corresponding input positions, ignoring indices outside the batch. | scripts/symbol-index/summarise.mjs |
| `REQ-correctness-e931f602` | Parsed reference table entries report an error unless their paths start with references/ or examples/. | scripts/lib/skill-refs-parser.mjs |
| `REQ-correctness-e9613979` | Documentation citations ending in sentence punctuation are extracted without the punctuation. | scripts/check-docs-refs.mjs |
| `REQ-correctness-e9844108` | Gate 4 requires each listed library to import and expose its specified exports in the consumer. | scripts/lib/sync-isolation-verify.mjs |
| `REQ-correctness-ea2aad32` | Missing or non-finite RPC similarity is returned as null with scored=false, not as a numeric zero. | scripts/lib/neighbourhood-query.mjs |
| `REQ-correctness-ea78c235` | A completed wave with some but not all paths eligible is recorded as partial with eligible and changed counts. | scripts/lib/audit/wave-eligibility.mjs |
| `REQ-correctness-ea867889` | Recognized affected paths are stored using the manifest key after separator normalization and upstream-to-destination mapping. | scripts/lib/upstream/commands.mjs |
| `REQ-correctness-ea8b1be4` | Word-overlap matching does not alias an unmatched candidate when all its newly covered provenance files were judged by the pairing pass. | scripts/lib/requirements/ledger.mjs |
| `REQ-correctness-eaa3aa8d` | A valid batch-shaped entry that is not a complete ruling is classified as incomplete rather than unrecognised. | scripts/lib/ledger.mjs |
| `REQ-correctness-eab61f55` | A run with zero raw findings is classified as ungradeable rather than a contract failure or acceptance. | scripts/verify-anchor-contract.mjs |
| `REQ-correctness-eac06bb0` | Review rows use per-finding events to determine terminal outcomes, including findings outside complete snapshot clusters. | scripts/lib/dashboard/collect-campaigns.mjs |
| `REQ-correctness-eacc25d0` | Ambiguity report pagination uses both the old hash and mapping row ID so page boundaries do not skip equal-hash rows. | scripts/lib/store/persona-outcomes-hash-backfill.mjs |
| `REQ-correctness-ead86bdb` | Upstream comparison reports current only when its stale, missing, and rejected lists are all empty. | scripts/lib/sync-manifest.mjs |
| `REQ-correctness-ead86f6b` | Outside dry runs, a finding with no resolved citation receives an unverifiable needs_triage verdict. | scripts/campaign.mjs |
| `REQ-correctness-eafd65e9` | Lifecycle updates recheck eligibility against the ledger entry under lock before changing remediation state. | scripts/lib/ledger.mjs |
| `REQ-correctness-eb27b4ea` | A capture group fails if the custom-element upgrade state cannot be read. | scripts/lib/visual/extract.mjs |
| `REQ-correctness-eb2897ea` | A changed enforcement-verb line in a contracted skill must be reported as undispositioned unless every verb occurrence lies in a matching `stated` substring or the whole line is explicitly ignored. | scripts/lib/gate-honesty/verb-pattern.mjs |
| `REQ-correctness-eb2f41f0` | Grounding matches identifiers at identifier boundaries rather than as substrings of longer identifiers. | scripts/lib/audit/finding-grounding.mjs |
| `REQ-correctness-eb59e912` | Target extraction does not treat ordinary same-page anchors, javascript, mailto or tel hrefs as usable navigation targets. | scripts/lib/nav/verify.mjs |
| `REQ-correctness-eba04143` | The coverage gate assesses measurement freshness using coverage.measuredAt rather than the envelope file's modification time. | scripts/arch-coverage-gate.mjs |
| `REQ-correctness-ebc26a22` | If a verified effective deployment differs from the highest-precedence file value, the doctor returns exit code 8 instead of success. | scripts/azure-doctor.mjs |
| `REQ-correctness-ecb5895b` | Home measurements reject IDs outside the registered measurement IDs and the permitted consumer row ID pattern. | scripts/lib/dashboard/schema.mjs |
| `REQ-correctness-ecef558a` | Every valid probe has an id, an intent, and a relation of reuse, extend, or none. | scripts/lib/arch-memory/calibrate.mjs |
| `REQ-correctness-ecf0f122` | Ownership-classification degradation is emitted as a structured ownership record when a degradation warning is available. | scripts/symbol-index/extract.mjs |
| `REQ-correctness-ecf4010f` | A nonliteral citation is resolved only when repository inventory matching returns an exact or unique suffix match. | scripts/lib/plan-paths.mjs |
| `REQ-correctness-ed2ec9ba` | A run status is incomplete when any durable write is lost or spilled, or when the local ledger write error is defined. | scripts/lib/audit/run-persistence.mjs |
| `REQ-correctness-ed4e9418` | Azure route lineage is labeled operator-attested and its pricing sentinel is resolved when the route is resolved. | scripts/lib/model-eval/route-catalog.mjs |
| `REQ-correctness-ed5111d7` | Ledger entry writes normalize classification and reject entries that fail persisted-entry validation. | scripts/lib/debt-ledger.mjs |
| `REQ-correctness-ed8a2438` | When fewer extraction runs succeed than requested, high-confidence candidates are downgraded to medium. | scripts/lib/requirements/extract.mjs |
| `REQ-correctness-ee160573` | Drift checks pair AGENTS.md and CLAUDE.md only when they reside in the same directory. | scripts/check-context-drift.mjs |
| `REQ-correctness-ee25dfc4` | Dependency install outcomes are verified by rechecking package manifests, regardless of the package manager's exit status. | scripts/lib/install/deps.mjs |
| `REQ-correctness-ee2f58ea` | Flow node IDs are unique within a valid manifest. | scripts/lib/dashboard/schema.mjs |
| `REQ-correctness-ee52ad6b` | A non-trust-safety purpose is marked na when HIGH attribution is unavailable or it has no mapped domains. | scripts/lib/dashboard/collect-telemetry.mjs |
| `REQ-correctness-eea17308` | Review requires the absolute parent-variant posterior mean difference to exceed twice the sum of their posterior standard deviations. | scripts/evolve-prompts.mjs |
| `REQ-correctness-eea739fe` | A timed-out required install with packages still missing returns 'timed-out' rather than 'failed'. | scripts/lib/install/deps.mjs |
| `REQ-correctness-eec0ee09` | Mitigation references must contain a nonempty ref and an allowed kind, and must not contain extra fields. | scripts/lib/memory-paths.mjs |
| `REQ-correctness-eedcdb6a` | Orphaned event-pragma findings require advisory enforcement and a nonnegative integer dedupe ordinal. | scripts/lib/schemas.mjs |
| `REQ-correctness-ef0c3f61` | Requirement IDs use REQ-<kind>-<hash8>, where kind is an allowed requirement kind and hash8 is eight lowercase hexadecimal characters. | scripts/lib/requirements/schema.mjs |
| `REQ-correctness-ef18bb9e` | Dependency fingerprints include the four dependency maps, peerDependenciesMeta, both bundled-dependency spellings, overrides, and engines. | scripts/lib/dependency-identity.mjs |
| `REQ-correctness-ef2d8fed` | Setting the active embedding model rejects empty, whitespace-padded, non-string, and sentinel model IDs. | scripts/lib/store/arch/snapshots.mjs |
| `REQ-correctness-ef407a50` | A branch tag qualifies a file only when the quoted tag immediately follows an accepted path with whitespace between them. | scripts/plan-file-coverage-check.mjs |
| `REQ-correctness-efa7c2a9` | A dependency is considered installed only if its package.json exists under the consumer's node_modules directory. | scripts/lib/install/deps.mjs |
| `REQ-correctness-efbaf794` | Python module-name collisions are reported and resolve deterministically to the first sorted file. | scripts/lib/arch-intent/adapters/python.mjs |
| `REQ-correctness-efd878e0` | A nonboolean or missing manifest sourceDirty value is treated as unknown rather than clean. | scripts/lib/upstream/commands.mjs |
| `REQ-correctness-effec52b` | Diff scope records both the change count before source-extension filtering and the eligible count afterward. | scripts/lib/audit/diff-scope-resolver.mjs |
| `REQ-correctness-f04d12be` | Each plan bucket is sorted by parsed date descending, with unparseable dates last and paths breaking timestamp ties. | scripts/lib/dashboard/collect-reference.mjs |
| `REQ-correctness-f0698451` | String comparison uses locale-independent UTF-16 code-unit ordering. | scripts/lib/text-normalize.mjs |
| `REQ-correctness-f071c2ab` | Omission findings hydrate triggerAnchor; other findings hydrate anchor. | scripts/lib/audit/diff-path-map.mjs |
| `REQ-correctness-f081a570` | A fenced block closes only on a fence with the opening character, at least the opening length, and only whitespace afterward. | scripts/lib/markdown-fence-tracker.mjs |
| `REQ-correctness-f0828568` | Unknown audit-depth values are returned as unclassified, while an absent audit-depth field remains absent. | scripts/lib/commit-trailers.mjs |
| `REQ-correctness-f0c5dffb` | When code rendering supplies no statistics, envelope accounting marks code truncation as unmeasured. | scripts/lib/final-review/envelope.mjs |
| `REQ-correctness-f0c766e0` | A poison-pill contract whose command is unreachable from the check chain fails reconciliation. | scripts/check-gate-poison-pills.mjs |
| `REQ-correctness-f0ea8be4` | Shadow overlap is calculated separately for each run and does not measure cross-run overlap. | scripts/lib/model-eval/shadow-overlap.mjs |
| `REQ-correctness-f14ded51` | Scope merging does not add a scope path whose normalized form duplicates a plan path or an earlier scope path. | scripts/lib/plan-paths.mjs |
| `REQ-correctness-f168548e` | Audit target tree and commit identity are captured before either code-audit pipeline starts. | scripts/openai-audit.mjs |
| `REQ-correctness-f1780720` | Profile extensions are obtained from the corresponding taxonomy language entry. | scripts/lib/language-profiles.mjs |
| `REQ-correctness-f1811554` | The final summary envelope is complete exactly when no eligible symbols remain unsummarised. | scripts/symbol-index/summarise.mjs |
| `REQ-correctness-f1a30ec7` | Each deprecated remap whose source ID appears in any live provider catalog produces a premature-remap finding. | scripts/check-model-freshness.mjs |
| `REQ-correctness-f1d945bd` | A cloud-enabled friction upsert that reports fewer than one written row must throw rather than report a successful mirror write. | scripts/lib/store/friction.mjs |
| `REQ-correctness-f20f89b6` | Findings from every registered pass enter the common merge and deduplication path. | scripts/lib/audit/finding-assembly.mjs |
| `REQ-correctness-f22c7448` | Git grep pragma records accept either a NUL or a colon immediately after the numeric line field. | scripts/lib/duplicate-justification-pragma.mjs |
| `REQ-correctness-f235bfd2` | Extraction exhaustivity compares the sum of the named extraction edge buckets with the total cruised edge count. | scripts/lib/symbol-index/graph-coverage.mjs |
| `REQ-correctness-f25a9b2c` | Ground truth deduplicates eligible rows by fingerprint before applying the cursor and limit. | scripts/lib/store/model-ab.mjs |
| `REQ-correctness-f26b6e7e` | The judge prompt labels outputs opaquely and does not add the label-to-arm mapping. | scripts/lib/arm-eval/judge.mjs |
| `REQ-correctness-f33e4fe1` | Persona outcomes are unmeasured unless all four open and pending-verification counts are non-negative safe integers after numeric-string conversion. | scripts/lib/dashboard/collect-telemetry.mjs |
| `REQ-correctness-f3430877` | The friction fingerprint must depend on the normalized description and sorted scope tags, not their input order. | scripts/lib/memory-paths.mjs |
| `REQ-correctness-f37d94da` | A malformed criterion clears the pending criterion so subsequent nested setup or assertion bullets cannot attach to it. | scripts/lib/plan-criteria-parser.mjs |
| `REQ-correctness-f3c2e28f` | The bundle version hashes sorted skill file identity and hash records together with the manifest schema version. | scripts/build-manifest.mjs |
| `REQ-correctness-f3fecf89` | Probe-set hashes are insensitive to object key order but preserve array order. | scripts/lib/arch-memory/calibrate.mjs |
| `REQ-correctness-f40476aa` | When a banner is inserted into a file with a leading shebang, the shebang remains above the banner. | scripts/lib/sync-banner.mjs |
| `REQ-correctness-f44eeaf6` | Worktree and index tree helpers accept only lowercase 40- or 64-hex tree IDs. | scripts/lib/vcs.mjs |
| `REQ-correctness-f456c5f8` | Spend projection uses the candidate reference as the arm ID when a cost row has no arm ID. | scripts/lib/model-eval/cost.mjs |
| `REQ-correctness-f466d13b` | Visual contracts reject unknown fields at the top level and in surfaces, token sources, themes, theme-apply modes and reach steps. | scripts/lib/visual/schema.mjs |
| `REQ-correctness-f485db3e` | Semgrep binary unavailability and scan tool errors both require manual verification and have distinct evidence values. | scripts/security-memory/incident-status.mjs |
| `REQ-correctness-f496ec92` | When HIGH-by-file data is absent, purpose attribution is unavailable and the unattributable count is null. | scripts/lib/dashboard/collect-telemetry.mjs |
| `REQ-correctness-f4a53427` | A debt entry with deferredReason policy-exception requires nonempty policyRef and approver values. | scripts/lib/schemas.mjs |
| `REQ-correctness-f4c3dc09` | Layout overflow is reported only when a node's right edge exceeds viewport width by more than one pixel. | scripts/lib/visual/layout-physics.mjs |
| `REQ-correctness-f4f74d73` | Worksheet findings are hashed using the URL lookup for the session in which each finding occurred. | scripts/lib/store/persona-outcomes.mjs |
| `REQ-correctness-f50eb66a` | Terminal issue closedAt is derived from the issue's updated_at lifecycle timestamp. | scripts/lib/store/upstream-issues.mjs |
| `REQ-correctness-f514b944` | The React Router adapter declines member-expression targets instead of normalizing their spelling as a route. | scripts/lib/nav/adapters/react-router.mjs |
| `REQ-correctness-f539d7eb` | An incremental refresh marks its import graph populated only if the prior graph was populated. | scripts/symbol-index/refresh.mjs |
| `REQ-correctness-f5522e23` | Model family classification maps recognized native and namespaced vendor aliases to the same canonical vendor token. | scripts/lib/model-resolver.mjs |
| `REQ-correctness-f552d92f` | Staleness detection flags only entries with valid deferredAt timestamps strictly older than a positive finite TTL. | scripts/lib/debt-review-helpers.mjs |
| `REQ-correctness-f5961532` | With a valid base URL, live target normalization rejects URLs resolving to a different origin. | scripts/lib/nav/verify.mjs |
| `REQ-correctness-f65fb56e` | An adjudication summary reports an accounting bug and returns a nonzero exit code when its buckets are unbalanced. | scripts/lib/campaign/adjudicate.mjs |
| `REQ-correctness-f6b1f019` | A visual audit rejects a parsed settle time that is not a positive integer with exit code 2. | scripts/visual-audit.mjs |
| `REQ-correctness-f6bd4041` | Cloud audit metrics are scoped to the canonical repository when its row ID resolves, and otherwise use project scope. | scripts/lib/dashboard/collect-telemetry.mjs |
| `REQ-correctness-f6d1032e` | Incident queries reject missing repoUuid, non-array targetPaths, or non-string intentDescription with BAD_INPUT. | scripts/lib/neighbourhood-query.mjs |
| `REQ-correctness-f6d5dfc0` | A refresh read propagates query failures instead of treating them as a missing run. | scripts/lib/store/arch/refresh-runs.mjs |
| `REQ-correctness-f6e003e2` | Probe results with errors or non-array records are excluded from metrics. | scripts/lib/arch-memory/calibrate.mjs |
| `REQ-correctness-f7050fa8` | Explicit device lookup must reject names that are not own properties of the preset registry. | scripts/lib/device-presets.mjs |
| `REQ-correctness-f715fceb` | Call-record lookup keys include the effective route, request parameters, schema name, and a hash of the normalized prompt. | scripts/lib/audit/llm-helpers.mjs |
| `REQ-correctness-f721dfe3` | Mermaid label escaping replaces double quotes and angle brackets or pipes and limits labels to 60 characters. | scripts/lib/arch-render.mjs |
| `REQ-correctness-f75638c7` | Structured rebuttal output is stamped with a null audit round. | scripts/openai-audit.mjs |
| `REQ-correctness-f75ddd23` | Campaign verdict events record the verdict as adjudication_outcome and leave ruling null. | scripts/lib/store/campaign.mjs |
| `REQ-correctness-f777bcd9` | The captured audit branch is set to the attached ref name, or null when identity capture fails or HEAD is detached. | scripts/openai-audit.mjs |
| `REQ-correctness-f7b10e83` | A root CLAUDE.md using the slim import produces an error if it never names AGENTS.md outside HTML comments. | scripts/check-context-drift.mjs |
| `REQ-correctness-f7bb06ab` | Structured extraction rejects roles other than auditor and adjudicator before invoking a provider. | scripts/lib/model-eval/structured-extractor.mjs |
| `REQ-correctness-f7e93179` | An auditor child exiting zero with a budgetStop body is classified as terminal. | scripts/lib/model-eval/executors.mjs |
| `REQ-correctness-f7e99d53` | A thrown adjacency step produces failed state and retains the thrown reason even when the wave was not selected. | scripts/lib/audit/adjacency-state.mjs |
| `REQ-correctness-f809fdc1` | CLI script discovery includes tracked and untracked non-ignored JavaScript and ESM files under scripts at nested depths. | scripts/check-cli-flags.mjs |
| `REQ-correctness-f8315c16` | Index, batch embedding, layering, justification, and copy-forward write counts use database-reported affected rows. | scripts/lib/store/arch/symbols.mjs |
| `REQ-correctness-f838f26d` | Preflight skip entries must name existing test files directly inside a default test directory. | scripts/run-tests.mjs |
| `REQ-correctness-f8693fe0` | A rule-state append reports failure if the subsequent event count differs from the expected single append. | scripts/campaign.mjs |
| `REQ-correctness-f8ca80fc` | Same-file batch detection counts each deferral at most once per normalized affected file. | scripts/debt-auto-capture.mjs |
| `REQ-correctness-f8cca27b` | Diff text parsing must handle a leading BOM and CRLF line endings. | scripts/lib/diff-annotation.mjs |
| `REQ-correctness-f8f6e691` | After a deployment fix, the doctor warns when the live environment value differs from the value just written. | scripts/azure-doctor.mjs |
| `REQ-correctness-f9674a37` | Only clusters from complete snapshots contribute to campaign accepted counts. | scripts/lib/campaign/verdict.mjs |
| `REQ-correctness-f98bfe25` | Replicate and control arms do not count as scored arms. | scripts/lib/comparison/arms.mjs |
| `REQ-correctness-f9ab1fe8` | Detailed context statistics distinguish full, truncated, budget-omitted, unreadable, and sensitive-excluded files. | scripts/lib/audit-scope.mjs |
| `REQ-correctness-f9c470bf` | Cost reports with no accepted HIGH-equivalent findings must return null per-accepted-HIGH cost and operator-minute rates with reason `no-accepted-highs`. | scripts/lib/audit/cost-budget.mjs |
| `REQ-correctness-f9e226b0` | When audit Azure routing is active, brainstorm requests use the configured GPT deployment as the wire model. | scripts/lib/brainstorm/openai-adapter.mjs |
| `REQ-correctness-fa0f48a4` | A token beginning with -- is not consumed as the value of the preceding ux-lock option. | scripts/ux-lock-run.mjs |
| `REQ-correctness-fa366b2f` | Supersession flags must be supplied together and must name different topic IDs. | scripts/debt-auto-capture.mjs |
| `REQ-correctness-fa3bb844` | A valid preflight passes only when the minimum high-effort reasoning-token count exceeds the maximum low-effort count. | scripts/grok-effort-preflight.mjs |
| `REQ-correctness-fa512076` | Advisory findings do not count toward computeAuditVerdict's severity thresholds. | scripts/lib/audit/findings-pipeline.mjs |
| `REQ-correctness-fa814f6a` | The description total verdict fails when the baseline state is not usable or its total is not finite. | scripts/lib/skill-description-lint.mjs |
| `REQ-correctness-fabfd459` | A missing requirements ledger reports missing-optional, while other ledger read failures report unexpected-error. | scripts/lib/dashboard/collect-telemetry.mjs |
| `REQ-correctness-fb06b8b7` | For a nonempty eligible-symbol run, the summary envelope lists every unsummarised symbol with its file path, name and reason. | scripts/symbol-index/summarise.mjs |
| `REQ-correctness-fb0baffd` | A plan dependency is satisfied only when its referenced plan parses successfully as terminal. | scripts/lib/plan-status.mjs |
| `REQ-correctness-fb4130e3` | An incomplete liveness scan exits with status 1 even without --gating. | scripts/check-doc-citations.mjs |
| `REQ-correctness-fb5663f4` | Numstat reports binary entries with zero added and deleted counts and binary set to true. | scripts/lib/vcs.mjs |
| `REQ-correctness-fc0cf7ec` | Adjudicator usage accumulates across responses from all attempts, including invalid responses. | scripts/campaign.mjs |
| `REQ-correctness-fc29dfbf` | Producer findings require a classification and a boolean is_reopened field. | scripts/lib/schemas.mjs |
| `REQ-correctness-fc6aa5ec` | A non-finite drift score is reported as UNKNOWN rather than classified as GREEN. | scripts/symbol-index/drift.mjs |
| `REQ-correctness-fc97c8f2` | Precedent and legacy justify-divergence decisions resolve as divergence-justified when a pragma targets the same normalized file and symbol. | scripts/learning/backfill-outcomes.mjs |
| `REQ-correctness-fcf567e3` | Architecture map layering counts and sections identify dependency-cruiser rules as their source. | scripts/lib/arch-render.mjs |
| `REQ-correctness-fd316f45` | The Playwright runner reads its JSON report from a temporary file rather than subprocess stdout. | scripts/lib/playwright-runner.mjs |
| `REQ-correctness-fd3af2b0` | Assertions longer than 200 characters are clipped to at most 200 characters and marked with an ellipsis. | scripts/lib/requirements/schema.mjs |
| `REQ-correctness-fd8f7257` | Audit summaries are indexed separately without parsing their status as a plan status. | scripts/generate-plans-index.mjs |
| `REQ-correctness-fdf7e9dc` | A capture group failing the settle and closing-fingerprint verdict is rejected. | scripts/lib/visual/extract.mjs |
| `REQ-correctness-fe1ba264` | Closing the pool waits for an in-flight initialization before draining the resulting pool. | scripts/lib/db/client.mjs |
| `REQ-correctness-fe1c139b` | Review deadline detection excludes superseded entries and flags only valid deadlines strictly before the current time. | scripts/lib/debt-review-helpers.mjs |
| `REQ-correctness-fe4aba27` | Purpose collection receives only architecture domains represented in the snapshot, not unrendered roster-only domains. | scripts/lib/dashboard/collect-reference.mjs |
| `REQ-correctness-fe4cd3f2` | The refresh-run projection allowlist contains only columns present in the committed schema. | scripts/lib/store/arch/refresh-runs.mjs |
| `REQ-correctness-fe59aa50` | The cache checker must default its cutoff to 2026-05-11 and allow --since to override it. | scripts/cache-hitrate-check.mjs |
| `REQ-correctness-fe6ac03d` | Overlap is reported as inconclusive when no run has both shadow and audit findings with nonempty primary files. | scripts/lib/model-eval/shadow-overlap.mjs |
| `REQ-correctness-feebbfd4` | The docs placement check exits 1 when a regular file directly under docs/ is not allowlisted. | scripts/check-docs-placement.mjs |
| `REQ-correctness-fefb4a52` | Extraction coverage uses a null ratio when the eligible file universe is empty. | scripts/lib/symbol-index/graph-coverage.mjs |
| `REQ-correctness-ff3105b9` | An unavailable usage event has null costs, while an exact or estimated event has non-null costs. | scripts/lib/audit/usage-event.mjs |
| `REQ-correctness-ff3faf9e` | For a fast-forward ref update, the selected push range uses the remote tip as its base. | scripts/install-prepush-hook.mjs |
| `REQ-correctness-ff6fb94d` | Azure GPT and embedding clients do not share a cached instance even when their deployment names match. | scripts/lib/openai-client.mjs |
| `REQ-correctness-ff9d2382` | A gated liveness scan exits with status 1 when its summary reports stale references. | scripts/check-doc-citations.mjs |
| `REQ-correctness-ffe0b7c4` | When cloud storage is enabled, annotation rejects notes that are not strings or contain only whitespace. | scripts/lib/store/upstream-issues.mjs |
| `REQ-correctness-fff6eda9` | Intent embedding cache keys incorporate the redacted intent, embedding model, and dimension. | scripts/lib/neighbourhood-query.mjs |
| `REQ-persistence-0289dc65` | Rollback listing is scoped to one repository and orders rollback-class runs by completion time descending with nulls last. | scripts/lib/store/arch/refresh-runs.mjs |
| `REQ-persistence-0b808e9c` | A debt entry with deferredReason deferred-followup requires a nonempty followupPr value. | scripts/lib/schemas.mjs |
| `REQ-persistence-0d7033a9` | Acknowledgement keys depend on the document path, trimmed line text and cited path, not the line number. | scripts/lib/context-staleness.mjs |
| `REQ-persistence-176de9bb` | Audit results may omit writeOutcomes, preserving the distinction between unmeasured writes and measured zero losses. | scripts/lib/schemas.mjs |
| `REQ-persistence-180a6868` | A non-finite or missing attempt cost is represented as null with status unpriced, not as zero. | scripts/lib/campaign/promote.mjs |
| `REQ-persistence-1afe55ef` | New persona outcome labels accept only current-shape, 64-character lowercase hexadecimal finding hashes. | scripts/lib/store/persona-outcomes.mjs, scripts/lib/persona/audit-correlator.mjs |
| `REQ-persistence-21adba7f` | Correlation decisions emit at most one result per finding hash and skip hashes already supplied as correlated. | scripts/lib/persona/audit-correlator.mjs |
| `REQ-persistence-2c841acf` | Present EUR costs equal USD costs times the recorded FX rate within a tolerance of 1e-9 times max(1, absolute expected EUR). | scripts/lib/audit/usage-event.mjs |
| `REQ-persistence-421c23c9` | Candidate IDs are derived from kind, normalized assertion text, and sorted provenance file names. | scripts/lib/requirements/extract.mjs |
| `REQ-persistence-4a549f1d` | Shadow findings are bucketed as both or shadow-only by semantic hash against baseline findings. | scripts/lib/audit-shadow.mjs |
| `REQ-persistence-4f2252c1` | FindingSchema and PersistedFindingV2Schema remain aliases of PersistedFindingSchema. | scripts/lib/schemas.mjs |
| `REQ-persistence-5d74a403` | Criteria mapping emits one item per distinct expected hash and reports unmatched tests separately as orphans. | scripts/lib/playwright-runner.mjs |
| `REQ-persistence-659a5c3f` | Each orphan finding retains the full sorted set of callers that removed an edge to it and exposes at most three as priorCallers. | scripts/lib/audit/orphan-introduced.mjs |
| `REQ-persistence-680f0d90` | Each reviewer result carries its request fingerprint, request identity and envelope accounting. | scripts/gemini-review.mjs |
| `REQ-persistence-8a97375d` | When a requirement loses some provenance files, dropping gone files removes the recorded hashes of its remaining provenance files. | scripts/lib/requirements/ledger.mjs |
| `REQ-persistence-93d6b452` | Bedrock clients configured for different resolved AWS regions do not share a cache entry. | scripts/lib/anthropic-client.mjs |
| `REQ-persistence-9c9457cd` | A debt entry with deferredReason blocked-by requires a nonempty blockedBy value. | scripts/lib/schemas.mjs |
| `REQ-persistence-c0add3fb` | Reconciliation merges seen-in-run counts and confidence using the highest values among the candidate and matched priors. | scripts/lib/requirements/ledger.mjs |
| `REQ-persistence-dea44b41` | A debt deferral rationale must contain between 20 and 4000 characters. | scripts/lib/schemas.mjs |
| `REQ-persistence-eb74d548` | Reconciliation removes a covered file's prior hash when no new hash is supplied for that file. | scripts/lib/requirements/ledger.mjs |
| `REQ-persistence-f250375c` | The plans index excludes untracked top-level Markdown files and its own README from collected rows. | scripts/generate-plans-index.mjs |
| `REQ-safety-001496f6` | Canonical arm configurations are validated when the audit-arms module loads. | scripts/lib/audit-arms.mjs |
| `REQ-safety-02481f3f` | Database pool connections set search_path to public during connection startup. | scripts/lib/db/client.mjs |
| `REQ-safety-02f3badd` | Overflow of the Gemini billed output sum sets usageMissing and returns zero output tokens. | scripts/lib/gemini-usage.mjs |
| `REQ-safety-1a9c1dd1` | An active Azure profile leaves the Claude deployment null when neither an explicit deployment nor a concrete fallback model is configured. | scripts/lib/config.mjs |
| `REQ-safety-21f8a97e` | An extraction run fails if every batch fails. | scripts/lib/requirements/extract.mjs |
| `REQ-safety-2a915b40` | Verdict normalization rejects a worksheet row ID that differs from the expected row ID. | scripts/lib/campaign/adjudicate.mjs |
| `REQ-safety-3478b9c5` | Repository path discovery includes tracked files and untracked files not excluded by Git ignore rules. | scripts/lib/arch-intent/adapter-contract.mjs |
| `REQ-safety-35d8f038` | Conflict lint includes untracked store files when computing changed-line findings. | scripts/on-conflict-lint.mjs |
| `REQ-safety-36fa223b` | In gating mode, a detected non-baselined npm run command with a non-native flag before -- fails the scan. | scripts/check-npm-run-args.mjs |
| `REQ-safety-44653f5a` | An exemption for a gate added on or after 2026-07-31 requires a nonblank policy override. | scripts/check-gate-poison-pills.mjs |
| `REQ-safety-5237b7f2` | Generation restores the original working directory after the case-tree audit, including on failure. | scripts/lib/model-eval/arm-generation.mjs |
| `REQ-safety-550de97f` | A durable write using an unregistered writer ID throws before attempting the write. | scripts/lib/durable-write.mjs |
| `REQ-safety-598771c5` | An unknown oracle ID or an exception from an oracle adapter produces a divergent result. | scripts/lib/gate-honesty/oracles.mjs |
| `REQ-safety-5ecb5262` | The coverage checker rejects requested phase identifiers absent from the parsed plan. | scripts/plan-file-coverage-check.mjs |
| `REQ-safety-62b8e70c` | DOM claims without a matching scoped or unscoped manifest declaration are returned as undeclared claims. | scripts/lib/ux-lock/capture.mjs |
| `REQ-safety-6c429d4e` | Nav-audit history marks results truncated only when an extra row beyond the requested limit exists. | scripts/lib/store/nav-audit.mjs |
| `REQ-safety-796344d2` | The requirements section marks its item list truncated exactly when the ledger contains more than 200 entries. | scripts/lib/dashboard/collect-telemetry.mjs |
| `REQ-safety-8740a12a` | Invalid planless arguments terminate the CLI with exit code 2. | scripts/openai-audit.mjs |
| `REQ-safety-8865ab3b` | The full-DOM sweep marks capture statistics truncated when its emission or visit ceiling stops the walk. | scripts/lib/visual/extract.mjs |
| `REQ-safety-8ca3ba33` | Registry merging rejects a local entry that matches more than one base consumer. | scripts/lib/consumer-repos.mjs |
| `REQ-safety-8ec1cc31` | A sentinel candidate must use a registered sentinel, not a raw model ID. | scripts/lib/model-eval/route-catalog.mjs |
| `REQ-safety-92e39b94` | A poison-pill control must exit successfully before tampering and the poison run proceed. | scripts/check-gate-poison-pills.mjs |
| `REQ-safety-945c5729` | Contracted parity excludes every node whose nodeKey is duplicated within its theme from cross-theme matching. | scripts/lib/visual/theme-parity.mjs |
| `REQ-safety-94e09d8f` | An unreadable, invalid JSON, or schema-invalid observed-graph envelope makes the coverage gate exit 1. | scripts/arch-coverage-gate.mjs |
| `REQ-safety-a83caea4` | The path mapper leaves an already isolated scripts/.claude-skills/ path unchanged. | scripts/lib/sync-path-map.mjs |
| `REQ-safety-ca172478` | A custom viewport flag must have integer dimensions in WxH format, with each dimension between 320 and 4096 inclusive. | scripts/lib/device-presets.mjs |
| `REQ-safety-d5302bf9` | When push changes cannot be determined, automatic selection receives null rather than an empty changed-file list. | scripts/check-plan-status.mjs |
| `REQ-safety-d67141fd` | V3 producer anchors restrict diffPathId to the IDs supplied to the schema factory. | scripts/lib/schemas.mjs |
| `REQ-safety-d7e1964c` | The orphan detector rejects scope or HEAD graph inputs that fail their respective schemas. | scripts/lib/audit/orphan-introduced.mjs |
| `REQ-safety-dada2e40` | Alibaba and DeepSeek native model predicates accept only IDs in their respective curated pools. | scripts/lib/model-resolver.mjs |
| `REQ-safety-de6e9566` | A staleness check is unverifiable when the file is empty, no lines have dates, or no lines cite a resolved path. | scripts/lib/context-staleness.mjs |
| `REQ-safety-e6037f4a` | Registry merging rejects multiple local entries that repoint the same base consumer. | scripts/lib/consumer-repos.mjs |
| `REQ-safety-f32c38e0` | Manifest-dependent gates fail preflight when the consumer manifest is missing, invalid JSON, or schema-invalid. | scripts/lib/sync-isolation-verify.mjs |
| `REQ-security-1c151e9e` | Gate-only runs refuse pre-gate artifacts whose saved gate context does not match its recorded digest. | scripts/solo-control-audit.mjs |
| `REQ-security-3843ae6f` | Gate-only runs refuse a pre-gate artifact when its recorded findings digest is present and mismatches. | scripts/solo-control-audit.mjs |
| `REQ-security-9244037f` | Detectors accept only the regex kind, a nonempty pattern, and at least one nonempty glob. | scripts/lib/audit/detector.mjs |
| `REQ-security-a81a1998` | Persona outcome summaries and worksheets select sessions by repository ID when supplied, otherwise by repository name. | scripts/lib/store/persona-outcomes.mjs |
| `REQ-security-c22304b0` | Each reach surface is captured in a fresh browser context separate from the base capture and other reach surfaces. | scripts/lib/visual/extract.mjs |

### behavioural (869)

| ID | Assertion | Governs |
|---|---|---|
| `REQ-behavioural-0060c58c` | The drift report displays details for at most five duplication clusters and summarizes the remaining clusters in a collapsible tail. | scripts/lib/arch-render.mjs |
| `REQ-behavioural-0307c9ca` | A session append failure leaves the emitted envelope's round at 0 rather than aborting the brainstorm. | scripts/brainstorm-round.mjs |
| `REQ-behavioural-041ced55` | Inside a Git worktree, local .env discovery selects the nearest existing file between the current directory and the repository root. | scripts/lib/shared-cloud-config.mjs |
| `REQ-behavioural-041e613d` | Preflight runs three low-effort trials followed by three high-effort trials sequentially. | scripts/grok-effort-preflight.mjs |
| `REQ-behavioural-0444a473` | Other safeCallGPT failures return the supplied empty result, a failure category, and available accumulated usage. | scripts/lib/audit/llm-helpers.mjs |
| `REQ-behavioural-046b62d9` | Cloud metrics must return null when no database pool is available and propagate query failures to callers. | scripts/audit-metrics.mjs |
| `REQ-behavioural-04fd03c1` | Offline adjudication exits with code 3 when its scored result is incomplete. | scripts/model-eval-auditor.mjs |
| `REQ-behavioural-054c0ec6` | Arm-eval capture does not spawn when the repository toggle is disabled. | scripts/lib/arm-eval/capture-trigger.mjs |
| `REQ-behavioural-05857e1d` | The plan document is attempted only when no cited source has resolved and a plan file was supplied. | scripts/lib/campaign/cited-source.mjs |
| `REQ-behavioural-05b339b2` | A successful workload followed by failed teardown returns exit code 4. | scripts/db-test-container.mjs |
| `REQ-behavioural-0678b3cc` | Outcome resolution requests quickfix_hit, arch_memory_band, convergence_predict, and pass_selection decisions. | scripts/learning/backfill-outcomes.mjs |
| `REQ-behavioural-068c9d98` | An archive export failure is logged without failing an otherwise completed session. | scripts/lib/arm-eval/run.mjs |
| `REQ-behavioural-077ab716` | Plan-run registration returns null identifiers when cloud storage is disabled or no repository profile is provided. | scripts/lib/audit/plan-audit-cloud.mjs |
| `REQ-behavioural-07c1be5a` | The identity git runner retries a timed-out or signaled probe once and returns the second result without further retries. | scripts/lib/worktree-identity.mjs |
| `REQ-behavioural-07cb2763` | Bandit selection tries exact context, then size context, then global context, using the first bucket meeting the sample threshold. | scripts/bandit.mjs |
| `REQ-behavioural-07cfa257` | Git history search queries commit messages, net content changes, and changed lines across all refs. | scripts/explain-history.mjs |
| `REQ-behavioural-08466203` | Debt entry construction does not automatically add a review deadline for other deferral reasons. | scripts/lib/debt-capture.mjs |
| `REQ-behavioural-0913f630` | A missing local shadow JSONL log produces an empty record list. | scripts/lib/audit/tiered-shadow-summary.mjs |
| `REQ-behavioural-0929973b` | Once the Responses route is classified as unsupported, subsequent structured calls in the process use chat completions. | scripts/lib/audit/llm-helpers.mjs |
| `REQ-behavioural-0957743e` | Unknown coverage configuration keys are logged but do not themselves fail the coverage gate. | scripts/arch-coverage-gate.mjs |
| `REQ-behavioural-098de016` | The DB suites gate rejects unknown flags with exit code 2 before handling the relocation self-check. | scripts/db-suites-gate.mjs |
| `REQ-behavioural-09db1ffa` | Claude reasoning effort is low for shallow and medium for standard and deep. | scripts/lib/brainstorm/depth-config.mjs |
| `REQ-behavioural-09e2ca02` | Documented domains absent from the domain map are not reported as drift. | scripts/check-architecture-intent-drift.mjs |
| `REQ-behavioural-0a5800e8` | Verification reasons are limited to 300 characters. | scripts/lib/audit/finding-verification.mjs |
| `REQ-behavioural-0a5ae609` | Scope merging reports each rejected candidate with its first applicable rejection reason. | scripts/lib/plan-paths.mjs |
| `REQ-behavioural-0ab7f599` | Arm execution defaults to at most two attempts and invokes beforeAttempt separately for each attempt. | scripts/lib/bakeoff/spawn.mjs |
| `REQ-behavioural-0abe8e0a` | A missing or failed ambient UUID resolution produces a no-identity scope. | scripts/lib/repo-scope.mjs |
| `REQ-behavioural-0ad0a8d3` | With a valid contract but no usable static navigation envelope, the nav dashboard must return a live-only scorecard with status ok when a verify result matches the contract and tool version. | scripts/lib/dashboard/collect-nav.mjs |
| `REQ-behavioural-0af8b316` | OpenAI default and mini selection prefers any matching nonpremium model over all matching premium models. | scripts/lib/model-resolver.mjs |
| `REQ-behavioural-0b5d0ea7` | Evaluation run listing limits default to 50 and cannot exceed 500. | scripts/lib/store/model-eval.mjs |
| `REQ-behavioural-0b6eb758` | Importing the cache hit-rate checker must not run the analysis or exit the process. | scripts/cache-hitrate-check.mjs |
| `REQ-behavioural-0b7193a0` | A supplied Playwright base URL is passed to the child as E2E_BASE_URL. | scripts/lib/playwright-runner.mjs |
| `REQ-behavioural-0b864da8` | A skipPatterns value that is not a Set does not suppress any pattern. | scripts/lib/quickfix-patterns.mjs |
| `REQ-behavioural-0b992058` | Both path classifiers reject non-string or whitespace-only candidates with reason empty-path. | scripts/lib/path-validation.mjs |
| `REQ-behavioural-0be0910e` | An absent preflight declaration is accepted without marking a preflight as checked. | scripts/lib/bakeoff/spawn.mjs |
| `REQ-behavioural-0be9127a` | A deletion-only push skips the audit, plan-status gate, and local hook after launching available opportunistic maintenance. | scripts/install-prepush-hook.mjs |
| `REQ-behavioural-0c2215a5` | The manifest builder resolves the consumer root from SURFACES_ROOT when set and otherwise from the working directory. | scripts/build-surfaces-manifest.mjs |
| `REQ-behavioural-0dab221e` | Warning-only drift reports exit 2 normally and 1 in strict mode. | scripts/check-context-drift.mjs |
| `REQ-behavioural-0de52b9d` | The all-shadow-failure reason breakdown includes failures with an error even when the legacy pipeline also failed. | scripts/lib/audit/tiered-shadow-summary.mjs |
| `REQ-behavioural-0f70b618` | Status mode reads and reports the heartbeat without running maintenance checks. | scripts/maintenance-checks.mjs |
| `REQ-behavioural-103b0255` | Unless --force is supplied, assessment skips when the configured run interval has not elapsed. | scripts/meta-assess.mjs |
| `REQ-behavioural-108b5b92` | A debt embedding persistence failure does not turn a successful debt entry upsert into a failure. | scripts/lib/store/debt.mjs |
| `REQ-behavioural-10b6fb3e` | readClassifiedFile opens the accepted canonical path read-only and reads its content as UTF-8 from the resulting descriptor. | scripts/lib/path-validation.mjs |
| `REQ-behavioural-10f47627` | A missing cloud run is reported as a gate-evidence gap only when cloud recording is enabled and the run is not observation-only. | scripts/lib/audit/gate-evidence.mjs |
| `REQ-behavioural-10f595ec` | An accept override sets a reconciled requirement's status to active even when its identity is ambiguous or its gap requires review. | scripts/lib/requirements/ledger.mjs |
| `REQ-behavioural-114c6bdd` | The deterministic architecture fallback emits unmapped-file findings only for paths starting with src/ or scripts/. | scripts/lib/audit/architecture-pass.mjs |
| `REQ-behavioural-1216c593` | If repository identity cannot be resolved in auto mode, assessment outcome resolution falls back to local data. | scripts/meta-assess.mjs |
| `REQ-behavioural-12401d53` | Content-proven orphan adoption is reported to the operator. | scripts/sync-to-repos.mjs |
| `REQ-behavioural-12d77b1f` | An ad-hoc directory lacking both .git and package.json is accepted, with a warning when a warning callback is supplied. | scripts/lib/consumer-repos.mjs |
| `REQ-behavioural-12f0ec0f` | Python dependency violations are deduplicated by source and target file and sorted by those paths. | scripts/lib/arch-intent/adapters/python.mjs |
| `REQ-behavioural-1310239e` | Path-scope reports disagreement without assigning a bucket when exactly one of its two signals matches. | scripts/lib/security/predicates.mjs |
| `REQ-behavioural-142eaf93` | Message composition normalizes CRLF, strips trailing horizontal whitespace from lines and ends the message with a newline. | scripts/lib/commit-trailers.mjs |
| `REQ-behavioural-1481ebb5` | Malformed extraction items are dropped without failing an otherwise successful batch. | scripts/lib/requirements/extract.mjs |
| `REQ-behavioural-14c580df` | Without an accept override or review condition, a requirement seen in fewer than two runs is inferred-only. | scripts/lib/requirements/ledger.mjs |
| `REQ-behavioural-14dc246f` | Top-level efficacy configuration keys beginning with an underscore are ignored before strict validation. | scripts/lib/efficacy-lints.mjs |
| `REQ-behavioural-1507e379` | Replay accepts only pass_selection, convergence_predict, and arch_memory_band as decision types. | scripts/learning/replay.mjs |
| `REQ-behavioural-151e95e1` | The path mapper relocates ordinary source scripts beneath scripts/.claude-skills/ in consumers. | scripts/lib/sync-path-map.mjs |
| `REQ-behavioural-156d3197` | Evolution selects the eligible pass with the lowest EWR. | scripts/evolve-prompts.mjs |
| `REQ-behavioural-15a072b9` | When a push range is not required, an unresolved range or failed diff emits a coverage-skip warning rather than a divergence. | scripts/check-gate-contracts.mjs |
| `REQ-behavioural-169e8b42` | An enabled efficacy rule with matched source files and no findings is clean, even when it has no applicable sites. | scripts/lib/efficacy-lints.mjs |
| `REQ-behavioural-17311fb8` | Nested source files under scripts or bin are recognized as entry points when their first 4 KB document node followed by their own path. | scripts/lib/audit/diff-scope-resolver.mjs |
| `REQ-behavioural-17eaf5b8` | The skill reference checker exits with code 2 when no skill name is supplied and no skill directories are found. | scripts/check-skill-refs.mjs |
| `REQ-behavioural-17f3b316` | The node_modules top-level entry counter returns null when the directory cannot be read. | scripts/lib/node-modules-resolver.mjs |
| `REQ-behavioural-18939c40` | Invoking the installer without --uninstall-legacy or --help exits with code 2 and does not install skills. | scripts/install-skills.mjs |
| `REQ-behavioural-19365d83` | A successful call-record replay makes no provider call and reports zero usage with replayed marked true. | scripts/lib/audit/llm-helpers.mjs |
| `REQ-behavioural-19578ff1` | The direct replay CLI rejects unknown flags before running the replay. | scripts/learning/replay.mjs |
| `REQ-behavioural-19692d97` | The subprocess runner inherits the parent environment and applies caller-provided environment overrides. | scripts/lib/subprocess.mjs |
| `REQ-behavioural-198225ac` | Device description resolution uses the first matching pattern and defaults to desktop when no fallback is supplied. | scripts/lib/device-presets.mjs |
| `REQ-behavioural-19c2a06c` | An unset or empty CLAUDE_BACKEND selects the SDK backend. | scripts/lib/anthropic-client.mjs |
| `REQ-behavioural-1a27b16e` | In JSON mode the version checker emits structured verdicts on stdout and suppresses human-readable warnings. | scripts/check-audit-tool-version.mjs |
| `REQ-behavioural-1aad3522` | The remediation reconciliation check requires AUDIT_DB_URL, not an LLM credential, and invokes reconciliation with --apply. | scripts/maintenance-checks.mjs |
| `REQ-behavioural-1ab18740` | A failed consultation is recorded as a probe error without stopping the remaining consultations. | scripts/lib/arch-memory/calibrate.mjs |
| `REQ-behavioural-1befeae1` | The worksheet includes unlabeled findings from scanned sessions and open fixed or stale findings observed in the latest session. | scripts/lib/store/persona-outcomes.mjs |
| `REQ-behavioural-1bfcf625` | The docs placement check excludes directories and other non-regular entries from its root file check. | scripts/check-docs-placement.mjs |
| `REQ-behavioural-1c72e19e` | The default staleness report excludes acknowledged rows from flagged results while retaining them as suppressed results. | scripts/context-staleness.mjs |
| `REQ-behavioural-1ce1943c` | An active Azure profile with a blank embedding deployment produces a warning rather than a failure. | scripts/check-setup.mjs |
| `REQ-behavioural-1cfee1d9` | File and principle debt clusters use each entry's first affected file or principle and omit unknown groups. | scripts/lib/debt-review-helpers.mjs |
| `REQ-behavioural-1d0c9483` | Structured extraction retries malformed provider output at most once and reports whether a successful result required a retry. | scripts/lib/model-eval/structured-extractor.mjs |
| `REQ-behavioural-1d0d0f7c` | Finding pairs are accepted greedily by descending similarity, with primary and shadow hashes as ascending tie breakers. | scripts/lib/finding-match.mjs |
| `REQ-behavioural-1d7b464a` | Staleness tracking excludes generated documents, plan audit summaries, terminal plans and parked plans. | scripts/lib/context-staleness.mjs |
| `REQ-behavioural-1dd30486` | Gate 9 reports other consumer-owned skill findings as unverifiable without failing solely for them. | scripts/lib/sync-isolation-verify.mjs |
| `REQ-behavioural-1e00489e` | Plan-document fallback candidates must have an .md suffix, and bare names are also tried under docs/plans. | scripts/lib/campaign/cited-source.mjs |
| `REQ-behavioural-1e04ab26` | When friction items exist, the digest caps friction, triage, no-brainer, and stale items at 3, 2, 2, and 0 respectively. | scripts/learning/weekly-review.mjs |
| `REQ-behavioural-1e108dce` | Round one resolves to an explicit unblocked detector result with zero checks. | scripts/lib/audit/convergence.mjs |
| `REQ-behavioural-1e6f2ee6` | readFileOrDie reports a missing resolved path and exits with status 1. | scripts/lib/file-io.mjs |
| `REQ-behavioural-1ea0dd77` | Importing the reviewer module does not automatically run its CLI. | scripts/gemini-review.mjs |
| `REQ-behavioural-1ea7ca7d` | The installer recognizes both the current management marker and the legacy management marker. | scripts/install-prepush-hook.mjs |
| `REQ-behavioural-1f3ca3eb` | The default age threshold is six hours for pre-push sandboxes and 24 hours for consumer snapshots. | scripts/lib/prepush-sandbox-cleanup.mjs |
| `REQ-behavioural-1f42581f` | The freshness CLI exits 1 for error findings and exits 2 for warning findings unless --strict changes the warning exit to 1. | scripts/check-model-freshness.mjs |
| `REQ-behavioural-1f62a2a3` | Without an explicit timeout, the timeout is the greater of 60000 ms and 20 ms per output-ceiling token, rounded to milliseconds. | scripts/lib/brainstorm/depth-config.mjs |
| `REQ-behavioural-1fcd63d4` | Importer lists are sorted alphabetically and display at most three paths plus the number of remaining paths. | scripts/lib/arch-render.mjs |
| `REQ-behavioural-1ff49277` | A dry run must not acquire the consumer sync lock. | scripts/sync-to-repos.mjs |
| `REQ-behavioural-202d8baf` | A friction row's body excerpt must be limited by the configured maximum character count. | scripts/lib/memory-paths.mjs |
| `REQ-behavioural-2032d99b` | Compact skill markdown marks skills with disabled model invocation with a lock. | scripts/skills-help.mjs |
| `REQ-behavioural-203af5ff` | Zero-finding reports include only non-solo arms whose shadow ran and whose shadow-only count is zero or missing. | scripts/lib/bakeoff/summary.mjs |
| `REQ-behavioural-20a15c33` | When the resolved AUDIT_DB_URL is unset, the audit database check warns and does not query tables. | scripts/check-setup.mjs |
| `REQ-behavioural-20e94758` | Invalid command-line arguments produce a diagnostic without a stack trace and exit with status 2. | scripts/sync-to-repos.mjs |
| `REQ-behavioural-20f5eb92` | loadSkippedPatternSet returns an empty Set when LEARNING_DISABLE is 1 or LEARNING_QUICKFIX is off. | scripts/lib/quickfix-patterns.mjs |
| `REQ-behavioural-211ae092` | Changes confined to package.json fields outside DEPENDENCY_FIELDS do not change the dependency fingerprint. | scripts/lib/dependency-identity.mjs |
| `REQ-behavioural-218bedae` | Memory and agent-context scans cannot be combined with each other or with named documents. | scripts/check-doc-citations.mjs |
| `REQ-behavioural-21e9f8c4` | A subtitle computation failure does not prevent its dashboard panel from rendering. | scripts/lib/dashboard/render.mjs |
| `REQ-behavioural-21feb8f4` | Successfully routed candidates contribute their anchor files to a deduplicated debtRoutedFiles list when an anchor file exists. | scripts/lib/audit/stage0-debt-routing.mjs |
| `REQ-behavioural-22545b80` | Ground truth defaults to decisions from the last 180 days; an explicit null removes the time-window filter. | scripts/lib/store/model-ab.mjs |
| `REQ-behavioural-22a94135` | Triage writes require a ledger path, a result path, and a triage path. | scripts/write-ledger-entries.mjs |
| `REQ-behavioural-22fec364` | After successful banding, non-top neighbourhood records are labeled review if scored and unscored otherwise. | scripts/lib/neighbourhood-query.mjs |
| `REQ-behavioural-236a27a4` | Fuzzy discovery matches a filename only when a qualifying keyword is at least six characters and at least half the normalized basename length. | scripts/lib/plan-paths.mjs |
| `REQ-behavioural-23a1a674` | The duplication reviewer prompt requests exactly one decision for each supplied pair ID. | scripts/lib/prompt-seeds.mjs |
| `REQ-behavioural-23a444a8` | VCS exit codes are 127 for a missing Git binary, 4 for a bad revision, 5 for repository or worktree errors, and 1 otherwise. | scripts/lib/vcs.mjs |
| `REQ-behavioural-243e8db3` | Incremental runs skip units previously recorded as ran unless --force is set. | scripts/solo-control-audit.mjs |
| `REQ-behavioural-247001ab` | Semantic suppression reports how many eligible findings were not examined because of the cap. | scripts/semantic-suppress.mjs |
| `REQ-behavioural-24c51618` | A refresh read throws when cloud is unavailable and AUDIT_DB_URL is configured. | scripts/lib/store/arch/refresh-runs.mjs |
| `REQ-behavioural-24f2ee1c` | Field redaction returns a shallow copy and redacts only selected string-valued fields. | scripts/lib/secret-patterns.mjs |
| `REQ-behavioural-25072368` | A resumed audit summary reports the number of replayed calls and the total number of calls. | scripts/lib/audit/findings-pipeline.mjs |
| `REQ-behavioural-254ca695` | Reading a nonexistent local event log returns an empty event list. | scripts/lib/debt-events.mjs |
| `REQ-behavioural-25683b29` | Nav audit telemetry write failures are logged without failing the audit. | scripts/nav-audit.mjs |
| `REQ-behavioural-25a78cfd` | A pair of test files is reportable only when identical and both symbols span at least six lines. | scripts/lib/audit/duplication-detector.mjs |
| `REQ-behavioural-25e54781` | Fit-check returns exit code 1 when the resolved repository root does not exist. | scripts/skills-fit-check.mjs |
| `REQ-behavioural-261b1b2c` | The freshness CLI returns exit code 3 when no provider has a nonempty live catalog. | scripts/check-model-freshness.mjs |
| `REQ-behavioural-2643664d` | Generation shadow skips model calls when cloud persistence is disabled. | scripts/lib/audit-shadow.mjs |
| `REQ-behavioural-272af30c` | Phase 14 is considered decided when the decision document exists, without parsing its contents. | scripts/lib/audit/tiered-shadow-summary.mjs |
| `REQ-behavioural-274be22e` | After writing its report, the CLI exits 0 for pass, 2 for fail, and 3 for unverified. | scripts/lib/arch-memory/calibrate.mjs |
| `REQ-behavioural-27ab99fc` | Architecture-map and drift-report headers display the supplied store label or unknown when no label is supplied. | scripts/lib/arch-render.mjs |
| `REQ-behavioural-27de1cc3` | Retired install surfaces are reported as advisory and do not affect the stale-surface exit decision. | scripts/check-stale-skill-surface.mjs |
| `REQ-behavioural-281b8a6a` | Custom viewports must be marked mobile and touch-enabled exactly when their width is less than 768. | scripts/lib/device-presets.mjs |
| `REQ-behavioural-29c78f26` | The full audit accepts plan, code, and rebuttal modes and requires a plan-file argument. | scripts/audit-full.mjs |
| `REQ-behavioural-29cf6a32` | The final result includes a cloud run ID only when the supplied ID is truthy. | scripts/lib/audit/run-finalization.mjs |
| `REQ-behavioural-29d88f7d` | The policy pack allocates half its configured token budget, rounded down, to the requirements rubric. | scripts/lib/brainstorm/policy-context.mjs |
| `REQ-behavioural-29e2ae1f` | Missing codeless domains are not included in the architecture snapshot's missing-domain list. | scripts/lib/dashboard/collect-reference.mjs |
| `REQ-behavioural-2a2f6177` | Within a duplication class, identical matches precede others, then higher overlap precedes lower overlap, with ID as a tie-breaker. | scripts/lib/audit/duplication-report.mjs |
| `REQ-behavioural-2a8eb172` | Detailed home measurement values are not validated against their detailed schema when their status is not ok. | scripts/lib/dashboard/schema.mjs |
| `REQ-behavioural-2b20ccb7` | A topic-scoped insight listing must return an empty list when that topic has no allocated slug and must not fall back to listing insights for other topics. | scripts/lib/brainstorm/insight-store.mjs |
| `REQ-behavioural-2b227606` | A non-2xx navigation response is recorded as a step warning rather than itself causing an action failure. | scripts/persona-consistency-run.mjs |
| `REQ-behavioural-2b64a97d` | Ledger validation succeeds without reading a ledger before round 2. | scripts/lib/audit/run-persistence.mjs |
| `REQ-behavioural-2b7abb97` | When cloud storage is disabled, upstream issue operations return a successful cloud-off result without accessing issue data. | scripts/lib/store/upstream-issues.mjs |
| `REQ-behavioural-2b951019` | A missing Playwright installation or Chromium binary is reported as a warning, not a failure. | scripts/check-setup.mjs |
| `REQ-behavioural-2c0dd8ce` | An indeterminate schema realization result allows the write but reports verified as false. | scripts/lib/db/schema-realization.mjs |
| `REQ-behavioural-2d15c40c` | A high-confidence navigation edge is downgraded to medium when its nearest declared anchor is at least two containment edges away. | scripts/lib/nav/model.mjs |
| `REQ-behavioural-2d6a0fb7` | A positive count of malformed ledger entries is reported as degraded suppression input. | scripts/audit-loop.mjs |
| `REQ-behavioural-2d837bf6` | Unreadable adjudications do not abort calibration; the report uses raw metrics instead. | scripts/lib/arch-memory/calibrate.mjs |
| `REQ-behavioural-2da9502e` | In a linked worktree, an existing main-worktree root .env is appended below a discovered worktree .env. | scripts/lib/shared-cloud-config.mjs |
| `REQ-behavioural-2dd74acb` | An explicitly supplied --out path bypasses the architecture map's Git tracking guard. | scripts/symbol-index/render-mermaid.mjs |
| `REQ-behavioural-2e143dc0` | Secret refusals and incidents lacking any embedding cause refresh to exit with code 2 after processing. | scripts/security-memory/refresh-incidents.mjs |
| `REQ-behavioural-2e2c2795` | The hooks installer sets local core.hooksPath to .githooks and leaves an existing matching setting unchanged. | scripts/install-git-hooks.mjs |
| `REQ-behavioural-2e580ea5` | The adjudication queue excludes source_model and returns only findings with a stage and no adjudication outcome. | scripts/lib/store/model-ab.mjs |
| `REQ-behavioural-2eaa9218` | Except for help, the friction CLI writes its result as JSON to stdout and sends confirmations and errors to stderr. | scripts/friction-log.mjs |
| `REQ-behavioural-2edda676` | An aborted structured call is reported as a non-retryable timeout error. | scripts/lib/audit/llm-helpers.mjs |
| `REQ-behavioural-2f2c2032` | A budget-stopped model-evaluation run has exit code 4, distinct from success, crash, preflight and active-run codes. | scripts/lib/model-eval/cli-shared.mjs |
| `REQ-behavioural-2fb56553` | Select mode exits successfully whether it selects a plan or selects nothing. | scripts/check-plan-status.mjs |
| `REQ-behavioural-2fb723d5` | Retry selection accepts null local config digests and plan hashes as compatible with the expected values. | scripts/bakeoff-collect.mjs |
| `REQ-behavioural-305875b8` | Reasoning headroom is 2000 tokens for shallow, 2500 for standard, and 3000 for deep. | scripts/lib/brainstorm/depth-config.mjs |
| `REQ-behavioural-3075965c` | Force and resume cannot be combined in an incremental run. | scripts/solo-control-audit.mjs |
| `REQ-behavioural-30f36c8c` | Incident refresh does not emit an inserted or updated audit event for an existing incident with an unchanged fingerprint. | scripts/security-memory/refresh-incidents.mjs |
| `REQ-behavioural-30f8e2e3` | A skill's manifest summary falls back to its name when no description summary is extracted. | scripts/build-manifest.mjs |
| `REQ-behavioural-3122c782` | Reference parsing preserves fields inside non-null navAudit, visualAudit, and campaigns payloads. | scripts/lib/dashboard/schema.mjs |
| `REQ-behavioural-314050bd` | Symbol neighbourhood calls treat an empty kind filter as no filter and default k to 50. | scripts/lib/db/rpc.mjs |
| `REQ-behavioural-31fc4174` | Toggle reads distinguish absent, unreadable, malformed, and valid files. | scripts/lib/arm-eval/toggle.mjs |
| `REQ-behavioural-325c17dc` | Incident lookup warns when the security strategy file is more than five seconds newer than the recorded incident refresh. | scripts/lib/neighbourhood-query.mjs |
| `REQ-behavioural-327ae783` | Names in a Set passed as skipPatterns are excluded from both multiline and per-line matches. | scripts/lib/quickfix-patterns.mjs |
| `REQ-behavioural-32f194fe` | A mechanical-dismissal ledger write failure is logged and does not abort Stage 1 triage. | scripts/lib/audit/stage1-triage.mjs |
| `REQ-behavioural-331af141` | Gap findings are ordered by severity, then file, then category before budget-based omission. | scripts/lib/final-review/gap-projection.mjs |
| `REQ-behavioural-3339691a` | EOL pin derivation emits only globs that cover a destination, in the configured glob order. | scripts/lib/sync-eol-pins.mjs |
| `REQ-behavioural-347cc4d2` | Schema-guided clamping traverses the first anyOf or oneOf branch matching the value's shape. | scripts/lib/schemas.mjs |
| `REQ-behavioural-348df364` | A save topic that differs from the recorded round topic produces a warning but is still passed to the insight store. | scripts/brainstorm-round.mjs |
| `REQ-behavioural-35299cff` | The truncated-response message identifies the response as incomplete and includes the supplied remedy or a default depth-or-token remedy. | scripts/lib/brainstorm/depth-config.mjs |
| `REQ-behavioural-36901e0a` | Outside a Git worktree, local .env discovery searches the current directory and its ancestors for the nearest existing .env. | scripts/lib/shared-cloud-config.mjs |
| `REQ-behavioural-36d35de8` | Gap classification returns an empty list for a non-array or empty candidate input without calling the provider. | scripts/lib/requirements/gap-challenge.mjs |
| `REQ-behavioural-371dfe78` | Adjacency enumeration examines only top-level statements of each selected conditional branch. | scripts/lib/audit/adjacency-detector.mjs |
| `REQ-behavioural-375593d3` | Schema limit clamping truncates overlong non-enum strings and slices arrays exceeding maxItems. | scripts/lib/schemas.mjs |
| `REQ-behavioural-381b3995` | Outside bootstrap mode, a missing visual contract causes exit code 3. | scripts/visual-audit.mjs |
| `REQ-behavioural-384884cf` | When cache seeding is used, the selected seed unit finishes before the remaining units are dispatched. | scripts/lib/audit/map-reduce-scheduler.mjs |
| `REQ-behavioural-39568173` | When infrastructure is admitted, full-scope review adds eligible changed infrastructure files even if transcript code_files is absent. | scripts/lib/final-review/scope.mjs |
| `REQ-behavioural-3971195a` | Observed dependency rejection distinguishes absence, unreadability, malformed JSON, schema invalidity and stale rules. | scripts/lib/dashboard/collect-reference.mjs |
| `REQ-behavioural-397869d6` | Escalated debt entries are excluded from the resolved entries considered for suppression. | scripts/lib/ledger.mjs |
| `REQ-behavioural-398746b8` | Corpus repository lookup accepts either a supplied root's basename or its main checkout's basename. | scripts/lib/model-eval/known-defect-corpus.mjs |
| `REQ-behavioural-3988d297` | processFindings returns suppressed findings with a suppressedBy value identifying the suppression mechanism. | scripts/lib/audit/findings-pipeline.mjs |
| `REQ-behavioural-39a83f7f` | A parser exception produces an invalid result with reason parser_threw. | scripts/lib/audit/diff-path-map.mjs |
| `REQ-behavioural-39ddc356` | Drift lint gates invalid plans by matching their basenames against changed-file basenames. | scripts/check-plan-status.mjs |
| `REQ-behavioural-3a008113` | Each discovery model attempt uses a 120-second timeout and no retries. | scripts/model-eval-discovery.mjs |
| `REQ-behavioural-3a0f6c80` | Absent a linter failure, error findings yield exit 1, warnings without errors yield exit 2, and info-only findings yield exit 0. | scripts/claudemd-lint.mjs |
| `REQ-behavioural-3a2724d6` | Architecture-pass findings retain their original categories during architecture-category normalization. | scripts/lib/audit/findings-pipeline.mjs |
| `REQ-behavioural-3abb08c6` | After a capture write, uncaptured deferrals and corrupt round ledgers found by the trail scan are reported as warnings. | scripts/debt-auto-capture.mjs |
| `REQ-behavioural-3b151040` | Reconcile proceeds without gap assessments when the gaps file is absent or invalid, and reports the condition. | scripts/requirements.mjs |
| `REQ-behavioural-3b4038f2` | Rejected scope files are reported on stderr rather than silently dropped. | scripts/lib/audit/legacy-production-audit.mjs |
| `REQ-behavioural-3b55b16c` | The default probe loads the committed anchor-contract fixture bundle rather than a historical revision. | scripts/verify-anchor-contract.mjs |
| `REQ-behavioural-3baf31fe` | SAST triage consumes an operator-supplied SARIF file rather than executing a scanner. | scripts/security-triage.mjs |
| `REQ-behavioural-3bda4e42` | Verify mode skips persistence without failing when cloud is off or no plan ID is supplied. | scripts/ux-lock-run.mjs |
| `REQ-behavioural-3c2410b2` | Live nav verification and URL-based bootstrap may continue when local source discovery fails. | scripts/nav-audit.mjs |
| `REQ-behavioural-3d2e19e7` | A pragma without an eligible declaration is reported as unresolved. | scripts/lib/duplicate-justification-pragma.mjs |
| `REQ-behavioural-3d574378` | Generated plan prompts must require both a Target Paths block and a Section 9 acceptance-criteria block while prohibiting model or provider identification. | scripts/lib/arm-eval/plan-seed.mjs |
| `REQ-behavioural-3da61957` | Referenced chunk scoping also retains chunks declaring names referenced in the initially overlapping chunks. | scripts/lib/code-analysis.mjs |
| `REQ-behavioural-3dcdfaeb` | Finalization runs finding assembly before telemetry and telemetry before persistence. | scripts/lib/audit/run-finalization.mjs |
| `REQ-behavioural-3ddc3a97` | Verification returns an ALL_STATES_FAILED error when no state was collected. | scripts/lib/nav/verify.mjs |
| `REQ-behavioural-3e3aae58` | OSS and xAI model overrides select the first nonblank comma-separated entry before the static pool head. | scripts/lib/model-resolver.mjs |
| `REQ-behavioural-3e9ba0f1` | Bedrock availability depends on a nonempty resolved AWS region, not an Anthropic API key. | scripts/lib/anthropic-client.mjs |
| `REQ-behavioural-3ee8cf47` | Scoped commits pass the named paths to git commit after --, using worktree contents rather than staged contents. | scripts/ship-commit.mjs |
| `REQ-behavioural-3f1ca9ff` | Each declared surface absent from DOM claims must produce a P3 missing-surface finding only when its appliesTo constraints match the current capture context. | scripts/lib/persona-test/consistency.mjs |
| `REQ-behavioural-3f3d3e42` | Bandit selection falls back to global arms without a sample threshold when no context bucket meets the threshold. | scripts/bandit.mjs |
| `REQ-behavioural-3fb70c3f` | Successful refresh output includes the total number of heartbeat failures during the run. | scripts/symbol-index/refresh.mjs |
| `REQ-behavioural-40099dd7` | Without a sinceCommit, gitDiffWithWorkingTree skips the tracked diff, collects untracked paths and sets trackedDiffOmitted to true. | scripts/lib/vcs.mjs |
| `REQ-behavioural-40114292` | The audit-run findings table shows at most the first 200 characters of the first detail line as its summary. | scripts/lib/dashboard/sections/audit-run-detail.mjs |
| `REQ-behavioural-40168078` | Ledger creation is skipped when the public migration ledger already exists. | scripts/setup-postgres.mjs |
| `REQ-behavioural-403d9a5a` | Sweep descriptions warn about removal failures and paths that could not be inspected. | scripts/lib/prepush-sandbox-cleanup.mjs |
| `REQ-behavioural-40dfd80b` | Record-time suppression returns the matched finding ID and cosine for each suppressed finding. | scripts/lib/semantic-suppression.mjs |
| `REQ-behavioural-40fd03ee` | Suppression markers use the syntax configured for the file extension, with slash or hash markers as the default. | scripts/lib/quickfix-patterns.mjs |
| `REQ-behavioural-417ba144` | The subprocess runner forwards child stderr to the parent's stderr. | scripts/lib/subprocess.mjs |
| `REQ-behavioural-41dd4e80` | Dependency comparison returns a reason for both changed and unchanged verdicts. | scripts/lib/dependency-identity.mjs |
| `REQ-behavioural-41e022e9` | Adjacency container scaling is enabled only when ADJACENCY_MAX_CONTAINERS is unset or empty. | scripts/lib/config.mjs |
| `REQ-behavioural-420530b8` | Skills-help search matches case-insensitive substrings of names, one-liners, triggers, or usage examples. | scripts/skills-help.mjs |
| `REQ-behavioural-4243ec72` | By default, duplication selection shows at most 10 matches and returns the remainder as cut matches. | scripts/lib/audit/duplication-report.mjs |
| `REQ-behavioural-42d361b6` | Lock acquisition must treat EEXIST and EPERM as contention and propagate other acquisition errors. | scripts/lib/file-lock.mjs |
| `REQ-behavioural-430f3276` | Importing the surfaces manifest builder must not invoke its CLI entry point. | scripts/build-surfaces-manifest.mjs |
| `REQ-behavioural-4317b5fe` | Collection requires existing transcript and plan paths unless progress or help is requested. | scripts/bakeoff-collect.mjs |
| `REQ-behavioural-433b7a5a` | Target selection accepts a consumer's alias or full name and returns all registered consumers when no target is supplied. | scripts/lib/consumer-repos.mjs |
| `REQ-behavioural-43608b34` | An unresolvable base returns SKIPPED_NO_BASELINE with no changed files. | scripts/lib/audit/diff-scope-resolver.mjs |
| `REQ-behavioural-43610603` | Each lock acquisition permits at most one successful stale recovery before acquiring or failing. | scripts/lib/file-lock.mjs |
| `REQ-behavioural-4373a814` | The full review envelope applies no envelope-level character budget and renders code once. | scripts/lib/final-review/envelope.mjs |
| `REQ-behavioural-4376bc3b` | withRequestCost preserves an existing costUsd value rather than recomputing it. | scripts/lib/model-pricing.mjs |
| `REQ-behavioural-43836e3a` | Visual findings are partitioned by the truthiness of their gateEligible field. | scripts/lib/visual/drift.mjs |
| `REQ-behavioural-441da13e` | A visual divergence with no first-seen lookup result uses the head commit date as its first-seen date. | scripts/lib/visual/drift.mjs |
| `REQ-behavioural-44881f0f` | When no database pool is configured, --check-drift reports a skip and exits successfully. | scripts/setup-postgres.mjs |
| `REQ-behavioural-44c92d03` | If run ID resolution fails, the audit-run collector returns null data without querying cloud state or the store. | scripts/lib/dashboard/collect-audit-run.mjs |
| `REQ-behavioural-44e72294` | Admitted scope files can enter the audit even when the plan does not reference them. | scripts/lib/audit/legacy-production-audit.mjs |
| `REQ-behavioural-454dad36` | The rendered requirements map warns when any ledger requirement has a degraded gap assessment. | scripts/lib/requirements/render.mjs |
| `REQ-behavioural-46252d4f` | Gate 5 passes with a skip detail when the consumer has no package.json. | scripts/lib/sync-isolation-verify.mjs |
| `REQ-behavioural-463d87e5` | Non-exact module resolution probes supported file extensions before directory index files. | scripts/lib/module-graph.mjs |
| `REQ-behavioural-46ac10fa` | A surveyed sandbox with a provably dead owner and no preservation marker is eligible for sweeping immediately. | scripts/lib/prepush-sandbox-cleanup.mjs |
| `REQ-behavioural-46c8ae46` | Manifest generation skips skill directories without SKILL.md. | scripts/build-manifest.mjs |
| `REQ-behavioural-47791b1f` | GPT trigger resolution consults the bandit only when neither deterministic nor exploration firing occurred. | scripts/lib/audit/gpt-sentinel-trigger.mjs |
| `REQ-behavioural-47dd7b32` | The backfill dry run does not write outcome rows but can produce an ambiguity report. | scripts/lib/store/persona-outcomes-hash-backfill.mjs |
| `REQ-behavioural-4853989a` | When frontmatter supplies no usage lines, skill parsing falls back to the markdown body’s Usage section. | scripts/lib/skills-index.mjs |
| `REQ-behavioural-4885cbee` | The branch protection command uses --repo when supplied; otherwise it resolves the repository from the origin remote. | scripts/ensure-branch-protection.mjs |
| `REQ-behavioural-489c2101` | File-reference extraction removes duplicates by default but preserves them when dedupe is false. | scripts/lib/finding-match.mjs |
| `REQ-behavioural-48e231e2` | GPT trigger resolution prioritizes deterministic firing over exploration and sentinel decisions. | scripts/lib/audit/gpt-sentinel-trigger.mjs |
| `REQ-behavioural-49191fab` | Derived bakeoff arms preserve campaign declaration order. | scripts/lib/bakeoff/arms.mjs |
| `REQ-behavioural-491ad3d4` | An explicit no-run-ID opt-out returns opted-out evidence without reading the audit marker. | scripts/lib/commit-trailers.mjs |
| `REQ-behavioural-49851e8f` | Duplicates JSON reports the requested limit, returned count, truncation flag, total, and clusters. | scripts/symbol-index/duplicates.mjs |
| `REQ-behavioural-4add175b` | A stale refresh lock holder is aborted before acquisition is retried, even without force. | scripts/symbol-index/refresh-lock.mjs |
| `REQ-behavioural-4c043385` | A missing matcher schema version or configuration produces the cohort digest v0-unstamped. | scripts/lib/bakeoff/summary.mjs |
| `REQ-behavioural-4c428a94` | A skills:check failure is reported as advisory and does not make an otherwise successful clone update fail. | scripts/update-auditloop.mjs |
| `REQ-behavioural-4c8302df` | Sync target discovery includes existing unregistered skill references whose basenames match canonical Markdown files. | scripts/sync-shared-audit-refs.mjs |
| `REQ-behavioural-4cd1a02a` | Node modules lookup returns null when no existing node_modules path is found up to the filesystem root. | scripts/lib/node-modules-resolver.mjs |
| `REQ-behavioural-4d3a82ee` | A nonempty explicit file allowlist takes precedence over diff recomputation. | scripts/lib/audit-scope.mjs |
| `REQ-behavioural-4d7fc6d7` | Bandit selection chooses only underexplored candidates while any candidate has fewer than the configured minimum pulls. | scripts/bandit.mjs |
| `REQ-behavioural-4da91b11` | Requirements are ranked by exact target match before glob match, and glob match before direct imported-file match. | scripts/lib/requirements/context.mjs |
| `REQ-behavioural-4e0c4481` | When no scripts ancestor exists, the repo-root guard returns without checking cwd. | scripts/lib/assert-repo-root.mjs |
| `REQ-behavioural-4e0e7699` | Explicit identity flags take precedence over audit evidence, including when the flags form an incomplete expectation. | scripts/lib/worktree-identity.mjs |
| `REQ-behavioural-4e153f34` | Session and persistent debt ledger entries are merged for re-raise suppression. | scripts/lib/audit/finding-assembly.mjs |
| `REQ-behavioural-4fea64c0` | Exemption provenance that cannot be verified is reported as unverified rather than as a match. | scripts/check-gate-poison-pills.mjs |
| `REQ-behavioural-5007ba7c` | The cost preflight is suppressed when AUDIT_NO_PREFLIGHT is 1. | scripts/openai-audit.mjs |
| `REQ-behavioural-5047d3d8` | FRICTION_MEMORY_DIR must take precedence over the derived harness memory directory when it is nonempty. | scripts/lib/memory-paths.mjs |
| `REQ-behavioural-508c7bea` | The mutation-test CLI accepts both --target name and --target=name. | scripts/mutation-test.mjs |
| `REQ-behavioural-50c0f826` | Every known consumer receives the same bundle file set, independent of its name or alias. | scripts/lib/sync-inventory.mjs |
| `REQ-behavioural-5190921b` | A 400 identifying reasoning_effort as an unsupported parameter triggers one request without that parameter. | scripts/lib/brainstorm/openai-adapter.mjs |
| `REQ-behavioural-51bf15ff` | Citation extraction ignores candidates inside fenced code blocks, including an unclosed fence through the end of the document. | scripts/lib/doc-citations.mjs |
| `REQ-behavioural-521c50c2` | Environment setting edits must not collapse blank-line runs unless reformat is enabled. | scripts/lib/env-setting.mjs |
| `REQ-behavioural-522996f6` | readEnvLayers reports a composed environment without applying its values to process.env. | scripts/lib/load-shared-env.mjs |
| `REQ-behavioural-527fcd7f` | Each multiline pattern contributes at most one result per matchPatterns call. | scripts/lib/quickfix-patterns.mjs |
| `REQ-behavioural-52b4308b` | Cross-skill inventory output lists sorted registry command names and an empty legacy array. | scripts/cross-skill.mjs |
| `REQ-behavioural-52f38d76` | Markdown assessment reports support both numeric per-pass FP rates and nested store per-pass statistics. | scripts/meta-assess.mjs |
| `REQ-behavioural-53413cb3` | Explain-history writes JSON to --out when supplied and otherwise writes JSON to stdout. | scripts/explain-history.mjs |
| `REQ-behavioural-53be238e` | Unexpected sync check errors are reported on stderr and result in exit code 3, including in JSON mode. | scripts/check-sync.mjs |
| `REQ-behavioural-53d092c0` | Brainstorm production rejects blank topics and arms with fewer than two models. | scripts/lib/arm-eval/producers/brainstorm.mjs |
| `REQ-behavioural-53f2245e` | A mechanically clean architecture report returns no findings without calling the LLM bouncer. | scripts/lib/audit/architecture-pass.mjs |
| `REQ-behavioural-544c2dd5` | A workload failure returns exit code 1 even if teardown also fails. | scripts/db-test-container.mjs |
| `REQ-behavioural-544e5129` | Tiered price lookup without a valid input-token count returns the first tier. | scripts/lib/model-pricing.mjs |
| `REQ-behavioural-5546f17d` | A failed dependency link falls back to installing dependencies in the sandbox. | scripts/prepush-check.mjs |
| `REQ-behavioural-563300bd` | When present, the consumer maintenance script is launched in the background with output redirected to a log. | scripts/install-prepush-hook.mjs |
| `REQ-behavioural-568d1ada` | The skill reference check exits 1 if a selected skill directory is missing or its lint result fails. | scripts/check-skill-refs.mjs |
| `REQ-behavioural-569a9ac2` | The visual JSON envelope includes a divergence key for every supplied blocking finding. | scripts/lib/visual/render.mjs |
| `REQ-behavioural-56b5b2b5` | A failed generator produces exit code 1 even when another generator could not run. | scripts/verify-anchor-contract.mjs |
| `REQ-behavioural-56f45404` | A successfully started dashboard prints DASHBOARD_URL with the actual bound address and port. | scripts/lib/dashboard/serve.mjs |
| `REQ-behavioural-5701a24b` | When exactly one active plan appears in the changed-file names, audit-plan selection chooses that plan. | scripts/lib/plan-status.mjs |
| `REQ-behavioural-576c8c0a` | Autofix reports malformed non-object findings as skipped instead of silently dropping them. | scripts/lib/claudemd/autofix.mjs |
| `REQ-behavioural-5793a84a` | When Git inventory fails, C# detection falls back to the repository filesystem inventory. | scripts/lib/repo-stack.mjs |
| `REQ-behavioural-5797dfce` | A positive integer adjudication limit caps the number of pending rows selected when redo is not requested. | scripts/campaign.mjs |
| `REQ-behavioural-592cf3dc` | The discovery evaluation rejects unknown CLI flags with exit code 2. | scripts/model-eval-discovery.mjs |
| `REQ-behavioural-596e049e` | Structured extraction forwards the caller's cancellation signal and dials to each provider invocation. | scripts/lib/model-eval/structured-extractor.mjs |
| `REQ-behavioural-5a00ed46` | Exclusion matching includes dotfiles and removes matched paths from the supplied file list. | scripts/openai-audit.mjs |
| `REQ-behavioural-5a178eb8` | Coverage notes display at most 25 short file entries and report additional entries when recorded. | scripts/lib/final-review/envelope.mjs |
| `REQ-behavioural-5a5c10f7` | Instruction scanning excludes paths identified as ignored and untracked unless respectGitignore is false. | scripts/lib/claudemd/file-scanner.mjs |
| `REQ-behavioural-5a6175ee` | Container workload steps disable Postgres SSL through both AUDIT_DB_SSL_MODE and PGSSLMODE. | scripts/db-test-container.mjs |
| `REQ-behavioural-5a676cce` | Pre-existing findings are displayed under a separate heading from in-diff findings. | scripts/lib/findings-format.mjs |
| `REQ-behavioural-5ae3197b` | Trigger collision comparison ignores case and whitespace differences but preserves punctuation. | scripts/lib/skill-description-lint.mjs |
| `REQ-behavioural-5af43329` | Store fingerprints are the first 16 lowercase hexadecimal characters of the SHA-256 digest of the database identity. | scripts/lib/db/client.mjs |
| `REQ-behavioural-5b16d93d` | Stage 2 sampling includes every escalated Stage 1 candidate in the mandatory review set. | scripts/lib/audit/final-adjudication.mjs |
| `REQ-behavioural-5b3e5277` | Review recommends promotion only when both reported arm statistics exist and the variant's estimated rate exceeds the parent's. | scripts/evolve-prompts.mjs |
| `REQ-behavioural-5baf97f9` | The interactive-color lint suppresses a selector when an identically normalized selector sets color in any supplied source. | scripts/lib/visual/interactive-color-lint.mjs |
| `REQ-behavioural-5c261997` | Dependency installation is skipped when the consumer has no package.json or all required and optional dependencies are present. | scripts/lib/install/deps.mjs |
| `REQ-behavioural-5d206a92` | Repository root discovery falls back to the resolved starting directory when git root discovery fails. | scripts/lib/sync-manifest.mjs |
| `REQ-behavioural-5d6054bb` | A matched stage1-mechanical dismissal can reopen on a directly changed affected file without a reopen declaration. | scripts/lib/ledger.mjs |
| `REQ-behavioural-5db08a10` | When semantic cluster metrics are unavailable, cluster-density evaluation uses the trigram metric. | scripts/memory-health.mjs |
| `REQ-behavioural-5dc709b2` | The generator copies source skills only to .claude/skills and does not generate .github/skills. | scripts/regenerate-skill-copies.mjs |
| `REQ-behavioural-5e164672` | The evolve CLI reports a Claude availability error and can continue without an Anthropic provider. | scripts/evolve-prompts.mjs |
| `REQ-behavioural-5e282d4b` | Each drift report copy section displays at most 20 groups and reports how many additional groups are omitted. | scripts/lib/arch-render.mjs |
| `REQ-behavioural-5e67e409` | If an envelope cannot be admitted or created, the live store write is still attempted. | scripts/lib/durable-write.mjs |
| `REQ-behavioural-5ef919df` | Gating fails on findings whose source-file and target pair is absent from the baseline. | scripts/check-docs-refs.mjs |
| `REQ-behavioural-5f6599e9` | The combined pass writes cloudFpSuppressedCount only when cloudEnabled is true. | scripts/lib/suppression-policy.mjs |
| `REQ-behavioural-5f75fc0e` | Partially graded worksheets produce a warning and manifest aggregation uses only graded rows. | scripts/cheap-triager-validate.mjs |
| `REQ-behavioural-5f7e5f4a` | A verified replacement with --fix in non-JSON mode returns exit code 6 if no TTY is available. | scripts/azure-doctor.mjs |
| `REQ-behavioural-5fb34e71` | A nonempty neighbourhood callout displays at most five records and includes all records in its appendix. | scripts/lib/arch-render.mjs |
| `REQ-behavioural-61e33d42` | Fallback duplication matches have MEDIUM severity and are marked as fallback rather than direct. | scripts/lib/audit/duplication-report.mjs |
| `REQ-behavioural-62735204` | Security statistics query failures must return the empty cloud:false result and log the failure to stderr. | scripts/lib/store/security.mjs |
| `REQ-behavioural-62a14773` | When findings exist but none are labelled, the outcomes CLI includes a diagnostic warning in stdout JSON. | scripts/write-code-outcomes.mjs |
| `REQ-behavioural-62cad97a` | With --no-op-if-empty, debt-comment output is suppressed when touched debt is below threshold and recurring debt is empty. | scripts/debt-pr-comment.mjs |
| `REQ-behavioural-62e657eb` | A non-conformant judge answer is retried with corrective feedback requesting a complete response. | scripts/lib/arm-eval/judge.mjs |
| `REQ-behavioural-630e061f` | Every eligible symbol is emitted with its resulting purposeSummary, including null when unresolved. | scripts/symbol-index/summarise.mjs |
| `REQ-behavioural-63715a69` | Per-entry writes skip rewriting an entry whose serialized bytes are unchanged. | scripts/lib/debt-ledger.mjs |
| `REQ-behavioural-63ba8c9a` | By default, a changed file alone does not reopen a matched judgment dismissal unless the finding declares is_reopened true. | scripts/lib/ledger.mjs |
| `REQ-behavioural-63dfb551` | A dry run reports unowned collisions that would abort a real synchronization. | scripts/sync-to-repos.mjs |
| `REQ-behavioural-644b076f` | A successful shadow observation read marks the result truncated when the returned row count equals the requested limit. | scripts/lib/store/tiered-shadow.mjs |
| `REQ-behavioural-64f47ece` | Every V2 pass prompt includes the evidence contract. | scripts/lib/prompt-seeds.mjs |
| `REQ-behavioural-656a665c` | Skills-help JSON wraps a skill list in a skills property but emits a detail result as a single skill object. | scripts/skills-help.mjs |
| `REQ-behavioural-657dce32` | A gap projection retains at least one finding when the primary reported findings, even if that exceeds the requested budget. | scripts/lib/final-review/gap-projection.mjs |
| `REQ-behavioural-6644ba3e` | The probe defaults to three runs per generator and permits any positive integer run count. | scripts/verify-anchor-contract.mjs |
| `REQ-behavioural-6696d363` | The docs placement check rejects format values other than json with exit code 2. | scripts/check-docs-placement.mjs |
| `REQ-behavioural-6759ad00` | A failed active-snapshot lookup does not prevent an otherwise valid interactive embedding fix. | scripts/azure-doctor.mjs |
| `REQ-behavioural-6794420f` | An unresolved concern reference is reported without rejecting the other rulings in the batch. | scripts/write-ledger-entries.mjs |
| `REQ-behavioural-6802e05f` | When multiple promotion conditions apply, the mode decision prioritizes provenance, then missing anchor, then ownership epoch. | scripts/symbol-index/refresh-mode.mjs |
| `REQ-behavioural-68700067` | Promotion reports classification, snapshot-upsert, and arm-run recording refusals with their snapshot IDs and reasons. | scripts/lib/campaign/promote.mjs |
| `REQ-behavioural-6880b1c7` | Changed-scope relitigation declined for an undeclared judgment dismissal is flagged and counted in suppression telemetry. | scripts/lib/ledger.mjs |
| `REQ-behavioural-688786b2` | Plan extraction reports the pre-fuzzy regex-resolvable count separately from the number of fuzzy-added paths. | scripts/lib/plan-paths.mjs |
| `REQ-behavioural-693c8197` | The coverage gate returns exit code 2 for degraded or unverified verdicts only when enforcement is enabled. | scripts/lib/symbol-index/graph-verdict.mjs |
| `REQ-behavioural-69412f45` | Prunable-run selection is global across repositories and filters by status or retention class. | scripts/lib/store/arch/refresh-runs.mjs |
| `REQ-behavioural-695df65f` | When cloud is disabled, the audit-run collector returns cloud_disabled without querying run metadata or findings. | scripts/lib/dashboard/collect-audit-run.mjs |
| `REQ-behavioural-69ab7895` | Inferred-only requirements are eligible for display only in planned code audits and only at exact-match rank. | scripts/lib/requirements/context.mjs |
| `REQ-behavioural-6a95e9e5` | The RLS check accepts both --format=json and --format json for JSON output. | scripts/check-rls.mjs |
| `REQ-behavioural-6ab47d10` | Classification normalization supplies not-provided-by-capture-source when an object lacks both a classification and a nonblank unavailable reason. | scripts/lib/schemas.mjs |
| `REQ-behavioural-6af97928` | An active pending-shadow uniqueness violation is reported as EvalRunAlreadyActiveError. | scripts/lib/store/model-eval.mjs |
| `REQ-behavioural-6b2a73f5` | The production clean-region adapter returns the first new finding as a missed candidate when new_findings is nonempty. | scripts/lib/audit/final-adjudication.mjs |
| `REQ-behavioural-6b322ea9` | The skip threshold and minimum hits are resolved from process environment at module initialization, not per cache load. | scripts/lib/quickfix-patterns.mjs |
| `REQ-behavioural-6b388195` | Importing the schema fixture generator does not run its database preflight or generate a fixture. | scripts/postgres-parity/generate-expected-schema.mjs |
| `REQ-behavioural-6bde85e3` | The dashboard warns when the cloud observation read was truncated. | scripts/lib/dashboard/sections/tiered-shadow.mjs |
| `REQ-behavioural-6c108634` | Shared visible-token budgets are 400 for shallow, 800 for standard, and 1600 for deep. | scripts/lib/brainstorm/depth-config.mjs |
| `REQ-behavioural-6c42142e` | Skill entry-point collection includes existing top-level scripts named by skill documents only when no npm command mentions their path. | scripts/lib/dashboard/collect-cli.mjs |
| `REQ-behavioural-6cc3a903` | AGENTS.md size and kernel checks run even when no CLAUDE.md exists in the same directory. | scripts/check-context-drift.mjs |
| `REQ-behavioural-6d6831b7` | When finish runs, an enabled existing consumer-local hook can refuse the push with its own exit status. | scripts/install-prepush-hook.mjs |
| `REQ-behavioural-6d882613` | Symbol copy-forward retains the prior domain tag when the retag callback returns a falsy value. | scripts/lib/store/arch/symbols.mjs |
| `REQ-behavioural-6d96dfc8` | When an adjudicator promotion has an active shadow run, it checks or finalizes that run instead of starting a new ground-truth check. | scripts/model-eval-adjudicator.mjs |
| `REQ-behavioural-6df92c9d` | A busy explicit dashboard port causes failure rather than trying another port. | scripts/lib/dashboard/serve.mjs |
| `REQ-behavioural-6e914405` | A missing intent document is treated as having no documented domains by the drift check. | scripts/check-architecture-intent-drift.mjs |
| `REQ-behavioural-6e96d484` | Importing the extractor does not start its command-line extraction run. | scripts/symbol-index/extract.mjs |
| `REQ-behavioural-6e972235` | Skill root discovery prefers skills/ over .claude/skills/ when both exist. | scripts/lib/skills-index.mjs |
| `REQ-behavioural-6efbe3a5` | An unknown skills-help detail name exits with an error and suggests up to five names containing the supplied text. | scripts/skills-help.mjs |
| `REQ-behavioural-6f970d54` | When --gates is omitted, the CLI selects every gate in ALL_GATES. | scripts/lib/sync-isolation-verify.mjs |
| `REQ-behavioural-6fe55700` | The session judge runs only when at least two eligible outputs are available. | scripts/lib/arm-eval/run.mjs |
| `REQ-behavioural-704d35fa` | Dismissed and wont_fix findings are closed across sessions, while stale findings remain open when observed. | scripts/lib/store/persona-outcomes.mjs |
| `REQ-behavioural-7096a22f` | Brainstorm requests send the system prompt and user topic as separate system and user messages. | scripts/lib/brainstorm/openai-adapter.mjs |
| `REQ-behavioural-719f1963` | Catalog failure or an empty usable catalog falls back to the static ordered embedding candidate list. | scripts/lib/azure/embed-discovery.mjs |
| `REQ-behavioural-71cbb0d3` | A local entry matching a base consumer by name or alias replaces that base entry. | scripts/lib/consumer-repos.mjs |
| `REQ-behavioural-71f05127` | The dashboard displays a recorded Phase 14 decision as closed even when the comparison window is met. | scripts/lib/dashboard/sections/tiered-shadow.mjs |
| `REQ-behavioural-73ac17cf` | The backend and frontend rubrics include the shared cost checklist. | scripts/lib/prompt-seeds.mjs |
| `REQ-behavioural-73c1e78f` | The human-readable root-cruise cost report does not assign a numeric pass or fail verdict. | scripts/spikes/observed-graph-discovery-spike.mjs |
| `REQ-behavioural-740e4617` | The version checker skips the upstream comparison in the source repository and exits successfully. | scripts/check-audit-tool-version.mjs |
| `REQ-behavioural-74246143` | Effective severity comes from verdictSeverity when verification exists and from the original severity otherwise. | scripts/lib/audit/finding-verification.mjs |
| `REQ-behavioural-74a74a82` | A missing gate-contract baseline is treated as an empty set of exemptions. | scripts/check-gate-contracts.mjs |
| `REQ-behavioural-74e94b45` | Claude visible-token budgets are 800 for shallow, 1400 for standard, and 3000 for deep. | scripts/lib/brainstorm/depth-config.mjs |
| `REQ-behavioural-74f3846a` | Patch-only resolution without both refs returns SKIPPED_PATCH_ONLY_MODE with no changed files. | scripts/lib/audit/diff-scope-resolver.mjs |
| `REQ-behavioural-7533ebe6` | The event-wiring pass processes raw findings with the ledger and plan content before converting survivors to standard findings. | scripts/lib/audit/event-wiring-pass.mjs |
| `REQ-behavioural-756d517a` | The Mermaid linter warns about recognized unquoted labels containing <br or non-ASCII characters outside state diagrams. | scripts/lint-plan-mermaid.mjs |
| `REQ-behavioural-758f91ca` | The shadowing skill surfaces are .github/skills and .agents/skills, and the live surface is .claude/skills. | scripts/lib/skill-surface-identity.mjs |
| `REQ-behavioural-761eee03` | Classification normalization returns null and non-object inputs unchanged for subsequent validation. | scripts/lib/schemas.mjs |
| `REQ-behavioural-76a2a40a` | The filesystem inventory fallback excludes dependency, build, cache, and audit directories listed by the module. | scripts/lib/arch-intent/adapter-contract.mjs |
| `REQ-behavioural-76b5b556` | The adjudicator prompt directs the model to verify plan-document claims against the plan text rather than reject them for being prose. | scripts/lib/campaign/adjudicate.mjs |
| `REQ-behavioural-76bc680e` | Pool construction announces the store descriptor on stderr rather than stdout. | scripts/lib/db/client.mjs |
| `REQ-behavioural-77e87daa` | A manifest without a layout parses as a legacy-layout manifest. | scripts/lib/sync-manifest.mjs |
| `REQ-behavioural-78b938e0` | Prompts containing the domain-boundary restriction instruct that coupling findings use the exact category Coupling concern. | scripts/lib/prompt-seeds.mjs |
| `REQ-behavioural-78bbefb2` | A dry-run summary distinguishes rows sent to the adjudicator from rows forced unverifiable without a provider call. | scripts/lib/campaign/adjudicate.mjs |
| `REQ-behavioural-78e1f3f2` | Audit cleanup warns on filesystem scan errors other than missing paths. | scripts/audit-clean.mjs |
| `REQ-behavioural-7907e755` | When anchoring changes an explicit base, the result must include the original base as requestedBase. | scripts/lib/push-range.mjs |
| `REQ-behavioural-79154031` | The judge payload must omit candidate/baseline and model identity, assign opaque blind IDs, and shuffle pooled candidate and baseline findings before submission to the judge. | scripts/lib/model-eval/blind-judge.mjs |
| `REQ-behavioural-7994e212` | The composed suppression pipeline applies the local FP pass before the cloud FP pass. | scripts/lib/suppression-policy.mjs |
| `REQ-behavioural-7a7e23fe` | Cross-pass suppression candidates must have similarity strictly greater than 0.8. | scripts/lib/ledger.mjs |
| `REQ-behavioural-7ac0fb06` | Evolution returns NO_ACTION when the lowest eligible EWR exceeds 0.7. | scripts/evolve-prompts.mjs |
| `REQ-behavioural-7ad72b3c` | A calibration report retains raw metrics alongside metrics computed with available adjudications. | scripts/lib/arch-memory/calibrate.mjs |
| `REQ-behavioural-7aeee405` | An unassessed matcher-threshold sweep passes its gate but produces an unassessed-sensitivity advisory. | scripts/lib/campaign/verdict.mjs |
| `REQ-behavioural-7b0586da` | Apply reports counts of repointed child rows, deleted legacy rows, and dropped collision rows. | scripts/reconcile-repo-identity.mjs |
| `REQ-behavioural-7b0b66de` | Arm-eval capture does not spawn when the experiment type or a nonblank task is missing. | scripts/lib/arm-eval/capture-trigger.mjs |
| `REQ-behavioural-7b31d438` | Lifting an exclusion distinguishes an already lifted matching exclusion from a target with no matching exclusion. | scripts/lib/store/campaign.mjs |
| `REQ-behavioural-7b8857b2` | Normal regeneration removes an existing deprecated .github/skills path before copying destination skills. | scripts/regenerate-skill-copies.mjs |
| `REQ-behavioural-7b952f22` | Outcome resolution queries at most 500 unresolved decisions with a cutoff 30 minutes before the query. | scripts/learning/backfill-outcomes.mjs |
| `REQ-behavioural-7babb8ad` | Cluster refresh failures for one repository do not prevent refresh attempts for subsequent repositories. | scripts/learning/backfill-outcomes.mjs |
| `REQ-behavioural-7bb63d7a` | A generic 404 without a positive Responses-unsupported signal is classified as fatal. | scripts/lib/openai-responses-capability.mjs |
| `REQ-behavioural-7c15f4f7` | Architecture-intent matching is case-insensitive and covers architect, schema, migration, refactor, design, and the two structure and best-approach phrases. | scripts/lib/brainstorm/depth-config.mjs |
| `REQ-behavioural-7c5bb569` | The Azure limits diagnostic continues to later deployment probes when an individual probe fails. | scripts/azure-limits.mjs |
| `REQ-behavioural-7c64f142` | Bootstrap generates an allowedDeps baseline only when --baseline-from-graph is supplied. | scripts/arch-intent-bootstrap.mjs |
| `REQ-behavioural-7cb408ab` | Plan discovery excludes non-Markdown files and filenames containing -audit-summary, case-insensitively. | scripts/lib/dashboard/collect-reference.mjs |
| `REQ-behavioural-7cb8dca4` | The plan-paths CLI warns below the fuzzy threshold but exits successfully after a readable plan is processed. | scripts/lib/plan-paths.mjs |
| `REQ-behavioural-7cc58835` | An assessment skips when the resolved outcome count is below the configured minimum, even with --force. | scripts/meta-assess.mjs |
| `REQ-behavioural-7cc96b50` | Failure to persist a live nav verification result is logged and does not fail the verification. | scripts/nav-audit.mjs |
| `REQ-behavioural-7d4bc839` | A refuted existence claim has verdict severity LOW and does not count toward the verdict. | scripts/lib/audit/finding-verification.mjs |
| `REQ-behavioural-7d4f2567` | Extra-hash patching skips unreadable extra files and returns false rather than throwing on an overall patch failure. | scripts/lib/sync-manifest.mjs |
| `REQ-behavioural-7dcb379f` | A capture invocation requires exactly one of --ledger, --final-review, --meta-decision, or --add. | scripts/debt-auto-capture.mjs |
| `REQ-behavioural-7eada90c` | Stale CLI-flag baseline entries are reported without independently failing the check. | scripts/check-cli-flags.mjs |
| `REQ-behavioural-7eb74ef9` | Replay uses the historical baseline for each candidate or baseline policy path that is omitted. | scripts/learning/replay.mjs |
| `REQ-behavioural-7f2bb525` | Stage 1 selects the resolved triager model only when an OSS provider call is available. | scripts/lib/audit/tiered-model-selection.mjs |
| `REQ-behavioural-7f3595de` | The refresh-run projection allowlist is not exported through the arch-memory barrel. | scripts/lib/store/arch/refresh-runs.mjs |
| `REQ-behavioural-7f405fb6` | Cross-pass suppression candidates are considered only when no same-pass candidates overlap the finding's file scope. | scripts/lib/ledger.mjs |
| `REQ-behavioural-7f777a7d` | The grades parser accepts the two-column header and its optional reason-column extension. | scripts/cheap-triager-validate.mjs |
| `REQ-behavioural-7fa69519` | Local registry lookup prefers the running checkout and falls back to the main checkout when their roots differ. | scripts/lib/consumer-repos.mjs |
| `REQ-behavioural-7fd5ca8e` | A judge session rejects fewer than two outputs. | scripts/lib/arm-eval/judge.mjs |
| `REQ-behavioural-80398884` | A declined live write that is not applied is reported as skipped, including when envelope creation is unavailable. | scripts/lib/durable-write.mjs |
| `REQ-behavioural-8077825d` | Issue listings are unscoped by repository unless a repoId filter is supplied. | scripts/lib/store/upstream-issues.mjs |
| `REQ-behavioural-80d574c8` | Replay defaults to JSON output and accepts only json or markdown as a supplied format. | scripts/learning/replay.mjs |
| `REQ-behavioural-8126ae31` | Providers other than azure-claude and openai receive null reasoning effort from provider-call resolution. | scripts/lib/brainstorm/depth-config.mjs |
| `REQ-behavioural-812edaed` | Adjacency candidate findings are quick fixes and are never marked reopened. | scripts/lib/audit/adjacency-report.mjs |
| `REQ-behavioural-81340b4e` | Ownership sidecar and watermark write failures are reported without failing an otherwise successful sync. | scripts/sync-to-repos.mjs |
| `REQ-behavioural-815177fb` | Mermaid lint warnings alone do not cause a nonzero exit; errors cause exit 1. | scripts/lint-plan-mermaid.mjs |
| `REQ-behavioural-81532c5c` | Full-DOM capture is opt-in and runs only for the base capture group. | scripts/lib/visual/extract.mjs |
| `REQ-behavioural-817154ee` | When Azure is active and MODEL_CATALOG_REFRESH is unset, configuration sets it to skip without overriding an existing value. | scripts/lib/config.mjs |
| `REQ-behavioural-81c1fe3e` | Fuzzy discovery runs only when fewer than five regex-extracted citations resolve before fuzzy discovery. | scripts/lib/plan-paths.mjs |
| `REQ-behavioural-8299e424` | An unexpected exception during target skill-surface inspection must be warned about without aborting the entire sync. | scripts/sync-to-repos.mjs |
| `REQ-behavioural-82d9805c` | The verdict command exits with code 3 when cohort evidence is unavailable or the decision is not eligible. | scripts/campaign.mjs |
| `REQ-behavioural-830f9679` | Ledger capture selects entries whose ruling is defer and does not capture other rulings. | scripts/debt-auto-capture.mjs |
| `REQ-behavioural-83fc8363` | If theme filtering selects no themes, extraction captures a default theme for each device. | scripts/lib/visual/extract.mjs |
| `REQ-behavioural-84a18e32` | Shadow failure classification marks egress refusals as refused-egress and describes failures as non-gating. | scripts/lib/audit-shadow.mjs |
| `REQ-behavioural-84bcd945` | A stack adapter failure does not prevent analysis of subsequent stacks. | scripts/lib/arch-intent/adapter-contract.mjs |
| `REQ-behavioural-851ea7d8` | The architecture pass skips analysis when allowedDeps is null. | scripts/lib/audit/architecture-pass.mjs |
| `REQ-behavioural-8546c5b1` | The canary coverage rule is skipped when the lints are disabled or no canary pattern is configured. | scripts/lib/efficacy-lints.mjs |
| `REQ-behavioural-85844030` | Concurrent drain calls share the same in-flight flush. | scripts/lib/learning/decision-logger.mjs |
| `REQ-behavioural-859588b7` | Importing the audit module does not invoke its CLI main function. | scripts/openai-audit.mjs |
| `REQ-behavioural-85e7117d` | The string-only context reader returns the context produced by the detailed reader. | scripts/lib/audit-scope.mjs |
| `REQ-behavioural-86199f7d` | When Azure is inactive, the deployment doctor exits successfully without probing or writing the env file. | scripts/azure-doctor.mjs |
| `REQ-behavioural-8619d6f3` | A failed workload step prevents subsequent workload steps from running. | scripts/db-test-container.mjs |
| `REQ-behavioural-869e9370` | Worksheet lookup with create disabled does not insert a worksheet. | scripts/lib/store/campaign.mjs |
| `REQ-behavioural-86c6855c` | Pinned citations may reference root-level files; unpinned candidates are reported only when their paths contain a slash. | scripts/lib/doc-citations.mjs |
| `REQ-behavioural-8768e70a` | Clean-region call failures are returned with the file and error message without aborting the remaining clean-region reviews. | scripts/lib/audit/final-adjudication.mjs |
| `REQ-behavioural-87cc9f3c` | Only thin and gap are reduced scopes, and only gap is a non-blind scope. | scripts/lib/final-review/scope.mjs |
| `REQ-behavioural-885565b8` | An extract idle timeout retains records already received and allows the pipeline to continue. | scripts/symbol-index/refresh-subprocess.mjs |
| `REQ-behavioural-8863ec14` | A failed contamination count leaves the ground-truth rows available and reports the count as null. | scripts/lib/store/model-ab.mjs |
| `REQ-behavioural-88cbbbdf` | Report-only scans do not fail solely because reference findings or drift exist. | scripts/check-docs-refs.mjs |
| `REQ-behavioural-8906059e` | A local outcome write without an idempotency key appends without consulting the finalized marker. | scripts/lib/outcome-sync.mjs |
| `REQ-behavioural-89515428` | Unsupported logical tier and provider combinations return null from sentinelForTier. | scripts/lib/model-resolver.mjs |
| `REQ-behavioural-89574085` | Consumer-declared extra ignore patterns are included in the managed .gitignore block. | scripts/sync-to-repos.mjs |
| `REQ-behavioural-89750b4e` | Directory fsync is not attempted on Windows. | scripts/lib/install/transaction.mjs |
| `REQ-behavioural-8b1f47f7` | Banner injection leaves content unchanged when the destination does not start with scripts/.claude-skills/. | scripts/lib/sync-banner.mjs |
| `REQ-behavioural-8b28981e` | In select mode, stdout contains only the selected repo-relative path followed by a newline, or nothing. | scripts/check-plan-status.mjs |
| `REQ-behavioural-8c00ffc7` | A completed consistency run returns exit code 0 when canary expectations pass and 2 when they fail. | scripts/persona-consistency-run.mjs |
| `REQ-behavioural-8c54a6bb` | The scanner extracts supported docs Markdown citations from every scanned text file. | scripts/check-docs-refs.mjs |
| `REQ-behavioural-8c798449` | Nav bootstrap continues without persona seeds when the reachability evidence reader fails. | scripts/nav-audit.mjs |
| `REQ-behavioural-8cc09d12` | The plan-paths CLI exits unsuccessfully when no plan file is supplied or the plan file cannot be read. | scripts/lib/plan-paths.mjs |
| `REQ-behavioural-8cf1a241` | The shape profile exposes package-manager ambiguity and invalid-declaration status separately from the selected package-manager name. | scripts/lib/fit-check/detect.mjs |
| `REQ-behavioural-8d03e30e` | A GPT generator must be invoked only when both an adapter is supplied and the caller-provided trigger decision fires, and otherwise must record a skipped outcome with the applicable reason. | scripts/lib/audit/discovery-portfolio.mjs |
| `REQ-behavioural-8d209063` | A wont_fix transition requires a nonblank note. | scripts/lib/upstream/commands.mjs |
| `REQ-behavioural-8d3dff06` | Oversized context files without changed-line ranges use a whole-line head cut as their base render. | scripts/lib/audit-scope.mjs |
| `REQ-behavioural-8d5c77f9` | Commit scope classification accepts absent paths still in the index or identified as blobs at HEAD. | scripts/lib/worktree-identity.mjs |
| `REQ-behavioural-8de70c2c` | A justified duplication pair is suppressed unless the changed symbol has diverged from its target. | scripts/lib/audit/duplication-detector.mjs |
| `REQ-behavioural-8dfa1212` | Repository inventory falls back to a filesystem walk when Git path discovery fails. | scripts/lib/arch-intent/adapter-contract.mjs |
| `REQ-behavioural-8e436229` | Architecture bouncer findings without a file-like section are retained by the grounding filter. | scripts/lib/audit/architecture-pass.mjs |
| `REQ-behavioural-8f65497b` | Passing redactor: null disables the factory's egress redaction. | scripts/lib/anthropic-client.mjs |
| `REQ-behavioural-908817d4` | Nonempty destination content identical to nonempty source content is classified as provably owned. | scripts/lib/sync-ownership.mjs |
| `REQ-behavioural-90a0e6f1` | Each prepared persona or click-test pass must specify browser_resize as its expected first MCP call with the selected viewport dimensions. | scripts/lib/device-presets.mjs |
| `REQ-behavioural-90a3b919` | A nonempty AUDIT_PREPUSH_PLAN overrides automatic plan selection when its path exists. | scripts/check-plan-status.mjs |
| `REQ-behavioural-90ad33f3` | A fit-check report write failure emits a warning but does not change the successful diagnostic exit code. | scripts/skills-fit-check.mjs |
| `REQ-behavioural-90d0d2fc` | An unregistered repository returns cloud=true, repoRegistered=false, and no neighbourhood records. | scripts/lib/neighbourhood-query.mjs |
| `REQ-behavioural-90deca0d` | Ship health renders a warning panel when the source status is in ui.NON_OK. | scripts/lib/dashboard/sections/ship-health.mjs |
| `REQ-behavioural-90f91879` | Each stdout chunk resets the active idle timeout, even if it contains no complete line. | scripts/lib/subprocess.mjs |
| `REQ-behavioural-9105bc0e` | Informational drift findings alone do not cause a nonzero exit, including in strict mode. | scripts/check-context-drift.mjs |
| `REQ-behavioural-91bc042e` | Auditor corpus selection prefers the explicit CLI corpus, then the resolved manifest corpus, then the default corpus. | scripts/lib/model-eval/executors.mjs |
| `REQ-behavioural-91d2f402` | Symbol snapshot listings are ordered by file path and then start line before pagination. | scripts/lib/store/arch/symbols.mjs |
| `REQ-behavioural-92694b7c` | The drift CLI skips with exit code 0 when cloud storage is disabled. | scripts/symbol-index/drift.mjs |
| `REQ-behavioural-926d773c` | An unreadable or unparseable shared environment file does not throw from the shared environment loader. | scripts/lib/load-shared-env.mjs |
| `REQ-behavioural-92ae168a` | An unknown cross-skill subcommand produces an UNKNOWN_SUBCOMMAND envelope and exits with code 2. | scripts/cross-skill.mjs |
| `REQ-behavioural-92c43f2b` | Missing tieredShadow historical-completion and exclusion counts default to zero. | scripts/lib/dashboard/schema.mjs |
| `REQ-behavioural-93b45718` | Preflight, tier, and shard runs identify their verdicts as less than a full-suite verdict. | scripts/run-tests.mjs |
| `REQ-behavioural-93e0ac08` | A policy pack is loaded only when at least one requested artifact was attached and --no-policy was not supplied. | scripts/brainstorm-round.mjs |
| `REQ-behavioural-944d7579` | Incident neighbourhood RPC failures must be rethrown with code RPC_ERROR. | scripts/lib/store/security.mjs |
| `REQ-behavioural-94607d5e` | A successfully parsed diff with all sections filtered out produces an empty discovery scope. | scripts/lib/audit/discovery-diff-scope.mjs |
| `REQ-behavioural-949e5edb` | Recovery of a staged journal attempts to discard its remaining temporary files rather than rename them into place. | scripts/lib/install/transaction.mjs |
| `REQ-behavioural-969ae50e` | Target extraction prefers a usable href over destination-bearing data attributes. | scripts/lib/nav/verify.mjs |
| `REQ-behavioural-96b75f33` | Friction neighbourhood requires a truthy repository ID and returns an empty array when the RPC result is not an array. | scripts/lib/db/rpc.mjs |
| `REQ-behavioural-96cc9719` | A failure to write incident audit events is logged but does not itself fail the refresh. | scripts/security-memory/refresh-incidents.mjs |
| `REQ-behavioural-96e8380e` | Scope merging admits non-auditable extensions only when their normalized paths appear in requiredPaths. | scripts/lib/plan-paths.mjs |
| `REQ-behavioural-96fb00cb` | When cloud learning is disabled, backfill returns successfully without draining, resolving, refreshing clusters, or rebuilding stats. | scripts/learning/backfill-outcomes.mjs |
| `REQ-behavioural-978d71c0` | matchPatterns performs its matching synchronously without filesystem or network I/O. | scripts/lib/quickfix-patterns.mjs |
| `REQ-behavioural-978e3ea8` | An explicitly requested timeout is returned verbatim, even when it is below the default timeout floor. | scripts/lib/brainstorm/depth-config.mjs |
| `REQ-behavioural-989a9b0c` | The default generator selection probes both sonnet and glm. | scripts/verify-anchor-contract.mjs |
| `REQ-behavioural-9961942a` | Only active requirements are eligible for non-planned-code-audit rubrics. | scripts/lib/requirements/context.mjs |
| `REQ-behavioural-99798a67` | Shadow-review provider, model, and scope remain trimmed raw values or null rather than being validated during configuration import. | scripts/lib/config.mjs |
| `REQ-behavioural-99b1c165` | Valid required subjects absent from the change record are included in the coverage ledger as required context. | scripts/lib/audit/file-coverage.mjs |
| `REQ-behavioural-99b7b04f` | A heartbeat returns whether a matching running row was updated, except that cloud-disabled heartbeats return true. | scripts/lib/store/arch/refresh-runs.mjs |
| `REQ-behavioural-99eaa640` | A busy non-explicit dashboard port triggers up to 20 attempts on successive higher ports. | scripts/lib/dashboard/serve.mjs |
| `REQ-behavioural-9a6cbe82` | File extension matching for profile lookup is case-insensitive. | scripts/lib/language-profiles.mjs |
| `REQ-behavioural-9a6e112b` | A route-resolution error in claudeAvailability returns unavailable with an error message rather than throwing. | scripts/lib/anthropic-client.mjs |
| `REQ-behavioural-9a6efc47` | An allowed divergence overwrite is reported per file and recorded in the sync receipt. | scripts/sync-to-repos.mjs |
| `REQ-behavioural-9a826ec3` | Importing the summariser does not start its stdin-reading main routine. | scripts/symbol-index/summarise.mjs |
| `REQ-behavioural-9abf683c` | Telemetry export requires both TELEMETRY_CONSUMER_ALIAS and TELEMETRY_DROP_DIR and passes a 24-hour age threshold. | scripts/maintenance-checks.mjs |
| `REQ-behavioural-9ac09fed` | An advisory finding never counts toward the verdict, even if its verification says otherwise. | scripts/lib/audit/finding-verification.mjs |
| `REQ-behavioural-9ac971dc` | When changed files are supplied, same-file batch warnings exclude files outside that list. | scripts/debt-auto-capture.mjs |
| `REQ-behavioural-9b818653` | A non-positive or non-finite batch length receives the maximum output-token ceiling of 16384. | scripts/symbol-index/summarise.mjs |
| `REQ-behavioural-9bd732b7` | The truncated-response message includes finite ceiling and thinking-token counts when supplied and omits non-finite counts. | scripts/lib/brainstorm/depth-config.mjs |
| `REQ-behavioural-9d0f798c` | A declined interactive deployment fix returns exit code 130 and leaves the env file unchanged. | scripts/azure-doctor.mjs |
| `REQ-behavioural-9ddd4c30` | An adjacency keep decision has HIGH severity only when the model specifies HIGH; otherwise its finding is MEDIUM. | scripts/lib/audit/adjacency-report.mjs |
| `REQ-behavioural-9e0c7a32` | Each copy-group path list displays at most 10 paths and reports how many additional paths are omitted. | scripts/lib/arch-render.mjs |
| `REQ-behavioural-9e53f6f5` | Memory-health metrics default to a 30-day window, 0.6 re-raise similarity, 0.5 cluster similarity and 1000 pairs per repository. | scripts/lib/db/rpc.mjs |
| `REQ-behavioural-9e8426ea` | Git results are selected round-robin across nonempty source queues up to the requested limit. | scripts/explain-history.mjs |
| `REQ-behavioural-9f4c4c79` | Without a ceiling override, azure-claude uses its tier-specific ceiling and other providers use the shared resolved ceiling. | scripts/lib/brainstorm/depth-config.mjs |
| `REQ-behavioural-9f6235ba` | Resolving a subdirectory, main-worktree fallback, or outside-repository .env invokes the notice callback with its path and reason. | scripts/lib/shared-cloud-config.mjs |
| `REQ-behavioural-9f85475c` | Reduced final-review scope selects base code paths from the transcript's changed files through the in-scope selector. | scripts/lib/final-review/scope.mjs |
| `REQ-behavioural-9fc4da29` | Lifecycle updates apply only to session entries, including entries with no explicit source. | scripts/lib/ledger.mjs |
| `REQ-behavioural-9fe5be3d` | An identical pair involving a production file is reportable only when each symbol has at least 45 tokens. | scripts/lib/audit/duplication-detector.mjs |
| `REQ-behavioural-a0107405` | When an unsupported floor permits fallback, both CLIs retry their primary query with minLines set to zero. | scripts/symbol-index/drift.mjs, scripts/symbol-index/duplicates.mjs |
| `REQ-behavioural-a0351149` | The classification rubric inserts the supplied source kind and source name into its per-finding instructions. | scripts/lib/prompt-seeds.mjs |
| `REQ-behavioural-a03c45cf` | The dashboard serve command reports degraded builds and starts the server anyway. | scripts/build-dashboard.mjs |
| `REQ-behavioural-a0af8c38` | A finding is cross-cutting when explicitly marked so or when affectedFiles contains more than one entry. | scripts/lib/audit/detector.mjs |
| `REQ-behavioural-a0d5e29b` | Collected CLI entries are sorted alphabetically by category and then by name. | scripts/lib/dashboard/collect-cli.mjs |
| `REQ-behavioural-a10fa3e1` | Drift-check CLI error findings cause exit code 1. | scripts/check-context-drift.mjs |
| `REQ-behavioural-a1453c8b` | When an output file is supplied, code-audit presentation writes the result there instead of printing JSON or a markdown report. | scripts/openai-audit.mjs |
| `REQ-behavioural-a1e12871` | Known false-positive context includes entries with no pass, pass 'any', or the requested pass. | scripts/lib/context.mjs |
| `REQ-behavioural-a389bc1e` | Skipping a guarded map write does not skip observed-dependency processing. | scripts/symbol-index/render-mermaid.mjs |
| `REQ-behavioural-a3a69a66` | Accept-v1 suppressed findings retain the matching marker's reason as acceptReason. | scripts/lib/audit/findings-pipeline.mjs |
| `REQ-behavioural-a3eea449` | The adjacency bouncer makes no model call when prompt construction includes no candidate IDs. | scripts/lib/audit/adjacency-report.mjs |
| `REQ-behavioural-a417ea93` | Embedding deployment selection probes the configured name first, then user candidates, then sorted catalog candidates, after deduplication. | scripts/lib/azure/embed-discovery.mjs |
| `REQ-behavioural-a41a2cc4` | The frontend quality pass is not dispatched when there are no effective frontend files. | scripts/lib/audit/legacy-production-audit.mjs |
| `REQ-behavioural-a45a24f7` | The orphan pass processes raw findings with the ledger and plan content before converting survivors to standard findings. | scripts/lib/audit/orphan-pass.mjs |
| `REQ-behavioural-a4d38da8` | toEur converts finite USD amounts using the fixed rate 0.92 and returns null for nullish or non-finite inputs. | scripts/lib/model-pricing.mjs |
| `REQ-behavioural-a4fe7c82` | Audit test exports are undefined unless AUDIT_EXPORTS_FOR_TESTS equals 1. | scripts/openai-audit.mjs |
| `REQ-behavioural-a514d268` | Pragma parsing accepts //, #, /* and <!-- comment markers. | scripts/lib/duplicate-justification-pragma.mjs |
| `REQ-behavioural-a56e2220` | A --no-tests commit invokes Git with --no-verify. | scripts/ship-commit.mjs |
| `REQ-behavioural-a5793ddc` | The ship-health collector requires a canonical repository ID and requests at most 10 recent events. | scripts/lib/dashboard/collect-telemetry.mjs |
| `REQ-behavioural-a57e3769` | A cohort attempt-sequence trigger violation is reported as ComparisonArmAttemptCollisionError. | scripts/lib/store/model-eval.mjs |
| `REQ-behavioural-a5f5573f` | A line containing an applicable quickfix-hook:ignore marker produces no per-line pattern matches. | scripts/lib/quickfix-patterns.mjs |
| `REQ-behavioural-a655e186` | Changing changedFiles alone does not affect the deterministic GPT trigger decision. | scripts/lib/audit/gpt-sentinel-trigger.mjs |
| `REQ-behavioural-a68c2e58` | The decision remains collecting until the configured minimum number of distinct code units is reached. | scripts/lib/model-ab-decision.mjs |
| `REQ-behavioural-a6eebb1c` | The migrate flow skips the compat bootstrap when no pending migration matches the surface-reference checks. | scripts/setup-postgres.mjs |
| `REQ-behavioural-a70c633d` | Unknown severities fall back to MEDIUM and unknown remediation states fall back to pending for scoring. | scripts/lib/model-ab-decision.mjs |
| `REQ-behavioural-a71e5181` | Scrubbing the test child environment preserves ambient API credentials. | scripts/run-tests.mjs |
| `REQ-behavioural-a7628dc9` | Missing tiered shadow truncated and windowMet fields parse as false. | scripts/lib/dashboard/schema.mjs |
| `REQ-behavioural-a8324c3e` | The semantic-cluster wrapper returns null for SQLSTATE 42883 and rethrows other errors. | scripts/lib/db/rpc.mjs |
| `REQ-behavioural-a84c3cf2` | Drift checking returns exit code 3 when the migration ledger is missing. | scripts/setup-postgres.mjs |
| `REQ-behavioural-a8cc645e` | A matching closed sticky issue is reopened and updated instead of creating a new issue. | scripts/learning/weekly-review.mjs |
| `REQ-behavioural-a97b9df5` | Loaded session rounds canonicalize missing architecture and debate fields to explicit defaults. | scripts/lib/brainstorm/session-store.mjs |
| `REQ-behavioural-a9efe77c` | With provider data available, note-only freshness findings exit successfully even with --strict. | scripts/check-model-freshness.mjs |
| `REQ-behavioural-a9f9fb83` | Full-DOM nodes are limited to visible text-bearing leaf elements outside pruned contracted subtrees. | scripts/lib/visual/extract.mjs |
| `REQ-behavioural-aaac17f8` | Banner injection leaves destinations with unsupported extensions unchanged, including JSON files. | scripts/lib/sync-banner.mjs |
| `REQ-behavioural-aae1b76a` | The generator argument accepts only sonnet, glm, or all. | scripts/verify-anchor-contract.mjs |
| `REQ-behavioural-aaf2946e` | In CI, a failed cloud flush counts the entry as lost and dropped rather than writing it to the outbox. | scripts/lib/learning/decision-logger.mjs |
| `REQ-behavioural-ab154ce5` | The no-final-review flag skips final review after a successful GPT run and existing transcript, without checking API keys. | scripts/audit-full.mjs |
| `REQ-behavioural-ab291544` | An absent skills root produces an empty inventory and a diagnostic distinguishing discovery failure from an absent explicit root. | scripts/lib/skills-index.mjs |
| `REQ-behavioural-ab50b0f9` | The weekly-review CLI writes JSON to stdout by default and sends any returned Markdown to stderr. | scripts/learning/weekly-review.mjs |
| `REQ-behavioural-abe17bc7` | Incident results rank path-overlapping candidates ahead of non-overlapping candidates before applying the top-k limit. | scripts/lib/neighbourhood-query.mjs |
| `REQ-behavioural-ac094531` | When the Azure work profile is inactive, `azureThrottle` must invoke the supplied function without acquiring or queuing against the Azure concurrency gate. | scripts/lib/azure-throttle.mjs |
| `REQ-behavioural-ac117ecd` | writeOutput without an output path prints two-space-indented JSON to stdout. | scripts/lib/file-io.mjs |
| `REQ-behavioural-ac334e77` | Drift lint reports invalid plans outside the changed-file basename set without letting them block the push. | scripts/check-plan-status.mjs |
| `REQ-behavioural-ac678e0d` | Visual contract filesystem write failures are returned as errors rather than escaping as exceptions. | scripts/lib/visual/contract.mjs |
| `REQ-behavioural-ac9423ff` | Fuzzy discovery scans source-code extensions plus SQL, CSS, HTML and JSON, rather than all auditable extensions. | scripts/lib/plan-paths.mjs |
| `REQ-behavioural-acb59ea4` | The first model in the brainstorm arm performs synthesis of the two initial takes. | scripts/lib/arm-eval/producers/brainstorm.mjs |
| `REQ-behavioural-acd01fad` | The duplication pass does not invoke pair review when the detector returns no pairs. | scripts/lib/audit/duplication-pass.mjs |
| `REQ-behavioural-ad1bd330` | Efficacy lints are disabled by default when their configuration file is absent. | scripts/lib/efficacy-lints.mjs |
| `REQ-behavioural-adada49d` | Plan extraction reports citation-to-path mappings when suffix resolution changes a cited path. | scripts/lib/plan-paths.mjs |
| `REQ-behavioural-ae03ba20` | A Markdown candidate is included as a plan when it has a parsed status line or its first H1 has the Plan: title form. | scripts/lib/dashboard/collect-reference.mjs |
| `REQ-behavioural-ae146704` | An empty or non-array arm list skips generation shadow without checking the schema or calling a model. | scripts/lib/audit-shadow.mjs |
| `REQ-behavioural-ae2d2075` | Symbols identified as duplicates are marked in both the Mermaid diagram and the symbol table. | scripts/lib/arch-render.mjs |
| `REQ-behavioural-ae6d1799` | resolveDbUrl prefers AUDIT_DB_URL over the AUDIT_POSTGRES_URL alias. | scripts/lib/db/client.mjs |
| `REQ-behavioural-aecb90f6` | Oversized context files with changed-line ranges render a diff-centred window rather than a head cut. | scripts/lib/audit-scope.mjs |
| `REQ-behavioural-af3d24b5` | Gate 1 reports dirty Git entries without failing solely because the checkout is dirty. | scripts/lib/sync-isolation-verify.mjs |
| `REQ-behavioural-afbf4e1c` | The policy pack returns empty text when neither a rubric nor any prose section is included. | scripts/lib/brainstorm/policy-context.mjs |
| `REQ-behavioural-afdf536f` | When process.env.AUDIT_DB_URL is absent, persona database checks warn and do not query persona tables. | scripts/check-setup.mjs |
| `REQ-behavioural-b0349af9` | Without a budget ledger, the SDK wrapper returns the underlying messages.create result without awaiting it. | scripts/lib/anthropic-client.mjs |
| `REQ-behavioural-b075857b` | Claude availability for the cli backend does not require an Anthropic API key. | scripts/lib/anthropic-client.mjs |
| `REQ-behavioural-b1513b4f` | Explain-history rejects unknown command-line flags. | scripts/explain-history.mjs |
| `REQ-behavioural-b157d6a5` | When a model has no price-table entry, cost preflight reports that its actual cost is unknown. | scripts/openai-audit.mjs |
| `REQ-behavioural-b15b54b2` | Every step of an eligible check is attempted even if an earlier step fails. | scripts/maintenance-checks.mjs |
| `REQ-behavioural-b17dfebf` | Without an explicit extract heap setting, an existing NODE_OPTIONS heap limit is not overridden. | scripts/symbol-index/refresh-subprocess.mjs |
| `REQ-behavioural-b1fa8926` | readClassifiedFile returns not-found if opening the accepted canonical path fails. | scripts/lib/path-validation.mjs |
| `REQ-behavioural-b21a7af0` | Untracked files alone do not cause the clone updater's cleanliness check to reject an update. | scripts/update-auditloop.mjs |
| `REQ-behavioural-b2298eb0` | Stage 1 fallback identifies a resolved model with an unavailable OSS provider as oss_provider_unavailable. | scripts/lib/audit/tiered-model-selection.mjs |
| `REQ-behavioural-b23ac4ed` | The sync check exits with code 0 for SYNCING and code 1 for other completed verdicts. | scripts/check-sync.mjs |
| `REQ-behavioural-b276e085` | Quality-pass file filters match when either the file path contains a filter or the filter contains the file path. | scripts/lib/audit/legacy-production-audit.mjs |
| `REQ-behavioural-b2cfbdd4` | Policy heading aliases are tried in order, and the first nonempty section found is used. | scripts/lib/brainstorm/policy-context.mjs |
| `REQ-behavioural-b2fb2b14` | The index-link reference kind is rejected unless --memory is enabled. | scripts/check-doc-citations.mjs |
| `REQ-behavioural-b32e0733` | Above-threshold staleness rows are split into flagged and suppressed results according to their acknowledgement keys. | scripts/lib/context-staleness.mjs |
| `REQ-behavioural-b34bf3f8` | Setting AUDIT_TOOL_VERSION_CHECK to skip bypasses the upstream version check and exits successfully. | scripts/check-audit-tool-version.mjs |
| `REQ-behavioural-b3735f18` | Stale-sandbox sweep failures warn but do not independently block the push. | scripts/prepush-check.mjs |
| `REQ-behavioural-b379514b` | Among equally scored audit candidates, matching prefers the newer audit run, then the higher audit severity. | scripts/lib/persona/audit-correlator.mjs |
| `REQ-behavioural-b42f5f46` | Coverage output lists missing and unexpected paths in sorted order. | scripts/plan-file-coverage-check.mjs |
| `REQ-behavioural-b4e58eab` | An explicit skills root is used without falling back to discovered roots. | scripts/lib/skills-index.mjs |
| `REQ-behavioural-b527931d` | Recording symbol definitions returns a path, name, and kind lookup to persisted definition IDs. | scripts/lib/store/arch/symbols.mjs |
| `REQ-behavioural-b52f96b3` | Strict coverage reads throw on database errors and schema-invalid stored payloads. | scripts/lib/store/arch/coverage.mjs |
| `REQ-behavioural-b55dec79` | When enabled, opportunistic maintenance starts only if the heartbeat is overdue or a previously skipped check has all required environment variables. | scripts/maintenance-checks.mjs |
| `REQ-behavioural-b58ae4a5` | Scored symbol recommendations are limited to unscored, review and precedent. | scripts/lib/symbol-index-contracts.mjs |
| `REQ-behavioural-b5e883a6` | Each mutation target's Stryker configuration uses its floor as the break threshold, not its goal. | scripts/mutation-test.mjs |
| `REQ-behavioural-b604b854` | Installing an identical rendered hook reports a no-op without rewriting it. | scripts/install-prepush-hook.mjs |
| `REQ-behavioural-b6b9c19e` | Without --models, the selected providers come from the active profile's defaultProviders result. | scripts/brainstorm-round.mjs |
| `REQ-behavioural-b6f00ccf` | The npm-arguments check must report stale baseline entries without treating them as drift. | scripts/check-npm-run-args.mjs |
| `REQ-behavioural-b7069dc4` | Disabled efficacy lints exit successfully, leave stdout empty, and report on stderr that nothing was checked. | scripts/efficacy-lints-check.mjs |
| `REQ-behavioural-b7531570` | Python environment detection prefers Poetry, then uv, then Pipenv, then a virtual environment. | scripts/lib/repo-stack.mjs |
| `REQ-behavioural-b78cc8b0` | The extract CLI sets exit code 3 when any gap assessment is degraded after output files are written. | scripts/requirements.mjs |
| `REQ-behavioural-b84210a2` | Quick-fix convergence counts use all scope-gating findings, not just the verdict severity population. | scripts/lib/audit/finding-assembly.mjs |
| `REQ-behavioural-b8d02b1e` | OpenAI reasoning effort is low for shallow and null for standard and deep. | scripts/lib/brainstorm/depth-config.mjs |
| `REQ-behavioural-b9b6f779` | Without an explicit base, a dirty worktree uses the resolved HEAD as its base. | scripts/lib/worktree-identity.mjs |
| `REQ-behavioural-b9bd8190` | The static nav gate exits with code 1 only when --gate is set and changed-surface blocking divergences exist. | scripts/nav-audit.mjs |
| `REQ-behavioural-b9c1785f` | Document-only gates require a nonempty reason but do not validate their optional statedIn metadata against disk. | scripts/lib/gate-honesty/schema.mjs |
| `REQ-behavioural-b9c6d5b3` | Non-array rules produce the same domain map digest as an empty rule array. | scripts/lib/observed-deps.mjs |
| `REQ-behavioural-ba6a670e` | EOL canonicalization returns a new buffer without modifying its input. | scripts/lib/file-io.mjs |
| `REQ-behavioural-baf878dc` | Abort reports whether a row was updated and returns aborted false when cloud storage is disabled. | scripts/lib/store/arch/refresh-runs.mjs |
| `REQ-behavioural-bb0a3b85` | A purpose configuration with omitted flowNodes parses with an empty flowNodes array. | scripts/lib/dashboard/schema.mjs |
| `REQ-behavioural-bb28d63b` | Removing an absent environment key must return the original text unchanged unless dotenv still reads the key. | scripts/lib/env-setting.mjs |
| `REQ-behavioural-bb813265` | Unreadable migration bundles, unreadable ledgers, and absent ledger tables produce warnings when a schema assertion allows the write. | scripts/lib/db/schema-realization.mjs |
| `REQ-behavioural-bba8d8e7` | A repository without an active snapshot returns no neighbourhood records and a refresh hint. | scripts/lib/neighbourhood-query.mjs |
| `REQ-behavioural-bc2a89fc` | The interactive-color lint emits findings as informational, report-only and not gate-eligible. | scripts/lib/visual/interactive-color-lint.mjs |
| `REQ-behavioural-bc477f66` | A detected ownership-record regression is reported but does not itself abort synchronization. | scripts/sync-to-repos.mjs |
| `REQ-behavioural-bc83e8b8` | Changed-chunk overlap includes a 15-line window around diff hunks. | scripts/lib/code-analysis.mjs |
| `REQ-behavioural-bc895dbf` | Absolute and idle subprocess timeouts are disabled unless configured with positive finite durations. | scripts/lib/subprocess.mjs |
| `REQ-behavioural-bce723db` | The planned-code-audit rubric instructs the reviewer that explicit plan changes override conflicting prior invariants. | scripts/lib/requirements/context.mjs |
| `REQ-behavioural-bcfc4fb1` | The setup-cloud CLI requires a value after --format and --source-repo and rejects a following flag as that value. | scripts/setup-cloud.mjs |
| `REQ-behavioural-be49d77e` | Friction logging uses an explicit repo name before trying the Git origin and then the working-directory basename. | scripts/friction-log.mjs |
| `REQ-behavioural-bef37c4e` | The symbol table includes an importer column only when an importer map is supplied. | scripts/lib/arch-render.mjs |
| `REQ-behavioural-bf1967b2` | The --source option must override the cache checker's default source selection. | scripts/cache-hitrate-check.mjs |
| `REQ-behavioural-bf743dfc` | Inserted banners include the upstream report help command. | scripts/lib/sync-banner.mjs |
| `REQ-behavioural-bf7f34bd` | The CLI flag baseline loader accepts JSON arrays and newline-delimited paths with comment lines. | scripts/check-cli-flags.mjs |
| `REQ-behavioural-bfe534a8` | Text output identifies held paths and structurally verified receipts when their gate passes. | scripts/lib/sync-isolation-verify.mjs |
| `REQ-behavioural-c004b54d` | Ownership regression detection returns null when either the watermark or prior manifest is missing. | scripts/lib/sync-manifest.mjs |
| `REQ-behavioural-c036a7ce` | An unborn HEAD skips the worktree identity check. | scripts/ship-commit.mjs |
| `REQ-behavioural-c03d4c96` | Truncation remedies recommend a max-token value above the current ceiling when the ceiling was overridden or depth is deep. | scripts/lib/brainstorm/depth-config.mjs |
| `REQ-behavioural-c071e7eb` | Truncation remedies recommend the next depth tier for shallow or standard when the ceiling was not overridden. | scripts/lib/brainstorm/depth-config.mjs |
| `REQ-behavioural-c07eb65a` | Canonical pulls use fast-forward-only mode, and a failed pull does not prevent syncing the current clone. | scripts/sync-refresh.mjs |
| `REQ-behavioural-c0817620` | Without force, the shared environment file is attempted at most once per process after shared loading is enabled. | scripts/lib/load-shared-env.mjs |
| `REQ-behavioural-c0845b53` | A resolved cross-file SQL dependency must produce at most one violation per source file, target file, and dependency kind when its source domain is not allowed to depend on its target domain. | scripts/lib/arch-intent/adapters/postgres.mjs |
| `REQ-behavioural-c09c9d9a` | Reference snapshots may omit home, purposes, navAudit, visualAudit, and campaigns. | scripts/lib/dashboard/schema.mjs |
| `REQ-behavioural-c0f1877e` | A rejected cwd produces an actionable repo-root error and exits with status 1. | scripts/lib/assert-repo-root.mjs |
| `REQ-behavioural-c0fd0d2f` | An unreadable run pointer produces missing_run_pointer, while malformed JSON or a blank or non-string runId produces invalid_run_pointer. | scripts/lib/dashboard/collect-audit-run.mjs |
| `REQ-behavioural-c0fde95e` | Use of the undeclared %SRCROOT% sentinel produces a per-finding diagnostic. | scripts/lib/security/sarif.mjs |
| `REQ-behavioural-c1748081` | Without a usable repo-id or origin, repository identity derives from the lowercased absolute root path and emits a warning. | scripts/lib/repo-identity.mjs |
| `REQ-behavioural-c17e31b1` | Rejected skill files return null and report their rejection reason when an onSkip callback is supplied. | scripts/lib/skills-index.mjs |
| `REQ-behavioural-c1a4c1d5` | An attention result alone does not trigger an early opportunistic retry. | scripts/maintenance-checks.mjs |
| `REQ-behavioural-c1e5ac1c` | A model override takes precedence over the provider's resolved model for a reviewer call. | scripts/gemini-review.mjs |
| `REQ-behavioural-c1e7c211` | Scope merging preserves the input plan files and appends admitted scope files in their input order. | scripts/lib/plan-paths.mjs |
| `REQ-behavioural-c1fa1009` | An indistinguishable auditor promotion reports UNDISTINGUISHABLE and null next action while exposing the stored verdict separately. | scripts/model-eval-auditor.mjs |
| `REQ-behavioural-c251c784` | When a round is supplied, arm-eval capture spawns only for round zero. | scripts/lib/arm-eval/capture-trigger.mjs |
| `REQ-behavioural-c279522e` | Envelope scope resolution accepts full, thin and gap case-insensitively after trimming whitespace. | scripts/lib/final-review/scope.mjs |
| `REQ-behavioural-c2c3e9fa` | The gate classifies existence claims using the finding's category, section, and detail. | scripts/lib/audit/finding-verification.mjs |
| `REQ-behavioural-c2d63beb` | An explicit valid depth takes precedence over topic-based promotion and is marked as not auto-promoted. | scripts/lib/brainstorm/depth-config.mjs |
| `REQ-behavioural-c2e4487a` | The adjacency reviewer prompt requests exactly one decision per supplied candidate ID and prefers drop when genuinely unsure. | scripts/lib/prompt-seeds.mjs |
| `REQ-behavioural-c39ccc7d` | Depth word targets are 150–250 words for shallow, 250–500 words for standard, and 600–1000 words for deep. | scripts/lib/brainstorm/depth-config.mjs |
| `REQ-behavioural-c3fd40d0` | An unavailable round-one provider returns a misconfigured result without invoking its adapter. | scripts/brainstorm-round.mjs |
| `REQ-behavioural-c4120a00` | Absent an output-write failure, measured drift exits 1 only for RED and exits 0 for GREEN, AMBER, or UNKNOWN. | scripts/symbol-index/drift.mjs |
| `REQ-behavioural-c4256c1b` | When both corpus and commits are supplied, the corpus determines the requested commits. | scripts/solo-control-audit.mjs |
| `REQ-behavioural-c56c15ec` | Reduced-scope and compact reviews omit the repository inventory block from the review envelope. | scripts/gemini-review.mjs |
| `REQ-behavioural-c5ab151b` | A catalog candidate with a truthy lifecycle status is included only if that status is generally-available. | scripts/lib/azure/embed-discovery.mjs |
| `REQ-behavioural-c5ea07e6` | Installation skips repositories whose path or .git/hooks directory does not exist. | scripts/install-prepush-hook.mjs |
| `REQ-behavioural-c6084fcf` | Citation resolution compares the pinned excerpt against the working-tree file when present, falling back to HEAD when absent. | scripts/lib/doc-citations.mjs |
| `REQ-behavioural-c6cc02b8` | A non-required non-code or uncovered file is not admitted for audit unless an earlier outcome such as deletion or exclusion applies. | scripts/lib/audit/file-coverage.mjs |
| `REQ-behavioural-c7bf32af` | The Java, Postgres and Python architecture-intent adapter test fixtures are excluded from duplication queries. | scripts/lib/audit/duplication-report.mjs |
| `REQ-behavioural-c7cdbea9` | A capture-trail scan failure does not change the capture's exit status. | scripts/debt-auto-capture.mjs |
| `REQ-behavioural-c8116795` | Findings not classified as existence claims pass through verification unchanged. | scripts/lib/audit/finding-verification.mjs |
| `REQ-behavioural-c843e41a` | safeInt parses decimal integers and returns the supplied fallback when parsing yields NaN. | scripts/lib/file-io.mjs |
| `REQ-behavioural-c878e595` | Adjudication events are returned in ascending creation-time and ID order. | scripts/lib/store/campaign.mjs |
| `REQ-behavioural-c8b2ddf1` | If edges or rules is not an array, observed dependency computation returns empty dependencies, zeroed buckets, and no samples. | scripts/lib/observed-deps.mjs |
| `REQ-behavioural-c8fbe78a` | The scanner extracts supported code-path citations only from live operational surfaces. | scripts/check-docs-refs.mjs |
| `REQ-behavioural-c9a33b1b` | The recurring-debt section renders at most 20 entries and reports the number omitted. | scripts/debt-pr-comment.mjs |
| `REQ-behavioural-c9a95c27` | readTextOrNull returns UTF-8 text on a successful read and null when reading fails. | scripts/lib/file-io.mjs |
| `REQ-behavioural-cabbfc6c` | Reduced-envelope truncation removes code paths from the end of their supplied order. | scripts/lib/final-review/envelope.mjs |
| `REQ-behavioural-cb79fd10` | The requirements section displays at most the first 200 ledger items while counting all ledger requirements. | scripts/lib/dashboard/collect-telemetry.mjs |
| `REQ-behavioural-cbc754ef` | The static lint emits at most one interactive-color finding per source path and exact selector. | scripts/lib/visual/interactive-color-lint.mjs |
| `REQ-behavioural-ccd862fe` | An explicit non-empty --log option makes the shadow report use that local log without querying cloud storage. | scripts/tiered-shadow-report.mjs |
| `REQ-behavioural-cd6afd8e` | An unreadable staleness acknowledgement file produces a warning and the report proceeds with no acknowledgements. | scripts/context-staleness.mjs |
| `REQ-behavioural-cdceff6d` | Atomic writes create missing parent directories before writing the destination. | scripts/lib/file-io.mjs |
| `REQ-behavioural-ce291c0a` | The full audit runs the GPT audit before attempting final review and exits 1 if GPT fails. | scripts/audit-full.mjs |
| `REQ-behavioural-ced77f22` | Each arm attempt requests a separate cloud run registration, and registration failure does not abort collection. | scripts/bakeoff-collect.mjs |
| `REQ-behavioural-cee83182` | CLI collection includes every package.json script even when its catalog metadata is absent. | scripts/lib/dashboard/collect-cli.mjs |
| `REQ-behavioural-cf125cf7` | hasFlag uses the last valid occurrence of a boolean flag, including its configured short alias. | scripts/lib/cli-io.mjs |
| `REQ-behavioural-cf43cad9` | An explicit max-token ceiling is passed unchanged to every provider, including azure-claude. | scripts/lib/brainstorm/depth-config.mjs |
| `REQ-behavioural-cf58b364` | In a linked worktree without a local .env, discovery falls back to the main-worktree root .env if it exists. | scripts/lib/shared-cloud-config.mjs |
| `REQ-behavioural-d08aefd4` | Semantic suppression is enabled unless AUDIT_SEMANTIC_SUPPRESS_ENABLED is exactly false. | scripts/lib/config.mjs |
| `REQ-behavioural-d09df300` | Verbatim anchoring preserves the validated explicit base instead of replacing it with a merge base. | scripts/lib/push-range.mjs |
| `REQ-behavioural-d0acbbb8` | Snapshot embedding sampling skips unparseable embeddings and parsed values that are not nonempty arrays. | scripts/lib/store/arch/snapshots.mjs |
| `REQ-behavioural-d11ffc1b` | A successful JSON RLS report includes table counts, tables without RLS and their exposed grants. | scripts/check-rls.mjs |
| `REQ-behavioural-d12f947d` | Importing either CLI module does not execute its main command. | scripts/debt-review.mjs, scripts/grok-effort-preflight.mjs |
| `REQ-behavioural-d16ba17d` | Python import resolution stops searching package roots after the first root with matches. | scripts/lib/language-profiles.mjs |
| `REQ-behavioural-d1796eca` | Chunk scoping defaults to off unless AUDIT_CHUNK_SCOPE is overlap or referenced, ignoring case and surrounding whitespace. | scripts/lib/code-analysis.mjs |
| `REQ-behavioural-d193bf6e` | emit writes a JSON-serialized value followed by a newline to stdout. | scripts/lib/cli-io.mjs |
| `REQ-behavioural-d1c42dff` | The fix target list includes missing required packages and missing optional packages whose environment gate is set or absent. | scripts/check-deps.mjs |
| `REQ-behavioural-d1dbf47d` | Token source selection prefers an adapter matching the declared type over one detected from the path. | scripts/lib/visual/tokens.mjs |
| `REQ-behavioural-d1f2ea81` | The cache checker defaults to the Supabase-labelled source when AUDIT_DB_URL is set and otherwise defaults to local data. | scripts/cache-hitrate-check.mjs |
| `REQ-behavioural-d20632b2` | When cloud storage is disabled, refresh exits successfully without opening a refresh run. | scripts/symbol-index/refresh.mjs |
| `REQ-behavioural-d234785b` | The outcomes CLI omits the enriched findings payload from its stdout JSON. | scripts/write-code-outcomes.mjs |
| `REQ-behavioural-d2eeffde` | T1 context must allocate budget to adjacency before inventory while emitting inventory before adjacency. | scripts/lib/repo-context.mjs |
| `REQ-behavioural-d375eae6` | isPathContained performs no filesystem operations. | scripts/lib/path-validation.mjs |
| `REQ-behavioural-d37fae51` | Hydrated debt entries default occurrence, distinct-run, and match counts to zero and escalated to false. | scripts/lib/schemas.mjs |
| `REQ-behavioural-d427d7ce` | GitHub checks skip permission probes when no GitHub origin or winning token is found. | scripts/check-setup.mjs |
| `REQ-behavioural-d4280a7a` | Evolution considers only configured passes with at least 10 outcomes and confidence of at least 0.5. | scripts/evolve-prompts.mjs |
| `REQ-behavioural-d4de49d7` | A missing observed-graph envelope causes the coverage gate to skip successfully unless strict envelope presence is requested. | scripts/arch-coverage-gate.mjs |
| `REQ-behavioural-d59ac80b` | The metrics CLI falls back to local output and reports the error when cloud metric retrieval fails. | scripts/audit-metrics.mjs |
| `REQ-behavioural-d5adf84f` | Repo-root lookup from a cwd falls back to the resolved start directory when Git lookup fails. | scripts/lib/assert-repo-root.mjs |
| `REQ-behavioural-d6241c0e` | A verified replacement without --fix returns exit code 3 and does not write the environment file. | scripts/azure-doctor.mjs |
| `REQ-behavioural-d62ca9bc` | Each clustered finding joins the first qualifying canonical or becomes the canonical of a new cluster. | scripts/lib/semantic-suppression.mjs |
| `REQ-behavioural-d8daf41c` | Reviewer timeout precedence is operator environment, then arm environment, then 300000 milliseconds. | scripts/lib/bakeoff/spawn.mjs |
| `REQ-behavioural-d91f8aeb` | The fit-check --json option emits the report as JSON even when --quiet is also set. | scripts/skills-fit-check.mjs |
| `REQ-behavioural-d9343b9e` | Linter and type-checker findings are excluded from verdict counts unless strict lint is enabled. | scripts/lib/audit/finding-assembly.mjs |
| `REQ-behavioural-d9dbac95` | A missing local cache metrics log returns a successful INSUFFICIENT_DATA result rather than a load failure. | scripts/cache-hitrate-check.mjs |
| `REQ-behavioural-da336e67` | UX lock and UX lock verify report a mismatch for plugin profiles or profiles without UI routes. | scripts/lib/fit-check/rules.mjs |
| `REQ-behavioural-da4529dc` | A missing local registry contributes no local consumers. | scripts/lib/consumer-repos.mjs |
| `REQ-behavioural-da628a30` | The requirements index summary is omitted whenever an in-scope rule is omitted for budget. | scripts/lib/requirements/context.mjs |
| `REQ-behavioural-dadcd616` | A domain diagram with more than 50 symbols shows the first 15 and discloses that the diagram is truncated. | scripts/lib/arch-render.mjs |
| `REQ-behavioural-db7feea6` | Thin delegates are omitted by default and included when includeDelegates is enabled. | scripts/symbol-index/extract.mjs |
| `REQ-behavioural-dbfadb10` | The dashboard requests the latest cohort by loading campaign evidence with a null lock. | scripts/lib/dashboard/collect-campaigns.mjs |
| `REQ-behavioural-dc50b250` | A schema-fault description for SQLSTATE 42P10 recommends the live drift check. | scripts/lib/db/errors.mjs |
| `REQ-behavioural-dcb151e6` | Contrast parity delta findings identify the failing theme and are marked reportOnly with severity P2. | scripts/lib/visual/theme-parity.mjs |
| `REQ-behavioural-dcca6972` | Store writes receive up to three attempts in CI and one attempt outside CI. | scripts/lib/learning/decision-logger.mjs |
| `REQ-behavioural-dd468f61` | Without an explicit base, range inference must try upstream, then the default-branch fork point, then HEAD~1. | scripts/lib/push-range.mjs |
| `REQ-behavioural-dd8f8db9` | Incident rephrasing is attempted only for nonempty candidates with no path overlap and all cosine scores below 0.5. | scripts/lib/neighbourhood-query.mjs |
| `REQ-behavioural-ddc29a0c` | A file-scoped tool with no existing audited files returns not_applicable without invoking the tool. | scripts/lib/linter.mjs |
| `REQ-behavioural-dde5bff5` | Unless explicitly overridden, intent scoring is enabled exactly when the context pack is truthy. | scripts/lib/arm-eval/judge.mjs |
| `REQ-behavioural-de00dd50` | Proper-name matches appear in classification results but do not independently cause gate redaction events or refusal. | scripts/lib/security/secret-classifier.mjs |
| `REQ-behavioural-de47a2be` | Each fit-check rule produces one verdict, and grouping preserves rule order within each label. | scripts/lib/fit-check/rules.mjs |
| `REQ-behavioural-de53fb5c` | The final work-item selector returns Stage 1 confirmed survivors in a separate direct human-review queue. | scripts/lib/audit/final-adjudication.mjs |
| `REQ-behavioural-de6734aa` | Recovery reports skipped deletes and durability degradations to stderr. | scripts/install-skills.mjs |
| `REQ-behavioural-dea0713b` | Plan search recursively scans Markdown files under docs/plans for case-insensitive topic substrings. | scripts/explain-history.mjs |
| `REQ-behavioural-df062e7b` | A failed Stage 0 impact lookup is logged and cached as unknown rather than aborting context construction. | scripts/lib/audit/stage0-relevance-context.mjs |
| `REQ-behavioural-df534dda` | The async lock must throw LOCK_TIMEOUT after contention exceeds its configured wait, reporting the observed owner PID when available. | scripts/lib/file-lock.mjs |
| `REQ-behavioural-dfaf021f` | The repo-root guard bypasses its cwd check when AUDIT_ALLOW_FOREIGN_CWD equals 1. | scripts/lib/assert-repo-root.mjs |
| `REQ-behavioural-dfb9801f` | Skills-help rejects unknown long flags and more than one nonempty skill name. | scripts/skills-help.mjs |
| `REQ-behavioural-dfec905c` | The --skip-arch flag prevents the arch-memory subprocess from running. | scripts/explain-history.mjs |
| `REQ-behavioural-e092f371` | Architecture map domains are sorted alphabetically, and symbols within each domain are sorted by file path and name. | scripts/lib/arch-render.mjs |
| `REQ-behavioural-e0e668e0` | Fresh live catalog IDs are merged with static provider IDs and duplicates are removed before sentinel selection. | scripts/lib/model-resolver.mjs |
| `REQ-behavioural-e137b610` | JSON review output includes the provider, model, usage, estimated cost and gate metadata. | scripts/gemini-review.mjs |
| `REQ-behavioural-e153e16c` | Malformed and blank input lines are skipped by the embedder. | scripts/symbol-index/embed.mjs |
| `REQ-behavioural-e1e991d7` | When no push base is supplied, the sandbox warns that drift gates may infer an underscoped range. | scripts/prepush-check.mjs |
| `REQ-behavioural-e2241fc4` | A normal nav audit without a contract exits 3 and requests bootstrap. | scripts/nav-audit.mjs |
| `REQ-behavioural-e237443b` | Skill names found only on shadowing surfaces are advisory and do not by themselves fail the target. | scripts/sync-to-repos.mjs |
| `REQ-behavioural-e2426c37` | An absent .github/skills path is treated as a successful no-op. | scripts/regenerate-skill-copies.mjs |
| `REQ-behavioural-e2b83467` | The clone updater runs skills:check after a successful pull and any required successful dependency repair. | scripts/update-auditloop.mjs |
| `REQ-behavioural-e2e2c03e` | Within each match rank, rubric selection alternates among governing files before taking a second rule from a file. | scripts/lib/requirements/context.mjs |
| `REQ-behavioural-e2f4e27f` | A failed or degraded side telemetry build does not fail the commanded reference build. | scripts/build-dashboard.mjs |
| `REQ-behavioural-e32747d0` | The default citation scan reports stale verdicts without failing solely because citations have decayed. | scripts/check-doc-citations.mjs |
| `REQ-behavioural-e47951fb` | With an available ledger and no configured budgets, the budget checker exits 0. | scripts/debt-budget-check.mjs |
| `REQ-behavioural-e49c81d2` | Memory scanning must consider only regular .md files other than MEMORY.md. | scripts/lib/memory-paths.mjs |
| `REQ-behavioural-e58c8c0f` | An empty_universe coverage result returns no records without generating an intent embedding or calling the neighbourhood RPC. | scripts/lib/neighbourhood-query.mjs |
| `REQ-behavioural-e59b6686` | Final-review prompt caching is disabled unless its environment value is 1, true, on, or yes, ignoring case and surrounding whitespace. | scripts/lib/config.mjs |
| `REQ-behavioural-e5ebfcb1` | A transcript includes presented_dismissals whenever a truthy ledger is supplied, even when no dismissals qualify. | scripts/lib/audit/transcript.mjs |
| `REQ-behavioural-e664880e` | Direct replay CLI failures returned by runReplayCli are emitted to stdout with a nonzero exit status. | scripts/learning/replay.mjs |
| `REQ-behavioural-e6ca3741` | Finding matching is enabled unless AUDIT_FINDING_MATCH_ENABLED is exactly false. | scripts/lib/config.mjs |
| `REQ-behavioural-e6f8bc63` | For a screen-tier keep verdict, the next action is promote_to_full when floors are met and reject when they are not. | scripts/lib/model-eval/verdict.mjs |
| `REQ-behavioural-e78136fc` | Parallel pill problems are reported in contract order regardless of worker completion order. | scripts/check-gate-poison-pills.mjs |
| `REQ-behavioural-e78abd34` | A transcript includes claude_resolutions only when the ledger produces at least one resolution. | scripts/lib/audit/transcript.mjs |
| `REQ-behavioural-e81d8463` | Environment value resolution must report the parsed file value separately from the live process environment value. | scripts/lib/env-setting.mjs |
| `REQ-behavioural-e898b22a` | Absent allowlisted docs root files are reported as stale but do not cause the placement check to fail. | scripts/check-docs-placement.mjs |
| `REQ-behavioural-e8b90e6c` | Auditor budget preflight leaves candidate route resolution failures for per-arm handling. | scripts/lib/model-eval/executors.mjs |
| `REQ-behavioural-e92a0e59` | Malformed usage events do not abort the audit and are counted and logged as dropped events. | scripts/lib/audit/tiered-pipeline.mjs |
| `REQ-behavioural-e980213d` | The drift CLI exits 1 and writes missing-domain diagnostics to stderr when map domains are undocumented. | scripts/check-architecture-intent-drift.mjs |
| `REQ-behavioural-e9ba51cc` | Importing the metrics module must not run its CLI main function. | scripts/audit-metrics.mjs |
| `REQ-behavioural-e9cf359e` | Truncated architecture-map and requirements text carries an explicit character-limit marker. | scripts/lib/arm-eval/intent-context.mjs |
| `REQ-behavioural-e9ec10ff` | Non-project tools are deduplicated by tool ID across profiles, with their audited files unioned. | scripts/lib/linter.mjs |
| `REQ-behavioural-e9f9a4ce` | Duplication results record reviewer-dropped pairs and matches cut by the display limit separately from findings. | scripts/lib/audit/duplication-pass.mjs |
| `REQ-behavioural-ea109a7b` | Persona session reads by repository or URL order results by descending creation time and clamp the requested limit to 1 through 100. | scripts/lib/store/persona.mjs |
| `REQ-behavioural-ea4db040` | Geometry comparability counts skipped nodes using the larger count across the two captures for affected surfaces. | scripts/lib/visual/theme-parity.mjs |
| `REQ-behavioural-ea525484` | A theme-scoped CSS source emits a warning when its scope excludes a light-dark half. | scripts/lib/visual/tokens.mjs |
| `REQ-behavioural-eaa39f1d` | The first nonblank CLI scope takes precedence over the environment scope, including when the CLI value is invalid. | scripts/lib/final-review/scope.mjs |
| `REQ-behavioural-eaa73252` | Without an explicit base, a clean worktree uses the resolved HEAD's parent or HEAD itself when no parent resolves. | scripts/lib/worktree-identity.mjs |
| `REQ-behavioural-eb4d1efd` | An operator-specified DOTENV_CONFIG_PATH selects exactly one local environment file. | scripts/lib/load-shared-env.mjs |
| `REQ-behavioural-ec521e32` | Plan-audit requirement targets are derived from existing paths extracted from the plan. | scripts/lib/requirements/context.mjs |
| `REQ-behavioural-ec8bbee6` | Parsed skill paths are relative to the process working directory and use forward slashes. | scripts/lib/skills-index.mjs |
| `REQ-behavioural-ed7e8b60` | The shadow report warns when a cloud observation result reaches its query limit. | scripts/tiered-shadow-report.mjs |
| `REQ-behavioural-ed8806b3` | Local and cloud false-positive suppression passes run independently of whether the merged ledger contains entries. | scripts/lib/audit/finding-assembly.mjs |
| `REQ-behavioural-edc68258` | The AST walker supplies each visited node with its nearest named enclosing context and its parent's enclosing context. | scripts/lib/ast.mjs |
| `REQ-behavioural-eedf6b24` | On-conflict lint defaults to gating findings in changed hunks rather than all findings. | scripts/on-conflict-lint.mjs |
| `REQ-behavioural-ef19761b` | Knip report mode reports net-new and stale findings without failing because of those findings. | scripts/knip-gate.mjs |
| `REQ-behavioural-ef3e52e1` | Consistency-mode persona testing reports a mismatch for plugins and profiles without an HTTP boundary. | scripts/lib/fit-check/rules.mjs |
| `REQ-behavioural-efac5476` | Untagged path samples are unique, sorted, and limited by sampleCap clamped to an integer from 0 through 100. | scripts/lib/observed-deps.mjs |
| `REQ-behavioural-f18daaf7` | For an enabled efficacy rule with matched files, high-confidence findings take precedence over unable-to-prove findings. | scripts/lib/efficacy-lints.mjs |
| `REQ-behavioural-f18f33f2` | False-positive suppression evaluates repo+fileType, repo, and global scopes in that order. | scripts/lib/suppression-policy.mjs |
| `REQ-behavioural-f1c6bc00` | When LEARNING_DISABLE is 1, recording returns null and outcome backfill does nothing. | scripts/lib/learning/decision-logger.mjs |
| `REQ-behavioural-f1e23a16` | Message composition joins AI trailers to an existing trailer block or separates them from other message text by one blank line. | scripts/lib/commit-trailers.mjs |
| `REQ-behavioural-f204c1a1` | Unknown coverage config keys produce unknown warnings and do not change effective settings. | scripts/lib/symbol-index/graph-verdict.mjs |
| `REQ-behavioural-f207803a` | An absent skill surface is reported as empty and readable when the repository root exists. | scripts/lib/skill-surface-identity.mjs |
| `REQ-behavioural-f2662e5f` | Without explicit IDs, reassess-gaps targets only ledger entries with degraded gap assessments. | scripts/requirements.mjs |
| `REQ-behavioural-f2932127` | A non-OK architecture source returns a warning panel instead of rendering the graph. | scripts/lib/dashboard/sections/architecture.mjs |
| `REQ-behavioural-f369b65d` | Failures in equivalence recording or automatic outcome capture do not undo the ledger write. | scripts/write-ledger-entries.mjs |
| `REQ-behavioural-f3ce4b8d` | Both passes include the ledger file in reviewer prompts only for R2-or-later runs. | scripts/lib/audit/duplication-pass.mjs, scripts/lib/audit/adjacency-pass.mjs |
| `REQ-behavioural-f3d0a7b2` | In report-only mode, degraded or unverified coverage is reported as a condition that would fail under enforcement. | scripts/arch-coverage-gate.mjs |
| `REQ-behavioural-f46a3e2d` | In default mode, a pragma sweep failure other than the no-match case writes a warning to stderr and returns an empty list. | scripts/lib/duplicate-justification-pragma.mjs |
| `REQ-behavioural-f4cbfff0` | The CLI emits its backfill summary as JSON on stdout and exits with status 1 when the summary is not ok. | scripts/learning/backfill-outcomes.mjs |
| `REQ-behavioural-f4d2aaea` | Each project-scoped tool runs at most once per resolved project. | scripts/lib/linter.mjs |
| `REQ-behavioural-f534cdb6` | Gate-only runs warn but do not reject a legacy pre-gate artifact solely because its findings digest is absent. | scripts/solo-control-audit.mjs |
| `REQ-behavioural-f56e56d6` | buildExecutionMeta omits fields whose values are undefined and returns undefined when no fields remain. | scripts/lib/schemas.mjs |
| `REQ-behavioural-f59d49fb` | An absent or whitespace-only Azure OpenAI endpoint produces an inactive Azure configuration without validating other Azure settings. | scripts/lib/config.mjs |
| `REQ-behavioural-f603bcb0` | The duplicate-cluster adapter maps database snake_case result fields to their camelCase counterparts. | scripts/lib/store/arch/neighbourhood.mjs |
| `REQ-behavioural-f67c1b6f` | A stale observed dependency envelope is rejected while its generatedAt value remains available in dependency source metadata. | scripts/lib/dashboard/collect-reference.mjs |
| `REQ-behavioural-f68c1eb8` | Outcome backfill updates a matching queued decision or enqueues an outcome-only update when no queued match exists. | scripts/lib/learning/decision-logger.mjs |
| `REQ-behavioural-f6b92f06` | The policy pack requests ledger context only when at least one artifact path is supplied. | scripts/lib/brainstorm/policy-context.mjs |
| `REQ-behavioural-f6ccf197` | An explicit output-token ceiling does not replace depth-based resolution of the requested prose length. | scripts/brainstorm-round.mjs |
| `REQ-behavioural-f7481864` | Architecture context attachment must be disabled when noArch is true, even if withArch is true or the topic has architecture intent. | scripts/lib/brainstorm/arch-context.mjs |
| `REQ-behavioural-f7572482` | A git grep exit status of 1 with no stdout produces an empty pragma list, including in strict mode. | scripts/lib/duplicate-justification-pragma.mjs |
| `REQ-behavioural-f7b37e93` | Reconcile exits with code 4 for intent or unreadable receipts unless a rule-state write failure takes precedence. | scripts/campaign.mjs |
| `REQ-behavioural-f8728f39` | Skipping drain disables both the quickfix hits drain and the friction fallback drain. | scripts/learning/backfill-outcomes.mjs |
| `REQ-behavioural-f8d63d93` | Extracted skill summaries are truncated to at most 100 characters. | scripts/build-manifest.mjs |
| `REQ-behavioural-f9b8672a` | Without recluster, clusterCohort processes only snapshots listed as missing clusters. | scripts/campaign.mjs |
| `REQ-behavioural-f9f4867f` | The contracted parity ambiguity assessor reports the number of duplicated node keys per theme and their total. | scripts/lib/visual/theme-parity.mjs |
| `REQ-behavioural-faa435ea` | Both evaluation CLIs attempt to refresh the model catalog before resolving routes and continue if refresh fails. | scripts/model-eval-auditor.mjs, scripts/model-eval-adjudicator.mjs |
| `REQ-behavioural-faf8628d` | HTTP 429 receives four retries; other categories receive one retry. | scripts/lib/robustness.mjs |
| `REQ-behavioural-fba8d8c6` | A unique-constraint conflict when opening a refresh run is reported with code REFRESH_IN_FLIGHT. | scripts/lib/store/arch/refresh-runs.mjs |
| `REQ-behavioural-fbca574b` | Failures to write the observed envelope or verify result are reported to stderr without directly aborting the audit. | scripts/visual-audit.mjs |
| `REQ-behavioural-fc021fbf` | A nonblank explicit audit run ID takes precedence over the pointer file and is trimmed. | scripts/lib/dashboard/collect-audit-run.mjs |
| `REQ-behavioural-fca02a37` | Without a nonblank environment override, an enabled toggle selects shadow arms B and C. | scripts/lib/arm-eval/toggle.mjs |
| `REQ-behavioural-fca8e653` | An unresolved concrete citation marked planned is classified as PLANNED rather than GONE. | scripts/check-docs-refs.mjs |
| `REQ-behavioural-fdd08e89` | The first SIGINT awaits a drain before exiting; a second SIGINT exits without waiting for it. | scripts/lib/learning/decision-logger.mjs |
| `REQ-behavioural-fde07977` | A multiline candidate is suppressed by an applicable marker on its starting line. | scripts/lib/quickfix-patterns.mjs |
| `REQ-behavioural-fe0075b8` | A nonempty source families list restricts which extracted token families enter the allowed set. | scripts/lib/visual/tokens.mjs |
| `REQ-behavioural-fe0d5c06` | Rendered EOL pin lines declare text eol=lf for each supplied glob. | scripts/lib/sync-eol-pins.mjs |
| `REQ-behavioural-ff510962` | A domain-summary failure is logged and does not abort architecture map rendering. | scripts/symbol-index/render-mermaid.mjs |
| `REQ-behavioural-ff9ac358` | AUDIT_PREPUSH_DISABLE=1 skips the hook's checks and records a disabled invocation on a best-effort basis. | scripts/install-prepush-hook.mjs |
| `REQ-behavioural-ffe16148` | Debt alias lookup matches a candidate against either the topic ID or a content alias. | scripts/lib/debt-ledger.mjs |
| `REQ-behavioural-fff1ad8f` | Missing provider keys in an injected freshness catalog default to empty arrays. | scripts/check-model-freshness.mjs |
| `REQ-correctness-05b0958e` | An AGENTS.md exceeding its configured character cap produces a warning finding. | scripts/check-context-drift.mjs |
| `REQ-correctness-117ea720` | Python package-root detection always includes the repository root and includes src when a file is under src/. | scripts/lib/language-profiles.mjs |
| `REQ-correctness-1b54fc1a` | A paired CLAUDE.md exceeding its configured line cap produces a warning finding. | scripts/check-context-drift.mjs |
| `REQ-correctness-1db75c17` | Framework detection uses the first matching rule and gives the Obsidian plugin signature precedence over package-based frameworks. | scripts/lib/fit-check/detect.mjs |
| `REQ-correctness-1e700b3d` | Duplicate normalized tokens with the same family and theme retain the first definition and emit a warning. | scripts/lib/visual/tokens.mjs |
| `REQ-correctness-1ef88da4` | Efficacy findings are sorted by rule ID, file, and location before being returned. | scripts/lib/efficacy-lints.mjs |
| `REQ-correctness-30cb40ce` | Gemini tier selection returns the matching latest alias when that alias is present in the pool. | scripts/lib/model-resolver.mjs |
| `REQ-correctness-34191670` | Stage 2 usage metering returns the wrapped call's result unchanged. | scripts/lib/audit/tiered-provider-calls.mjs |
| `REQ-correctness-35e71a34` | A completed setup check exits 1 when it reports failures and 0 otherwise, including when it reports warnings. | scripts/check-setup.mjs |
| `REQ-correctness-48c2ae34` | A consistency run without --canary or --url returns fatal-rig exit code 3 before opening a ledger. | scripts/persona-consistency-run.mjs |
| `REQ-correctness-72e2958c` | Gate 5 reports consumer-owned script targets without treating them as stale upstream paths. | scripts/lib/sync-isolation-verify.mjs |
| `REQ-correctness-7519d52a` | The reference-files section ends at the next level-two Markdown heading or the end of the document. | scripts/lib/skill-refs-parser.mjs |
| `REQ-correctness-7c422226` | Each auditor arm invokes the auditor CLI with its model encoded as a sentinel candidate. | scripts/lib/model-eval/executors.mjs |
| `REQ-correctness-85f7614b` | An unrecognized or unreadable checkout layout leaves the running checkout as the sibling anchor. | scripts/lib/consumer-repos.mjs |
| `REQ-correctness-873e035c` | Requirements match targets using both appliesTo paths and provenance file paths. | scripts/lib/requirements/context.mjs |
| `REQ-correctness-8884f787` | A multiline candidate is suppressed by an applicable marker on the preceding line unless that line contains the word catch. | scripts/lib/quickfix-patterns.mjs |
| `REQ-correctness-8dacff3f` | A rebuttal invocation without a rebuttal file exits with code 1. | scripts/openai-audit.mjs |
| `REQ-correctness-9041ea0a` | Malformed or invalid drift configuration throws in strict mode and falls back to defaults with a warning otherwise. | scripts/check-context-drift.mjs |
| `REQ-correctness-988732ff` | Extension candidates for JavaScript and TypeScript imports prefer the importer's language family. | scripts/lib/language-profiles.mjs |
| `REQ-correctness-9a91fd82` | JSON and SARIF linter output require an output path or the linter exits with code 3. | scripts/claudemd-lint.mjs |
| `REQ-correctness-a6792a16` | Normalized style findings have LOW severity. | scripts/lib/linter.mjs |
| `REQ-correctness-a97d8134` | Azure embedding advice must be actionable only when the consumer has an endpoint but no embedding deployment configured. | scripts/sync-to-repos.mjs |
| `REQ-correctness-ae4c04cf` | Every rendered debt PR comment begins with the sticky comment marker. | scripts/debt-pr-comment.mjs |
| `REQ-correctness-b9af2e45` | Configuration loads the shared environment before resolving exported configuration values. | scripts/lib/config.mjs |
| `REQ-correctness-bd436c3b` | Absolute Python imports whose top-level name is in the standard-library allowlist are classified as external before local lookup. | scripts/lib/arch-intent/adapters/python.mjs |
| `REQ-correctness-c6a0ef35` | The primary stack remains limited to js-ts, python, mixed, and unknown; additional stacks are reported through stackKinds. | scripts/lib/repo-stack.mjs |
| `REQ-correctness-ca1f7abb` | An explicit --files scope prevents automatic diff-scope recomputation. | scripts/openai-audit.mjs |
| `REQ-correctness-cc7cd2a8` | Ordinary adjudication selects only worksheet rows without a live agent verdict. | scripts/campaign.mjs |
| `REQ-correctness-d9e94f3b` | Map units containing no changed files are dispatched with zero retries when a changed-file set is provided. | scripts/lib/audit/map-reduce-scheduler.mjs |
| `REQ-correctness-db8818a1` | sumUsage returns null when neither input usage record is present. | scripts/lib/model-pricing.mjs |
| `REQ-correctness-e79ec9fe` | Window progress is within the window at 10 compared runs and met at 15 compared runs. | scripts/lib/audit/tiered-shadow-summary.mjs |
| `REQ-correctness-f0f50bd9` | JavaScript and TypeScript import resolution prefers a direct file match before extension and index candidates. | scripts/lib/language-profiles.mjs |
| `REQ-correctness-f4da6c8c` | The apparatus uses gpt-5.6-terra as its default generation model rather than a latest-model alias. | scripts/solo-control-audit.mjs |
| `REQ-correctness-f81c0827` | A changed symbol with the same name, kind, and signature hash as its base symbol is not a duplication probe. | scripts/lib/audit/duplication-detector.mjs |
| `REQ-correctness-fb155f27` | audit-full exits with code 3 when the final-review verdict is REJECT. | scripts/audit-full.mjs |
| `REQ-correctness-fb477a4d` | The sync check reports NOT_CONFIGURED without querying the database when AUDIT_DB_URL is absent. | scripts/check-sync.mjs |
| `REQ-persistence-51d41854` | Verify mode must not write the manifest and must exit with code 1 when its existing contents differ from the rendered build. | scripts/build-surfaces-manifest.mjs |
| `REQ-persistence-63f0ab78` | A partial retry spawns only selected arms and carries other locally recorded arm results forward unchanged. | scripts/bakeoff-collect.mjs |
| `REQ-persistence-962455b6` | The CLI discovers scan inputs and reference targets from the Git index. | scripts/check-docs-refs.mjs |
| `REQ-persistence-b642c8e8` | The ledger flush check is available in consumer repositories and requires AUDIT_DB_URL. | scripts/maintenance-checks.mjs |
| `REQ-persistence-d2bc42e9` | A visual gate excludes findings whose divergence keys are present in the baseline. | scripts/visual-audit.mjs |
| `REQ-safety-028713a2` | An exception from one arm's executor is recorded as terminal and does not prevent later arms from running. | scripts/lib/model-eval/manifest-driver.mjs |
| `REQ-safety-11de92bc` | Importing the refresh module does not start the refresh pipeline. | scripts/symbol-index/refresh.mjs |
| `REQ-safety-1875cd96` | The migration scanner exits 1 on findings only when strict mode is enabled. | scripts/postgres-parity/check-non-core-references.mjs |
| `REQ-safety-23d91fd3` | When cloud access is disabled, neighbourhood and duplicate-cluster adapters return empty arrays and the drift adapter returns null. | scripts/lib/store/arch/neighbourhood.mjs |
| `REQ-safety-24df7bb8` | Registered target canonicalization returns null when its path cannot be resolved. | scripts/lib/consumer-repos.mjs |
| `REQ-safety-277bc088` | Sync refresh requires a known target alias and exits with usage status 2 when it is missing or unknown. | scripts/sync-refresh.mjs |
| `REQ-safety-369523ff` | Structure, wiring, backend, frontend and sustainability prompts prohibit claims that the declared architecture disallows an edge. | scripts/lib/prompt-seeds.mjs |
| `REQ-safety-3c842201` | Invalid JSON CLI arguments raise a RunPreflightError with reason bad_arg. | scripts/lib/model-eval/cli-shared.mjs |
| `REQ-safety-3e52e6a1` | Automatic solo discovery does not run when the shadow toggle is off unless --force is supplied. | scripts/solo-control-audit.mjs |
| `REQ-safety-420c551e` | A check with any missing required environment variable is skipped without starting its steps. | scripts/maintenance-checks.mjs |
| `REQ-safety-47da8c5d` | A section builder failure renders a warning for that section without preventing other sections from rendering. | scripts/lib/dashboard/render.mjs |
| `REQ-safety-4eae40be` | Source migration paths under supabase/migrations/ map to the corresponding paths under .audit-loop/migrations/. | scripts/lib/sync-path-map.mjs |
| `REQ-safety-4fde18dc` | Only EXEC_FAILED is classified as retryable by isRetryableVcsError. | scripts/lib/vcs.mjs |
| `REQ-safety-548d0892` | A missing or unreadable quickfix stats cache loads as an empty patterns object. | scripts/lib/learning/quickfix-stats.mjs |
| `REQ-safety-7cae6bdc` | Memory-health exits with code 1 when any metric trigger fires, a protected friction cluster hard-fails, or the friction check unexpectedly errors. | scripts/memory-health.mjs |
| `REQ-safety-88e5a778` | A failure to load the plan requirements rubric is reported without aborting the plan audit. | scripts/openai-audit.mjs |
| `REQ-safety-8bb507c4` | Provider token estimation returns the ceiling of the input string length divided by four. | scripts/lib/brainstorm/provider-limits.mjs |
| `REQ-safety-92cdb0f5` | Gap reassessment rejects --with and --assume-unambiguous unless --ids is also supplied. | scripts/requirements.mjs |
| `REQ-safety-95acce45` | An in-scope finding is not suggested as a deferral candidate, regardless of severity. | scripts/lib/debt-capture.mjs |
| `REQ-safety-ab4a53d4` | Structure, wiring, backend, frontend and sustainability prompts prohibit claims that packages are absent from dependency manifests. | scripts/lib/prompt-seeds.mjs |
| `REQ-safety-bbc4c9b4` | The V2 prompt builder appends the positive-obligations block only for backend and sustainability passes. | scripts/lib/prompt-seeds.mjs |
| `REQ-safety-ca594a77` | Setting AUDIT_LOOP_STATE_DIR redirects both the maintenance lock and heartbeat and emits a warning. | scripts/maintenance-checks.mjs |
| `REQ-safety-d003ba72` | Tiered pipeline and tiered shadow configuration are independently enabled only by their respective exact true values. | scripts/lib/config.mjs |
| `REQ-safety-e0f3a074` | The Azure limits diagnostic makes no deployment probes when the Azure work profile is inactive. | scripts/azure-limits.mjs |
| `REQ-safety-e7009e56` | A quickfix pattern is skipped only when its acceptance rate is below the configured threshold and its hit count meets the minimum. | scripts/lib/learning/quickfix-stats.mjs |

### persistence (410)

| ID | Assertion | Governs |
|---|---|---|
| `REQ-behavioural-a7b32d43` | Reconciliation retains prior requirements outside the newly covered provenance files unless a current override rejects them. | scripts/lib/requirements/ledger.mjs |
| `REQ-correctness-09b5e7b0` | Fresh domain summaries are persisted only when their trimmed text is between 20 and 400 characters inclusive. | scripts/symbol-index/summarise-domains.mjs |
| `REQ-correctness-0e56a61b` | Completing an ordinarily registered plan run receives the raw usage and served model explicitly. | scripts/openai-audit.mjs |
| `REQ-correctness-183bc0f4` | All records in a metrics batch must be appended under one lock acquisition. | scripts/lib/audit/orphan-metrics.mjs |
| `REQ-correctness-27c4ad44` | Reconciliation mutations run in one transaction after acquiring the fixed transaction-scoped advisory lock. | scripts/reconcile-repo-identity.mjs |
| `REQ-correctness-4140ce4d` | Plain array write values are JSON-serialized unless explicitly marked as PostgreSQL arrays. | scripts/lib/db/query.mjs |
| `REQ-correctness-473282b0` | When an existing cohort snapshot has a different audited SHA, snapshot upsert returns a conflict instead of changing its SHA. | scripts/lib/store/campaign.mjs |
| `REQ-correctness-5955ad95` | Pending findings are excluded from local outcomes and cloud adjudication events. | scripts/lib/outcome-sync.mjs |
| `REQ-correctness-59bb3435` | Each recorded spec run receives the selector violation count for that spec and its scanned helper closure, not the global count. | scripts/ux-lock-run.mjs |
| `REQ-correctness-70f955ba` | Transactions touching the global skills surface use the global journal, even when a journal override is supplied. | scripts/lib/install/transaction.mjs |
| `REQ-correctness-734709ad` | A changed hits-file fingerprint or a file smaller than the saved offset resets the quickfix drain to offset zero. | scripts/learning/backfill-outcomes.mjs |
| `REQ-correctness-7d560685` | The trailer renderer emits AI-Audited-Tree only for a passed gate with a valid tree identifier. | scripts/lib/commit-trailers.mjs |
| `REQ-correctness-aeaebb7f` | Shadow review and persistence finish before the primary output is emitted. | scripts/gemini-review.mjs |
| `REQ-correctness-d756d05e` | When no nonempty repo-id exists, an available canonical origin URL must determine the repository UUID independently of clone path. | scripts/lib/repo-identity.mjs |
| `REQ-correctness-d834f089` | When file hashes are present, each hash has a nonempty path key and exactly 64 lowercase hexadecimal characters. | scripts/lib/requirements/schema.mjs |
| `REQ-correctness-f0fcdc7a` | Gate 7 requires exactly one managed-block begin marker and one end marker in valid order in .gitignore. | scripts/lib/sync-isolation-verify.mjs |
| `REQ-persistence-0119a4c3` | A nonempty .audit-loop/repo-id at the repository root must take precedence over origin-derived identity. | scripts/lib/repo-identity.mjs |
| `REQ-persistence-02c170df` | Bootstrap quickfix rebuilds return a typed retirement failure and write no cache. | scripts/lib/learning/quickfix-stats.mjs |
| `REQ-persistence-02fc3bcd` | Lost or spilled telemetry writes increment telemetryLost instead of the aggregate lost or spilled counts. | scripts/lib/robustness.mjs |
| `REQ-persistence-030e8c28` | For a keyed writer, identical writer IDs and payloads produce the same envelope fingerprint. | scripts/lib/durable-write.mjs |
| `REQ-persistence-03c54134` | Reposting an ordered session pair updates its counts and overlap rate rather than inserting another link. | scripts/lib/store/persona.mjs |
| `REQ-persistence-040fda1c` | Copied symbol rows preserve the duplicate-justified flag and its reason, target, and source. | scripts/lib/store/arch/symbols.mjs |
| `REQ-persistence-05f6550e` | Security event recording must append new event rows rather than update existing events on conflict. | scripts/lib/store/security.mjs |
| `REQ-persistence-06109fb5` | Plan audits finalize prior-round outcomes before constructing the plan audit request. | scripts/openai-audit.mjs |
| `REQ-persistence-0651be8d` | Ledger read, merge, and write operations are serialized under the ledger's file lock. | scripts/write-ledger-entries.mjs |
| `REQ-persistence-07570f9a` | Debt entry persistence reports cloudMirrored as true only when the durable write outcome is written. | scripts/lib/debt-memory.mjs |
| `REQ-persistence-0969abc5` | The harvester refuses an explicit output path whose basename is known-defects.json, ignoring case. | scripts/defect-harvest.mjs |
| `REQ-persistence-0a8ae54c` | Calibration provenance does not include a refresh identifier. | scripts/lib/arch-memory/calibrate.mjs |
| `REQ-persistence-0ba66370` | The final run status is derived from the shared write-outcome tally and any ledger-write error. | scripts/lib/audit/run-finalization.mjs |
| `REQ-persistence-0bc31631` | A budget-stopped auditor run is persisted with status stopped_budget and null verdict, next action, and metrics. | scripts/model-eval-auditor.mjs |
| `REQ-persistence-0cddc386` | Normal plans index generation writes the target through the atomic file-writing helper. | scripts/generate-plans-index.mjs |
| `REQ-persistence-0d66b8e4` | Adjudications modify acceptable symbols in memory without rewriting the probe fixture. | scripts/lib/arch-memory/calibrate.mjs |
| `REQ-persistence-0e6ed771` | The ledger writer's dry-run reports the number of entries without writing them. | scripts/write-ledger-r1.mjs |
| `REQ-persistence-0f4842b1` | Target-directory fsync failures after a successful rename are reported as degradations rather than aborting the rename. | scripts/lib/install/transaction.mjs |
| `REQ-persistence-0f525292` | Materialised preimage worktrees are cleaned up after dependency extraction, including when extraction throws. | scripts/lib/audit/diff-scope-resolver.mjs |
| `REQ-persistence-10cfb444` | Lost, spilled, or telemetry-only lost writes trigger a durability summary on stderr. | scripts/lib/audit/run-finalization.mjs |
| `REQ-persistence-111251d7` | A successful --out envelope write uses atomicWriteFileSync rather than a direct file write. | scripts/brainstorm-round.mjs |
| `REQ-persistence-11e5de85` | A failed cleanup transaction returns a nonzero status without reconciling receipts. | scripts/install-skills.mjs |
| `REQ-persistence-128d8ada` | audit-full passes the GPT result's _cloudRunId to final review when that value is available. | scripts/audit-full.mjs |
| `REQ-persistence-12a197f6` | Final-review bakeoff writes its aggregate results to bakeoff-summary.json in the output directory. | scripts/final-review-bakeoff.mjs |
| `REQ-persistence-13e1bd98` | Dropped buffered LLM call records are counted as a lost write even if the retained records are persisted. | scripts/lib/audit/run-persistence.mjs |
| `REQ-persistence-14d24e58` | Session and debt ledger entry schemas preserve latestFindingId and concern identity fields when supplied. | scripts/lib/schemas.mjs |
| `REQ-persistence-14efdda9` | An ambiguity report is published at its final path only after the backfill transaction commits. | scripts/lib/store/persona-outcomes-hash-backfill.mjs |
| `REQ-persistence-161ade1a` | Writing an existing topic unions its existing and incoming content aliases without duplicates. | scripts/lib/debt-ledger.mjs |
| `REQ-persistence-17707a9f` | A domain summary stopped at the provider output-token ceiling is not persisted as a fresh summary. | scripts/symbol-index/summarise-domains.mjs |
| `REQ-persistence-180eae06` | Successful cloud quickfix rebuilds write the derived cache atomically. | scripts/lib/learning/quickfix-stats.mjs |
| `REQ-persistence-1941aabf` | The brainstorm output schema accepts legacy V1 records without requiring V2 session metadata. | scripts/lib/brainstorm/schemas.mjs |
| `REQ-persistence-1a18631b` | The local outcome idempotency key uses the cloud run ID when present, otherwise the session ID, followed by the round. | scripts/lib/finalize-outcomes.mjs |
| `REQ-persistence-1a2abecd` | Prune preserves the first four listed rollbacks per repository and demotes subsequent rollbacks to transient. | scripts/symbol-index/prune.mjs |
| `REQ-persistence-1a89e547` | A session ledger entry without source is parsed with source set to session. | scripts/lib/schemas.mjs |
| `REQ-persistence-1b4265a3` | Learning decision inserts omit provenance columns when the store lacks them and warn about the loss. | scripts/lib/store/learning-decisions.mjs |
| `REQ-persistence-1c4c4b02` | An incident with neither a generated embedding nor a prior embedding is not upserted. | scripts/security-memory/refresh-incidents.mjs |
| `REQ-persistence-1d01c9c9` | The event-wiring pass forwards its learning-writes permission to the detector. | scripts/lib/audit/event-wiring-pass.mjs |
| `REQ-persistence-1d12d7b4` | A completed discovery evaluation writes its summary and per-attempt records to the output JSON file. | scripts/model-eval-discovery.mjs |
| `REQ-persistence-1d5beda4` | Ordinary debt resolution attempts to append a resolved event before removing the entry. | scripts/debt-resolve.mjs |
| `REQ-persistence-1ef974a1` | Recording an arm run with an already-recorded non-null audit run ID returns an error rather than silently succeeding. | scripts/lib/store/campaign.mjs |
| `REQ-persistence-1f5498ec` | Bootstrap does not overwrite an existing architecture-intent document. | scripts/arch-intent-bootstrap.mjs |
| `REQ-persistence-1f5cf399` | For a populated import graph, the renderer attempts to write an observed-dependencies envelope even when there are no cross-domain edges. | scripts/symbol-index/render-mermaid.mjs |
| `REQ-persistence-1ff11b02` | A conflicting target outcome is updated only if it has a migration timestamp and its source has a strictly newer update timestamp. | scripts/lib/store/persona-outcomes-hash-backfill.mjs |
| `REQ-persistence-208e4e5c` | Diff filtering rewrites a rename from a skipped path to an allowed path as an addition. | scripts/lib/sensitive-paths.mjs |
| `REQ-persistence-20cca061` | Generation shadow records the arm-order seed in run metadata before executing generation jobs. | scripts/lib/audit-shadow.mjs |
| `REQ-persistence-217c201d` | Arm results retain primary and shadow model usage separately when their respective models are present. | scripts/bakeoff-collect.mjs |
| `REQ-persistence-22156c11` | The renaming journal is written before staged files are renamed to their targets. | scripts/lib/install/transaction.mjs |
| `REQ-persistence-2257a7bc` | The duplicate justification reset and all reapplication batches execute in one transaction. | scripts/lib/store/arch/symbols.mjs |
| `REQ-persistence-22917756` | An enabled-cloud outcome upsert fails if it does not affect exactly one row. | scripts/lib/store/persona-outcomes.mjs |
| `REQ-persistence-22a9a437` | Comparison arm attempt history includes superseded attempts and is ordered by attempt. | scripts/lib/store/model-eval.mjs |
| `REQ-persistence-22d57998` | Visual contract digests include declared nonempty reach steps and omit empty reach arrays. | scripts/lib/visual/schema.mjs |
| `REQ-persistence-2494b03e` | A visual baseline update is refused with exit code 2 when all contracted surfaces are unverifiable. | scripts/visual-audit.mjs |
| `REQ-persistence-257706b9` | A worksheet row's calibration assignment cannot change from true to false through upsert. | scripts/lib/store/campaign.mjs |
| `REQ-persistence-25f16c9f` | Automatic equivalence writes point the duplicate and its immediate dependents at the resolved canonical root. | scripts/lib/store/model-ab.mjs |
| `REQ-persistence-26a1b44a` | An arm-eval session skips when cloud storage is off and refuses when its storage schema is not ready. | scripts/lib/arm-eval/run.mjs |
| `REQ-persistence-26b8e63c` | Observed and verification envelopes reject versions other than their respective current visual tool versions. | scripts/lib/visual/schema.mjs |
| `REQ-persistence-27edf66c` | When cloud storage is disabled or the cloud insert fails or throws, friction logging attempts a local fallback. | scripts/friction-log.mjs |
| `REQ-persistence-2a9cb467` | A failed delete retains the transaction journal for a later recovery attempt. | scripts/lib/install/transaction.mjs |
| `REQ-persistence-2b28cd81` | When the active snapshot's import graph is not populated, the renderer removes any prior observed-dependency file. | scripts/symbol-index/render-mermaid.mjs |
| `REQ-persistence-2b41ef3e` | After a successful cleanup transaction, receipt reconciliation removes only members recorded as deleted by that run. | scripts/install-skills.mjs |
| `REQ-persistence-2c6bc30c` | Baseline generation preserves other top-level domain-map keys and writes the updated map atomically. | scripts/arch-intent-bootstrap.mjs |
| `REQ-persistence-2e6ed5a8` | Evolution saves manifest progress after revision persistence, arm registration, and experiment activation. | scripts/evolve-prompts.mjs |
| `REQ-persistence-2fc8a779` | Quarantine read, append, trimming and replacement occur under the same per-session quarantine lock. | scripts/lib/brainstorm/session-store.mjs |
| `REQ-persistence-302e7db7` | The symbol embedding composition version must be derived from the compose function source so a composition-template change changes COMPOSE_VERSION. | scripts/lib/symbol-index.mjs |
| `REQ-persistence-31bff8f4` | When plan registration reports lost plan linkage, the result includes that value in _planLinkLost. | scripts/openai-audit.mjs |
| `REQ-persistence-3261c0c4` | The report and output files published by the current audit attempt are excluded from that attempt's retention pruning. | scripts/install-prepush-hook.mjs |
| `REQ-persistence-32748436` | Debt event append ignores conflicts on repository, topic, run, and event. | scripts/lib/store/debt.mjs |
| `REQ-persistence-32a352ed` | Audit cleanup excludes every basename in KEEP even when it matches a transient pattern. | scripts/audit-clean.mjs |
| `REQ-persistence-32aba01f` | Production autofix writes modified canonical files atomically. | scripts/lib/claudemd/autofix.mjs |
| `REQ-persistence-32ac48e7` | A candidate matched to an in-scope prior by identity or reword retains the prior requirement's ID. | scripts/lib/requirements/ledger.mjs |
| `REQ-persistence-34805c79` | After executing the checks, the runner atomically writes a heartbeat containing the run time, mode, and per-check status and exit code. | scripts/maintenance-checks.mjs |
| `REQ-persistence-34d622e5` | Visual contract writes persist the schema-validated normalized data rather than the original input object. | scripts/lib/visual/contract.mjs |
| `REQ-persistence-352a863a` | The auditor's expect_clean path produces a report without creating a stored evaluation run. | scripts/model-eval-auditor.mjs |
| `REQ-persistence-35ec565d` | Report outbox entries are removed after a store response only when it is successful and does not indicate cloud is off. | scripts/lib/upstream/commands.mjs |
| `REQ-persistence-36274a7e` | Adjudication claims an attempt receipt before making the provider call. | scripts/campaign.mjs |
| `REQ-persistence-36f77c7c` | The brainstorm write schema requires V2 session metadata, debate, debateSkipped, and all three architecture-context fields. | scripts/lib/brainstorm/schemas.mjs |
| `REQ-persistence-37060f56` | Diff filtering preserves deletions even when their paths match a skip category. | scripts/lib/sensitive-paths.mjs |
| `REQ-persistence-38a66a32` | The commit helper does not modify the input message file when composing the final message. | scripts/ship-commit.mjs |
| `REQ-persistence-38aeff2f` | Persona upserts use name and app URL as their conflict identity, independent of repository name. | scripts/lib/store/persona.mjs |
| `REQ-persistence-38d6fa2e` | A calibration write superseded by a newer stored timestamp reports an applied, superseded outcome without changing the row. | scripts/lib/store/arch/snapshots.mjs |
| `REQ-persistence-39793901` | Applied semantic suppression records duplicate dismissals with a rationale naming the canonical finding. | scripts/semantic-suppress.mjs |
| `REQ-persistence-3b7258e4` | Critical file fsync failures other than ENOTSUP or EINVAL abort the operation. | scripts/lib/install/transaction.mjs |
| `REQ-persistence-3b83c62c` | Dismissive outcome writes and retirement of missed correlations for the same repository and hash run in one transaction. | scripts/lib/store/persona-outcomes.mjs |
| `REQ-persistence-3c519f00` | Normal regeneration recursively removes destination skill directories whose names are absent from the source skill list. | scripts/regenerate-skill-copies.mjs |
| `REQ-persistence-3c7a4820` | A visual contract write without force cannot overwrite an existing contract, including when another writer creates it concurrently. | scripts/lib/visual/contract.mjs |
| `REQ-persistence-3cdbfb17` | Insert and upsert builders omit undefined columns while preserving explicit null values. | scripts/lib/db/query.mjs |
| `REQ-persistence-3d907d85` | Snapshot classification and promotion writes execute under a lock for the cohort and snapshot in one transaction. | scripts/lib/campaign/promote.mjs |
| `REQ-persistence-3df1138e` | A build failure for one deferred entry does not prevent other successfully built entries from being persisted. | scripts/debt-auto-capture.mjs |
| `REQ-persistence-3e19e009` | When a plan run starts and target identity is available, registration attempts to persist the audited SHA and tree. | scripts/lib/audit/plan-audit-cloud.mjs |
| `REQ-persistence-3e9ccc95` | A failed durable archive of a volatile transcript produces a non-zero exit after the loop finishes. | scripts/audit-loop.mjs |
| `REQ-persistence-3ea43a80` | Learning outcome backfills update the outcome and outcome timestamp for the specified decision key. | scripts/lib/store/learning-decisions.mjs |
| `REQ-persistence-3eca740a` | Persona session upserts use session_id as their conflict identity. | scripts/lib/store/persona.mjs |
| `REQ-persistence-3f63f9db` | A detector returning null leaves its decision pending rather than writing an outcome. | scripts/learning/backfill-outcomes.mjs |
| `REQ-persistence-3f693f49` | A newly appended breadcrumb contains only ts, memory_name, title and repo_id, not the injected note body. | scripts/lib/friction/breadcrumb.mjs |
| `REQ-persistence-40a1aa0f` | Completed non-metrics-only assessments are appended as JSON lines before the pipeline state is marked complete. | scripts/meta-assess.mjs |
| `REQ-persistence-42652332` | Superseded prior results retain their own plan hash and config digest rather than inheriting current stamps. | scripts/bakeoff-collect.mjs |
| `REQ-persistence-42c5e71d` | A local fallback record includes the timestamp, severity, repo, working directory, message, and cloud error. | scripts/friction-log.mjs |
| `REQ-persistence-43f7f60c` | A shared-config rewrite preserves parsed key-value pairs for existing unmanaged keys. | scripts/lib/shared-cloud-config.mjs |
| `REQ-persistence-44b54601` | The audit.findings writer declares a per-row key containing run_id, finding_fingerprint, and pass_name. | scripts/lib/audit-store-writers.mjs |
| `REQ-persistence-45af292d` | A malformed quickfix record or reported insertion failure freezes the drain cursor at the first failed record. | scripts/learning/backfill-outcomes.mjs |
| `REQ-persistence-45c09c6c` | The adjudication ledger requires version 1 and preserves arbitrary metadata values. | scripts/lib/schemas.mjs |
| `REQ-persistence-45ff81f2` | Coverage writes reject payloads that fail CoverageSchema validation. | scripts/lib/store/arch/coverage.mjs |
| `REQ-persistence-46a25381` | Verify persistence writes the verification run before attempting its criterion items and skips item writing if the run write fails. | scripts/ux-lock-run.mjs |
| `REQ-persistence-4a2735f8` | Nested transactions reuse the parent client and isolate their work with a savepoint. | scripts/lib/db/query.mjs |
| `REQ-persistence-4b000ddd` | File-import recording deduplicates importer and imported path pairs globally before writing batches. | scripts/lib/store/arch/imports.mjs |
| `REQ-persistence-4d95be94` | A gate-evidence payload includes resumed only when resumed is exactly true. | scripts/lib/audit/gate-evidence.mjs |
| `REQ-persistence-4e8a8b64` | Recovery of a renaming journal retries existing staged renames and replays journaled deletes. | scripts/lib/install/transaction.mjs |
| `REQ-persistence-4ecee443` | Observed dependency envelopes require an ISO datetime generatedAt and a deps record whose values are arrays of strings. | scripts/lib/observed-deps.mjs |
| `REQ-persistence-5099fd16` | Run-level suppression statistics do not copy suppressed or reopened finding arrays into the completion record. | scripts/lib/audit/run-persistence.mjs |
| `REQ-persistence-50f49d2f` | A quarantined artifact records a quarantine timestamp and the reason for quarantine. | scripts/lib/durable-write.mjs |
| `REQ-persistence-51733992` | Persisted Git object IDs accepted by the identity oracle are exactly 40 lowercase hexadecimal characters. | scripts/lib/worktree-identity.mjs |
| `REQ-persistence-51996623` | A calibration write cannot overwrite a calibration with a strictly newer stored timestamp. | scripts/lib/store/arch/snapshots.mjs |
| `REQ-persistence-51d461bb` | A valid shadow observation append does not write to the database when cloud storage is disabled. | scripts/lib/store/tiered-shadow.mjs |
| `REQ-persistence-530c5fc5` | Repeated shadow-observation writes for the same model-evaluation run and idempotency key must update the existing observation rather than create duplicate observations. | scripts/lib/model-eval/finalize-shadow-eval.mjs |
| `REQ-persistence-531e8075` | Debt entry persistence writes the local cache before attempting the cloud durable write. | scripts/lib/debt-memory.mjs |
| `REQ-persistence-5461c430` | Snapshot IDs are the first 12 hexadecimal characters of the SHA-256 hash of transcript bytes. | scripts/lib/bakeoff/log.mjs |
| `REQ-persistence-551bb8a4` | Recording a human override inserts a new event without superseding the targeted agent verdict. | scripts/lib/store/campaign.mjs |
| `REQ-persistence-55ec8533` | Adjudication attempts with a cost status other than priced are stored with a null cost. | scripts/lib/store/campaign.mjs |
| `REQ-persistence-57007dbb` | Only committed lifecycle transitions are sent to the cloud remediation projection. | scripts/lib/audit/finding-assembly.mjs |
| `REQ-persistence-572d2a65` | When the checkout debt ledger exists, the audit receives it with the read-only debt option. | scripts/install-prepush-hook.mjs |
| `REQ-persistence-573b276e` | An unmatched in-scope prior requirement with an accept or assertion override is retained unless rejected and is reported as kept. | scripts/lib/requirements/ledger.mjs |
| `REQ-persistence-5896078f` | Cloud run completion is awaited and its durable-write outcome is tallied. | scripts/lib/audit/run-persistence.mjs |
| `REQ-persistence-597a823e` | A queued annotation rejected as not found or ambiguous is quarantined rather than retried. | scripts/lib/upstream/commands.mjs |
| `REQ-persistence-59b948e8` | For round two or later, ledger resolution prefers a session manifest path and otherwise uses the stable session ledger. | scripts/lib/robustness.mjs |
| `REQ-persistence-5b712af9` | Replaying a report with an existing fingerprint returns created false without adding another reported event. | scripts/lib/store/upstream-issues.mjs |
| `REQ-persistence-5b8ddef7` | A plan result with an existing _cloudRunId skips the separate plan-run registration branch. | scripts/openai-audit.mjs |
| `REQ-persistence-5d55f4c8` | Quarantining appends to an existing valid quarantine file rather than replacing its prior records. | scripts/lib/ledger.mjs |
| `REQ-persistence-5d813923` | Processed solo and apparatus commits are checkpointed using an atomic file write. | scripts/solo-control-audit.mjs |
| `REQ-persistence-5e6c83e4` | Learning-decision inserts ignore conflicts on the globally scoped decision key. | scripts/lib/store/learning-decisions.mjs |
| `REQ-persistence-5f6b7d71` | The drift CLI writes the requested Markdown report through an atomic file-write helper. | scripts/symbol-index/drift.mjs |
| `REQ-persistence-5fea5806` | Gate evidence omits an absent audit depth and records an unrecognized depth as unclassified. | scripts/lib/audit/gate-evidence.mjs |
| `REQ-persistence-60abc582` | All MutexFileStore mutations and saves must hold the store lock through validation and atomic replacement of the state file, and must release the lock even if mutation, validation, or writing fails. | scripts/lib/file-store.mjs |
| `REQ-persistence-6100b403` | Cohort creation is idempotent by campaign and lock digest and refreshes the resolved configuration for an existing cohort. | scripts/lib/store/campaign.mjs |
| `REQ-persistence-61168bb4` | The receipt commit rereads the consumer receipt before writing the new entry. | scripts/sync-to-repos.mjs |
| `REQ-persistence-615b1221` | Audit cleanup retains the 25 newest matching final-review transcripts regardless of age. | scripts/audit-clean.mjs |
| `REQ-persistence-6170a670` | A batch containing an invalid ledger entry does not replace the ledger. | scripts/write-ledger-entries.mjs |
| `REQ-persistence-61a5d9e9` | When no gitignore exists, a managed block update returns create with the block followed by a newline. | scripts/lib/sync-gitignore.mjs |
| `REQ-persistence-62c045db` | Persisting a repository identity must not overwrite an existing .audit-loop/repo-id file. | scripts/lib/repo-identity.mjs |
| `REQ-persistence-6333bb61` | Persisted findings accept an absent is_reopened field and preserve it when it is a boolean. | scripts/lib/schemas.mjs |
| `REQ-persistence-64231289` | Superseding prior live arm runs and inserting the new attempt occur in one transaction. | scripts/lib/store/campaign.mjs |
| `REQ-persistence-64a74646` | A non-exclusive atomic write through a resolvable destination symlink preserves the symlink and replaces its target. | scripts/lib/file-io.mjs |
| `REQ-persistence-6506b19c` | Marking an import graph populated reports whether a refresh row was actually updated. | scripts/lib/store/arch/imports.mjs |
| `REQ-persistence-666a36a9` | Persisted findings preserve declared evidence fields when parsed. | scripts/lib/schemas.mjs |
| `REQ-persistence-66caa3da` | The CLI writes confirmed deployment fixes using an atomic file write. | scripts/azure-doctor.mjs |
| `REQ-persistence-68281b9b` | An annotation insert using an existing event ID returns success with created false and does not insert another event. | scripts/lib/store/upstream-issues.mjs |
| `REQ-persistence-6900a667` | Generation shadow refuses model calls when cloud is enabled but the model A/B schema is not ready. | scripts/lib/audit-shadow.mjs |
| `REQ-persistence-6ae6a517` | Outcome capture writes its status to the result artifact atomically and does not include the enriched findings payload in that status. | scripts/lib/finalize-outcomes.mjs |
| `REQ-persistence-6bee4157` | Recording an agent verdict supersedes prior live agent verdicts for the finding in the same transaction as the insert. | scripts/lib/store/campaign.mjs |
| `REQ-persistence-6e010150` | A successful metrics batch with no raw findings must still contain a summary record. | scripts/lib/audit/orphan-metrics.mjs |
| `REQ-persistence-6e94ac5d` | The final result includes cloud persistence information returned by the persistence stage. | scripts/lib/audit/run-finalization.mjs |
| `REQ-persistence-6f4b80e5` | A successful quarantine rewrite retains at most the 100 newest quarantine lines. | scripts/lib/brainstorm/session-store.mjs |
| `REQ-persistence-6f9e4468` | A plan upsert write failure is reported to stderr and returned as planLinkLost. | scripts/lib/audit/plan-audit-cloud.mjs |
| `REQ-persistence-6fa2958f` | Criterion hashes normalize severity casing, category casing, and surrounding description whitespace. | scripts/lib/plan-criteria-parser.mjs |
| `REQ-persistence-6ff96675` | Ledger file replacements use atomic writes, but a per-entry batch is not atomic as a whole. | scripts/lib/debt-ledger.mjs |
| `REQ-persistence-700e77dc` | An adapter load or execution failure prevents the generated baseline from being written. | scripts/arch-intent-bootstrap.mjs |
| `REQ-persistence-71a005af` | Duplicate adjudication writes its equivalence link and updates its finding outcome in one transaction. | scripts/lib/store/model-ab.mjs |
| `REQ-persistence-72008c0b` | A session cache is rejected when both stored and current fingerprints exist and differ. | scripts/lib/context.mjs |
| `REQ-persistence-724124ef` | Annotation quarantine selects a destination that does not overwrite an existing rejected envelope. | scripts/lib/upstream/commands.mjs |
| `REQ-persistence-7477e7b9` | Newly collected arm results are stamped with the current plan hash and expected config digest. | scripts/bakeoff-collect.mjs |
| `REQ-persistence-76a344eb` | Normal build mode must not rewrite the manifest when its existing contents already match the rendered build. | scripts/build-surfaces-manifest.mjs |
| `REQ-persistence-770378b4` | Nested arrays in JSON-bound evaluation records reject holes, extra properties, symbol keys and accessor indices. | scripts/lib/store/model-eval.mjs |
| `REQ-persistence-774683f2` | Saving a prompt revision must not overwrite an existing revision file with the same revision ID. | scripts/lib/prompt-registry.mjs |
| `REQ-persistence-77735bf6` | A parseable ledger without an entries array is backed up before a fresh ledger replaces it. | scripts/write-ledger-entries.mjs |
| `REQ-persistence-79b68de1` | Timeout recovery is unavailable when the prior snapshot has no refresh ID. | scripts/symbol-index/refresh-subprocess.mjs |
| `REQ-persistence-79dbb094` | A legacy-only ledger whose tracking state is tracked or unknown continues to be written in legacy form. | scripts/lib/debt-ledger.mjs |
| `REQ-persistence-7a5fb51e` | Session appends validate the completed V2 envelope before writing it as a JSONL record. | scripts/lib/brainstorm/session-store.mjs |
| `REQ-persistence-7a7d3954` | An arm-run insert that returns no ID is reported as a failure. | scripts/lib/store/campaign.mjs |
| `REQ-persistence-7bc1224d` | A durable-write writer may declare rowKey (spill-replay-eligible) only when a real DB uniqueness constraint arbitrates its idempotency; a keyless writer is lost-only. | scripts/lib/audit-store-writers.mjs |
| `REQ-persistence-7c502b42` | Security incidents are upserted using the repository ID and incident ID as the conflict key. | scripts/lib/store/security.mjs |
| `REQ-persistence-7c801aa0` | Outside CI, a flush retains entries in memory when both cloud persistence and outbox writing fail. | scripts/lib/learning/decision-logger.mjs |
| `REQ-persistence-7e173945` | The gaps file rejects multiple assessments for the same requirement ID. | scripts/lib/requirements/schema.mjs |
| `REQ-persistence-7e7332f5` | The trailer renderer emits AI-Final-Review only with a run ID and a recognized final-review disposition. | scripts/lib/commit-trailers.mjs |
| `REQ-persistence-7efb4929` | Plan audit ledger entries initialize adjudicationOutcome and remediationState to pending. | scripts/openai-audit.mjs |
| `REQ-persistence-7f9cfef6` | A calibration write with the same timestamp as the stored calibration is eligible to overwrite it. | scripts/lib/store/arch/snapshots.mjs |
| `REQ-persistence-7fa3eaeb` | A failed summary outcome increments a non-terminal definition's attempts and marks it terminal at three attempts. | scripts/lib/store/arch/symbols.mjs |
| `REQ-persistence-812c82b4` | Debt reconciliation appends a local reconciled marker only after the cloud append returns without an error. | scripts/lib/debt-memory.mjs |
| `REQ-persistence-831e3682` | Remediation projection reconciliation runs before fresh lifecycle transitions are computed and projected. | scripts/lib/audit/finding-assembly.mjs |
| `REQ-persistence-83260d38` | The first recorded analysis rule is a rule_registered event containing the current analysis-time fields. | scripts/campaign.mjs |
| `REQ-persistence-839a46b9` | Live nav verification results are persisted only when a navigation contract is present. | scripts/nav-audit.mjs |
| `REQ-persistence-83f9dc5c` | A nonempty plan output is retained and hashed even when it is nonconformant. | scripts/lib/arm-eval/producers/plan.mjs |
| `REQ-persistence-8511dac8` | The final reviewer receives the same run ID as the code-audit rounds. | scripts/audit-loop.mjs |
| `REQ-persistence-85141054` | Friction breadcrumb read-prune-write operations run under a file lock and write atomically. | scripts/lib/friction/breadcrumb.mjs |
| `REQ-persistence-8576f093` | Finding semantic IDs for LINTER and TYPE_CHECKER findings must be derived from normalized file path, rule, and the first 60 lowercased trimmed detail characters rather than line position. | scripts/lib/findings.mjs |
| `REQ-persistence-86109057` | When all provenance files of a requirement are removed, dropGoneFiles removes the requirement. | scripts/lib/requirements/ledger.mjs |
| `REQ-persistence-86929234` | Batch insertion retains incoming fields beyond the minimal batch schema while applying schema transformations. | scripts/lib/ledger.mjs |
| `REQ-persistence-878baacf` | New ledger entries for refuted findings are submitted as dismissed with the verification reason. | scripts/lib/audit/finding-assembly.mjs |
| `REQ-persistence-894d1053` | The publish request includes the active embedding model and dimension with the refresh ID. | scripts/symbol-index/refresh.mjs |
| `REQ-persistence-8a6d1209` | Reconciliation applies current assertion and accept overrides to retained requirements, including those outside the refreshed scope. | scripts/lib/requirements/ledger.mjs |
| `REQ-persistence-8e2b2dc5` | Coverage validation accepts reports without scopeOutcome but checks its derivation when it is present. | scripts/lib/audit/file-coverage.mjs |
| `REQ-persistence-8ea71b86` | Source-model stamping does not overwrite a finding's existing non-null source model. | scripts/lib/audit/plan-audit-cloud.mjs |
| `REQ-persistence-8ed33f40` | Band calibration replay rejects payloads without a parseable string computedAt timestamp. | scripts/lib/audit-store-writers.mjs |
| `REQ-persistence-8ee7e7ea` | Legacy ledger rewrites preserve existing budgets and omit lastUpdated. | scripts/lib/debt-ledger.mjs |
| `REQ-persistence-8f050d3e` | Session loading returns accepted rounds in file order and leaves invalid source lines intact. | scripts/lib/brainstorm/session-store.mjs |
| `REQ-persistence-8f2521d9` | A successful issue transition updates the issue and appends its lifecycle event in the same transaction. | scripts/lib/store/upstream-issues.mjs |
| `REQ-persistence-8fabfea9` | Manifest writes and extra-hash patches use atomic file replacement. | scripts/lib/sync-manifest.mjs |
| `REQ-persistence-8fdfcce9` | False-positive outcomes recorded with repository context must update persisted counters for the repo+fileType, repo, and global scopes for the same finding dimensions. | scripts/lib/findings-tracker.mjs |
| `REQ-persistence-8feffb79` | A completed adjudication receipt is marked recorded only after the verdict write succeeds. | scripts/campaign.mjs |
| `REQ-persistence-903da18c` | Recovery retains a renaming journal if any rename or delete replay fails. | scripts/lib/install/transaction.mjs |
| `REQ-persistence-90f197bb` | After applying suppression, the CLI checks persisted dismissal events for the duplicate findings and warns if any are missing. | scripts/semantic-suppress.mjs |
| `REQ-persistence-91172bee` | Promoting a prompt revision must fail if it cannot be loaded; otherwise it must retire a different active revision and mark the new one promoted, best effort, then repoint the default alias. | scripts/lib/prompt-registry.mjs |
| `REQ-persistence-91803217` | A held, refused, failed, or skipped destination is not assigned a new manifest base from its current disk contents. | scripts/sync-to-repos.mjs |
| `REQ-persistence-91a54258` | Debt event append rejects the entire batch if any event has a null or missing topic ID, before checking cloud availability. | scripts/lib/store/debt.mjs |
| `REQ-persistence-91c19254` | writeLearningState does not invoke its callback when learning writes are disallowed. | scripts/lib/robustness.mjs |
| `REQ-persistence-91dd00fa` | atomicWriteJsonSync writes two-space-indented JSON followed by a newline using atomic replacement. | scripts/lib/file-io.mjs |
| `REQ-persistence-92936ea8` | Plan-run registration does not start a cloud run without a resolved repository row ID. | scripts/lib/audit/plan-audit-cloud.mjs |
| `REQ-persistence-938f43c2` | A keyed local outcome write skips appending if its key is already finalized. | scripts/lib/outcome-sync.mjs |
| `REQ-persistence-94faf58d` | A persona stats refresh failure does not turn a successfully recorded session into a failed session write. | scripts/lib/store/persona.mjs |
| `REQ-persistence-95013eb2` | A changed analysis-time rule is appended as rule_changed with its previous and current values. | scripts/campaign.mjs |
| `REQ-persistence-95ab6a1f` | Save mode requires an existing session and an existing round in that session before saving an insight. | scripts/brainstorm-round.mjs |
| `REQ-persistence-96c1c3c7` | The reference source hash excludes provenance and hashes the Home content projection rather than raw Home data. | scripts/lib/dashboard/collect-reference.mjs |
| `REQ-persistence-9876290b` | A newly created issue and its initial reported event are written in the same transaction. | scripts/lib/store/upstream-issues.mjs |
| `REQ-persistence-98890646` | The legacy audit cleans up its pass-result cache on both successful and exceptional exits. | scripts/lib/audit/legacy-production-audit.mjs |
| `REQ-persistence-989ad415` | When a skill file needs writing, the destination receives the original source bytes via an atomic write. | scripts/regenerate-skill-copies.mjs |
| `REQ-persistence-98a6fd69` | Marking an already active exclusion succeeds without creating another matching active exclusion. | scripts/lib/store/campaign.mjs |
| `REQ-persistence-99105a5f` | Parsing a persisted debt entry strips event-derived runtime fields such as occurrences and escalated. | scripts/lib/schemas.mjs |
| `REQ-persistence-994a3964` | A manifest write failure counts as a target error and leaves the recovery journal in place. | scripts/sync-to-repos.mjs |
| `REQ-persistence-9974afa8` | Debt embedding persistence includes only validated topics and runs only when an embedding space is supplied. | scripts/lib/store/debt.mjs |
| `REQ-persistence-99b09930` | Importing the round-one ledger script does not write its ledger. | scripts/write-ledger-r1.mjs |
| `REQ-persistence-9a30dadb` | A meta-review capture that reaches persistence exits nonzero if its debt-capture handoff event cannot be recorded. | scripts/debt-auto-capture.mjs |
| `REQ-persistence-9a4dec79` | Publishing a refresh run delegates the run and active snapshot transition to the publish RPC. | scripts/lib/store/arch/refresh-runs.mjs |
| `REQ-persistence-9bc247e2` | Adjudication updates every finding matching the supplied run and fingerprint and stamps its decision time. | scripts/lib/store/model-ab.mjs |
| `REQ-persistence-9ca3e42c` | If an abort stub cannot be written on an early exit, the renderer exits with a tool error rather than reporting success. | scripts/symbol-index/render-mermaid.mjs |
| `REQ-persistence-9d3ecd27` | Attempt planning skips non-null audit run IDs already present in the store and retains attempts without an ID. | scripts/lib/campaign/promote.mjs |
| `REQ-persistence-9d841d6e` | If the durable-write tally changes after the initial completion write, the completion row is rewritten with the updated tally and derived status. | scripts/lib/audit/run-persistence.mjs |
| `REQ-persistence-9e99879e` | Knip baseline update writes the current sorted finding keys to the selected baseline path. | scripts/knip-gate.mjs |
| `REQ-persistence-9f722a39` | The persisted detail snapshot contains at most 600 characters of the redacted detail. | scripts/lib/debt-capture.mjs |
| `REQ-persistence-9f8a816c` | Replacing a valid managed gitignore block preserves all bytes outside the marker lines and their contents. | scripts/lib/sync-gitignore.mjs |
| `REQ-persistence-a013fa2f` | Usage capture time defaults to null and any supplied non-null capture time must be an ISO datetime. | scripts/lib/model-eval/cost.mjs |
| `REQ-persistence-a1681396` | Single-entry and batch ledger writes hold the ledger lock throughout their read-modify-write operations. | scripts/lib/ledger.mjs |
| `REQ-persistence-a1c8f687` | Failure to write the in-progress journal prevents payload writes for that target. | scripts/sync-to-repos.mjs |
| `REQ-persistence-a2496ce5` | A generated prompt revision ID is derived from the generated prompt text. | scripts/evolve-prompts.mjs |
| `REQ-persistence-a24c2d6c` | Appending to a local event log that ends mid-line inserts a newline before the new events. | scripts/lib/debt-events.mjs |
| `REQ-persistence-a319c649` | Coverage copy-forward cannot overwrite a destination's non-stale measurement, even during a concurrent write. | scripts/lib/store/arch/coverage.mjs |
| `REQ-persistence-a42d7bec` | A report envelope is written before any remote report submission is attempted. | scripts/lib/upstream/commands.mjs |
| `REQ-persistence-a568d627` | Local friction fallback appends one JSON record per line rather than replacing existing records. | scripts/friction-log.mjs |
| `REQ-persistence-a5fc772e` | Timeout recovery reads the active snapshot only for a timed-out full extraction. | scripts/symbol-index/refresh-subprocess.mjs |
| `REQ-persistence-a630ed7d` | When both worksheet identifiers are supplied, recording an agent verdict updates that worksheet row's agent event in the verdict transaction. | scripts/lib/store/campaign.mjs |
| `REQ-persistence-a6fffb0a` | Repeated saves with the same sid, round, and insight text for a resolved topic slug must return the existing matching file without creating another file. | scripts/lib/brainstorm/insight-store.mjs |
| `REQ-persistence-a7301d95` | Completed calibration runs write a JSON report before exiting for a pass, failure, or unverified verdict. | scripts/lib/arch-memory/calibrate.mjs |
| `REQ-persistence-a8e7ed6e` | Releasing a single reserved ledger entry sets its status to released and its actual spend to zero. | scripts/lib/store/model-ab.mjs |
| `REQ-persistence-a95754e0` | The default bake-off log path is anchored to the repository containing the log module rather than the current working directory. | scripts/lib/bakeoff/log.mjs |
| `REQ-persistence-a96713e7` | A terminal disposition landing is attempted before the corresponding store transition. | scripts/lib/upstream/commands.mjs |
| `REQ-persistence-a978a521` | Only schema-valid observed navigation envelopes may be persisted, and persisted envelope writes must use the atomic file-write helper. | scripts/lib/nav/envelope.mjs |
| `REQ-persistence-a9b55ee3` | A successful metrics batch must start with one summary, followed by one record for each raw finding in input order. | scripts/lib/audit/orphan-metrics.mjs |
| `REQ-persistence-a9fba4d5` | Session pruning excludes quarantine files and acquires the session lock before deleting a session file. | scripts/lib/brainstorm/session-store.mjs |
| `REQ-persistence-aa04db7d` | A session manifest is written only for round 1 with a ledger path and when learning writes are allowed. | scripts/lib/audit/run-persistence.mjs |
| `REQ-persistence-aa62d2e8` | A prompt revision identifier must be the prefix rev- followed by the first 12 hexadecimal characters of the SHA-256 hash of its prompt text. | scripts/lib/prompt-registry.mjs |
| `REQ-persistence-ab509dce` | Merging a retried arm preserves its prior superseded attempts and records the prior result as another superseded attempt. | scripts/bakeoff-collect.mjs |
| `REQ-persistence-aceb284c` | Plan finding source models are stamped only when capture-v1 is present and the supplied model is stampable. | scripts/lib/audit/plan-audit-cloud.mjs |
| `REQ-persistence-ad1b2feb` | Single-entry ledger writes reject entries that fail their corresponding schema validation. | scripts/lib/ledger.mjs |
| `REQ-persistence-ad8cad6f` | Judgments are recorded only when the session judge reports a conformant result. | scripts/lib/arm-eval/run.mjs |
| `REQ-persistence-ae3ee218` | Migration skips a ledgered file when its stored hash matches its canonical source hash. | scripts/setup-postgres.mjs |
| `REQ-persistence-ae98a28d` | Ledger writes validate the ledger schema before atomically replacing .requirements/ledger.json. | scripts/lib/requirements/ledger.mjs |
| `REQ-persistence-b048eecc` | Batch upserts preserve an existing entry's adjudication outcome, remediation state, ruling, and ruling rationale. | scripts/lib/ledger.mjs |
| `REQ-persistence-b0b12de7` | Memory-health writes an explicitly requested markdown report atomically. | scripts/memory-health.mjs |
| `REQ-persistence-b0b8973b` | A non-dry sync must regenerate the source manifest before copying files to consumers. | scripts/sync-to-repos.mjs |
| `REQ-persistence-b1f580d0` | Both keys and values of ledger identity aliases must be valid requirement IDs. | scripts/lib/requirements/schema.mjs |
| `REQ-persistence-b33b3465` | Gate 2A fails when isolated tooling appears in Git status or among tracked files. | scripts/lib/sync-isolation-verify.mjs |
| `REQ-persistence-b345f63d` | Bandit updates support legacy arm keys when the requested bucketed key is absent. | scripts/bandit.mjs |
| `REQ-persistence-b46ce044` | Ledger auto-write is skipped when no ledger file is resolved or noLedger is enabled. | scripts/lib/audit/finding-assembly.mjs |
| `REQ-persistence-b5a31203` | Superseding live rows for a comparison arm and inserting its replacement occur in one transaction. | scripts/lib/store/model-eval.mjs |
| `REQ-persistence-b6104a7b` | A plan ledger write failure is reported without aborting the audit result processing. | scripts/openai-audit.mjs |
| `REQ-persistence-b6e04cce` | Duplicate justifications are written before untouched symbol rows are copied forward. | scripts/symbol-index/refresh.mjs |
| `REQ-persistence-b7074701` | Diff filtering rewrites a rename from an allowed path to a skipped path as a deletion of the source. | scripts/lib/sensitive-paths.mjs |
| `REQ-persistence-b7251c77` | A failed keyless write with an envelope is classified as lost and is moved to the lost directory when possible. | scripts/lib/durable-write.mjs |
| `REQ-persistence-b741a9b1` | Plan-run completion performs no persistence when the run ID is absent or findings is not an array. | scripts/lib/audit/plan-audit-cloud.mjs |
| `REQ-persistence-b7c3ef35` | Skills help writes its rendered output to a file only when a nonempty --out value is supplied. | scripts/skills-help.mjs |
| `REQ-persistence-b7d37f4e` | Audit pass cache files are atomically replaced with serialized results. | scripts/lib/audit/pass-result-cache.mjs |
| `REQ-persistence-b87b122f` | Receipt reconciliation removes a receipt when no managed members survive and retains survivor metadata otherwise. | scripts/install-skills.mjs |
| `REQ-persistence-b9282059` | Plan pairing hashes are full hexadecimal SHA-256 hashes of plan bytes. | scripts/lib/bakeoff/log.mjs |
| `REQ-persistence-b9ae2386` | Transaction failures trigger rollback without replacing the original error if rollback itself fails. | scripts/lib/db/query.mjs |
| `REQ-persistence-ba019e24` | A zero-row calibration update without a newer stored timestamp reports a failure rather than a successful decline. | scripts/lib/store/arch/snapshots.mjs |
| `REQ-persistence-ba3185e0` | If no round-one provider has state success, the envelope is not appended to the session ledger. | scripts/brainstorm-round.mjs |
| `REQ-persistence-ba55011f` | Debt entry batches with zero applied rows and at least one rejection are classified as declined. | scripts/lib/audit-store-writers.mjs |
| `REQ-persistence-bae8a033` | Observed-dependency envelopes are schema-validated before they are atomically persisted. | scripts/symbol-index/render-mermaid.mjs |
| `REQ-persistence-bd13946e` | Batch writes quarantine unrecognised resident entries before removing them from the ledger. | scripts/lib/ledger.mjs |
| `REQ-persistence-be5a50ae` | Copied coverage is marked stale and preserves the original measurement timestamp and refresh ID. | scripts/lib/store/arch/coverage.mjs |
| `REQ-persistence-bf200f13` | Extract, reconcile, and gap reassessment hold the repository requirements lock during their critical sections. | scripts/requirements.mjs |
| `REQ-persistence-bfc468ee` | Keyed local outcome writes hold a file lock across marker checking, appending, and marker writing. | scripts/lib/outcome-sync.mjs |
| `REQ-persistence-bfd632e1` | Before inspecting legacy surfaces, cleanup attempts recovery of both repo and global journals. | scripts/install-skills.mjs |
| `REQ-persistence-c02e689b` | An unreadable, malformed, or unsupported prior sync receipt aborts synchronization of that target before writes. | scripts/sync-to-repos.mjs |
| `REQ-persistence-c04875fa` | Promotion considers superseded attempts before the live attempt for each arm. | scripts/lib/campaign/promote.mjs |
| `REQ-persistence-c06a7119` | Index links point to plan filenames in the plans directory rather than relocating the plans. | scripts/generate-plans-index.mjs |
| `REQ-persistence-c157ee4d` | Dry-run capture does not persist debt entries or apply supersession. | scripts/debt-auto-capture.mjs |
| `REQ-persistence-c160c2a8` | Invalid or unparseable journals are quarantined in the quarantine directory determined by their journal location. | scripts/lib/install/transaction.mjs |
| `REQ-persistence-c16fde55` | A missing campaign HMAC key causes worksheet key retrieval to throw rather than generate a replacement. | scripts/lib/store/campaign.mjs |
| `REQ-persistence-c1b93d28` | Adopt seeds only migrations absent from the ledger and leaves existing ledger rows untouched. | scripts/setup-postgres.mjs |
| `REQ-persistence-c2aae3f8` | Bake-off log updates hold a file lock while reading existing contents and atomically writing the appended entry. | scripts/bakeoff-collect.mjs |
| `REQ-persistence-c343e4f2` | A failure preparing or recording the run diff is tallied as a lost audit.runDiff write. | scripts/lib/audit/run-persistence.mjs |
| `REQ-persistence-c39d0ed1` | Applying a degraded gap assessment leaves the target ledger entry unchanged. | scripts/lib/requirements/ledger.mjs |
| `REQ-persistence-c4819208` | Permanent acceptance puts the new rationale before prior deferral text and truncates only the tail when the combined text exceeds the cap. | scripts/lib/debt-memory.mjs |
| `REQ-persistence-c5459ad8` | gitWorktreeTree computes its tree from the worktree using a temporary index without modifying the real index. | scripts/lib/vcs.mjs |
| `REQ-persistence-c7dc1a56` | Confirmed deployment fixes write the selected name to the env key associated with the selected target. | scripts/azure-doctor.mjs |
| `REQ-persistence-c801dc81` | Schema regeneration writes the generated schema directly to the committed expected-schema fixture. | scripts/db-test-container.mjs |
| `REQ-persistence-c808b844` | Layering violations are upserted by refresh ID, rule name, source path, and destination path. | scripts/lib/store/arch/symbols.mjs |
| `REQ-persistence-c833b080` | Telemetry and persistence receive the same write-outcome tally supplied to finalization. | scripts/lib/audit/run-finalization.mjs |
| `REQ-persistence-c8a39df4` | Nav-audit writes deduplicate on repo, head, scope and content hash without updating the existing row. | scripts/lib/store/nav-audit.mjs |
| `REQ-persistence-c96bc76a` | The timeout recovery touched set includes final-symbol file paths and nonempty processed file paths. | scripts/symbol-index/refresh-subprocess.mjs |
| `REQ-persistence-c9e50625` | Fit-check attempts to atomically write a JSON report at .skills-fit-check.json under the repository root. | scripts/skills-fit-check.mjs |
| `REQ-persistence-ca2198f7` | The auditor persists raw per-case outputs before marking an evaluation run terminal. | scripts/model-eval-auditor.mjs |
| `REQ-persistence-caae3604` | An unrecognized string write outcome is tallied as lost rather than ignored. | scripts/lib/robustness.mjs |
| `REQ-persistence-cb914703` | Debt events are not appended when the debt context is read-only. | scripts/lib/audit/finding-assembly.mjs |
| `REQ-persistence-cb93e2d4` | Unreadable or missing receipts are left unchanged during reconciliation. | scripts/install-skills.mjs |
| `REQ-persistence-ccb117fa` | Embedding writes use definition ID, model, dimension, and signature hash as their conflict key. | scripts/lib/store/arch/symbols.mjs |
| `REQ-persistence-ccb1ea1b` | Keyless write fingerprints include a time and random suffix to distinguish equal-payload operations. | scripts/lib/durable-write.mjs |
| `REQ-persistence-cdeaedc1` | Baseline generation leaves an already populated allowedDeps unchanged, including an explicitly empty object. | scripts/arch-intent-bootstrap.mjs |
| `REQ-persistence-cdfbcf72` | Disabling the ledger returns no path, even when an explicit ledger path is supplied. | scripts/lib/robustness.mjs |
| `REQ-persistence-cea78854` | Generation omits repoProfile from audit options to avoid writing synthetic runs into production effectiveness tables. | scripts/lib/model-eval/arm-generation.mjs |
| `REQ-persistence-ced604bf` | Pre-existing candidates are submitted to the debt ledger in one batch when debt writes are enabled. | scripts/lib/audit/stage0-debt-routing.mjs |
| `REQ-persistence-d118c282` | Profile-bearing repository resolution writes profile telemetry and an audit timestamp when inserting or refreshing a row. | scripts/lib/store/repo.mjs |
| `REQ-persistence-d18d2b75` | A visual baseline update records divergence keys for all current gate-eligible findings. | scripts/visual-audit.mjs |
| `REQ-persistence-d1ded84a` | Metrics-only assessment neither appends an assessment record nor marks the pipeline assessment complete. | scripts/meta-assess.mjs |
| `REQ-persistence-d24b5638` | An arm run whose cost status is not priced is stored with a null cost. | scripts/lib/store/campaign.mjs |
| `REQ-persistence-d270a704` | The trailer renderer emits AI-Audit-Depth only with a run ID and a recognized depth other than full. | scripts/lib/commit-trailers.mjs |
| `REQ-persistence-d2fa6e8d` | When no suppression data exists but a pass suppresses findings, the combined pass creates an envelope containing their suppression records. | scripts/lib/suppression-policy.mjs |
| `REQ-persistence-d33e9547` | A worksheet row upsert batch commits or rolls back as one transaction. | scripts/lib/store/campaign.mjs |
| `REQ-persistence-d34f3d74` | Extract atomically writes gaps before candidates, making the candidates write the effective commit point. | scripts/requirements.mjs |
| `REQ-persistence-d42d9ac4` | Observed navigation envelopes must be rejected when unreadable, malformed, schema-invalid, or when their config digest differs from a supplied expected digest. | scripts/lib/nav/envelope.mjs |
| `REQ-persistence-d4c5c24b` | A coverage upsert affecting zero rows is not reported as recorded. | scripts/lib/store/arch/coverage.mjs |
| `REQ-persistence-d58d8418` | Gate evidence is written as JSON to .audit/last-audit-run.json using the atomic write function by default. | scripts/lib/audit/gate-evidence.mjs |
| `REQ-persistence-d5be4a77` | A nonempty cloud result with no recognizable pattern fails without overwriting the quickfix cache. | scripts/lib/learning/quickfix-stats.mjs |
| `REQ-persistence-d5c57e01` | Evolution saves the revision before registering its bandit arm and appends the experiment after arm registration. | scripts/evolve-prompts.mjs |
| `REQ-persistence-d75d0bf9` | Reposting a persona session without clickPath leaves its existing click_path unchanged. | scripts/lib/store/persona.mjs |
| `REQ-persistence-d78fbd60` | Persisted findings validate when classification is absent or null. | scripts/lib/schemas.mjs |
| `REQ-persistence-d7ee524d` | Permanent debt acceptance updates the entry in place without emitting a resolved event. | scripts/debt-resolve.mjs |
| `REQ-persistence-d85087d0` | Calibration writes require cloud storage, a repository identity, and a parseable computedAt timestamp. | scripts/lib/store/arch/snapshots.mjs |
| `REQ-persistence-d9670d98` | The backend rubric instructs reviewers to flag writes treated as successful without checking rows affected. | scripts/lib/prompt-seeds.mjs |
| `REQ-persistence-da088c28` | Calibration provenance records embedding configuration, composition version, normalizer configuration, prompt version, and probe-set hash. | scripts/lib/arch-memory/calibrate.mjs |
| `REQ-persistence-da9e3843` | The backend rubric instructs reviewers to flag writes that swallow database errors and return success-shaped values without an error signal. | scripts/lib/prompt-seeds.mjs |
| `REQ-persistence-db00bb4d` | Symbol index rows are upserted by refresh ID and definition ID. | scripts/lib/store/arch/symbols.mjs |
| `REQ-persistence-dc9410d8` | Mark-fixed preserves each existing entry's other fields while setting its remediation state to fixed. | scripts/write-ledger-entries.mjs |
| `REQ-persistence-dccf8bc0` | Persisted live nav verification results include the digest of the contract used for verification. | scripts/nav-audit.mjs |
| `REQ-persistence-dd0ce823` | Debt capture writes through persistDebtEntries without using the input ledger path as the debt ledger path. | scripts/debt-auto-capture.mjs |
| `REQ-persistence-de7c79fb` | Architecture map renders and abort stubs are written atomically when their output path is allowed. | scripts/symbol-index/render-mermaid.mjs |
| `REQ-persistence-dec683d4` | When target-path and relevant checks are supplied, copy-forward filtering excludes rows with missing or disowned target paths. | scripts/lib/store/arch/_shared.mjs |
| `REQ-persistence-e06667d4` | Extract validates both output documents before writing either the gaps file or the candidates file. | scripts/requirements.mjs |
| `REQ-persistence-e2f6670e` | A thrown verify item writer is reported as an item persistence failure rather than suppressing the verification report. | scripts/ux-lock-run.mjs |
| `REQ-persistence-e32dd741` | An incident source fingerprint must be a stable 16-character SHA-256 prefix derived from its description, lessons learned, sorted affected paths, and mitigation reference. | scripts/security-memory/parse-strategy.mjs |
| `REQ-persistence-e3f32728` | Ensuring an existing campaign refreshes its config digest without creating a duplicate for the same repository and campaign key. | scripts/lib/store/campaign.mjs |
| `REQ-persistence-e4652c07` | Ledger entry writes use atomic replacement rather than writing directly to the ledger file. | scripts/lib/ledger.mjs |
| `REQ-persistence-e5049e98` | When artifactContext is present, the write schema requires its renderLine key and each attached artifact's character and redaction counts. | scripts/lib/brainstorm/schemas.mjs |
| `REQ-persistence-e55f9ff3` | If the oldest entry cannot be outboxed at admission, it remains queued and the new decision is rejected with null. | scripts/lib/learning/decision-logger.mjs |
| `REQ-persistence-e568b1f0` | Pruning candidates include matching runs completed before the cutoff and matching unfinished runs started before the cutoff. | scripts/lib/store/arch/refresh-runs.mjs |
| `REQ-persistence-e56d5956` | Gate 2C fails for unclaimed files in the tooling tree, except the manifest, the ownership watermark and, while the package.json there names the private audit runtime, that runtime's entries. | scripts/lib/sync-isolation-verify.mjs |
| `REQ-persistence-e6112ee4` | Matched pairs store file paths only in sharedFiles and all shared matching keys in sharedLoci. | scripts/lib/finding-match.mjs |
| `REQ-persistence-e685d9f1` | The debt ledger requires version 1 and validates entries using the persisted debt entry schema. | scripts/lib/schemas.mjs |
| `REQ-persistence-e6a689f2` | An annotation event ID is generated before spooling and reused for the remote write and queued replay. | scripts/lib/upstream/commands.mjs |
| `REQ-persistence-e6a83065` | When an embedding attempt fails but a prior embedding exists, refresh retains the prior embedding and its model and dimension. | scripts/security-memory/refresh-incidents.mjs |
| `REQ-persistence-e84f3190` | Nested objects in JSON-bound evaluation records reject symbol keys, non-enumerable properties and accessors. | scripts/lib/store/model-eval.mjs |
| `REQ-persistence-e8db2086` | All code audit rounds in one loop receive the same run ID and session ID. | scripts/audit-loop.mjs |
| `REQ-persistence-e9a0250d` | Historically valid auditor prompt and extraction-schema identities remain accepted when new identities are added. | scripts/lib/comparison/controls.mjs |
| `REQ-persistence-ea38af0a` | A failed archive of a volatile transcript produces a nonzero exit unless --allow-nondurable is supplied. | scripts/build-audit-transcript.mjs |
| `REQ-persistence-ea39d5d2` | Debt surfaced events are emitted at most once per topic per run, with a match count. | scripts/lib/audit/finding-assembly.mjs |
| `REQ-persistence-eade6583` | A cohort run defaults to attempt 1 when no attempt is supplied. | scripts/lib/store/model-eval.mjs |
| `REQ-persistence-ec7fd6de` | Plan status persistence spellings must be derived from every markdown status in PLAN_STATUS_VOCABULARY plus the legacy abandoned status. | scripts/lib/status-vocabulary.mjs |
| `REQ-persistence-ec9dd96a` | The in-progress journal is removed only after the manifest is written and recovery no longer requires the journal. | scripts/sync-to-repos.mjs |
| `REQ-persistence-ed210e26` | Local event writes compact nonempty string runId and resolvedBy values before schema validation. | scripts/lib/debt-events.mjs |
| `REQ-persistence-eea31538` | Gate 2B accepts a hash-mismatched receipt when its structure verifies against the manifest commit SHA. | scripts/lib/sync-isolation-verify.mjs |
| `REQ-persistence-f06867fd` | Neighbourhood decision telemetry is flushed before the query returns when records are present. | scripts/lib/neighbourhood-query.mjs |
| `REQ-persistence-f1631d84` | Writing an existing topic preserves its original deferredAt and deferredRun values. | scripts/lib/debt-ledger.mjs |
| `REQ-persistence-f173f7f8` | Symbol definitions are upserted by repository, canonical path, symbol name, and kind. | scripts/lib/store/arch/symbols.mjs |
| `REQ-persistence-f1f4af5c` | An incremental refresh copies prior coverage only when its extraction coverage measurement is absent. | scripts/symbol-index/refresh.mjs |
| `REQ-persistence-f317fbb4` | A successfully scored adjudicator arm with a run ID updates its running row to completed with its verdict and metrics. | scripts/lib/model-eval/executors.mjs |
| `REQ-persistence-f382d926` | Normal sync creates missing target directories and bootstraps missing registered references. | scripts/sync-shared-audit-refs.mjs |
| `REQ-persistence-f4addbf1` | EOL repair preserves each repaired migration's applied_at timestamp. | scripts/setup-postgres.mjs |
| `REQ-persistence-f52da863` | Nested Date values in JSON-bound evaluation records must be valid, unmodified Date instances with no own properties. | scripts/lib/store/model-eval.mjs |
| `REQ-persistence-f571d2a0` | Plan-run registration passes the supplied run ID and audit session and round identity to the run-start writer. | scripts/lib/audit/plan-audit-cloud.mjs |
| `REQ-persistence-f6b5f003` | The manifest uses the outbound content hash as the base for a destination successfully written by the sync. | scripts/sync-to-repos.mjs |
| `REQ-persistence-f6d22307` | The backfill leaves version 1 source outcome rows unchanged. | scripts/lib/store/persona-outcomes-hash-backfill.mjs |
| `REQ-persistence-f711d83f` | A shared-config rewrite omits managed keys not present in the desired managed values. | scripts/lib/shared-cloud-config.mjs |
| `REQ-persistence-f7245ba0` | A friction note whose insertion fails is retained in the fallback file for a later drain. | scripts/learning/backfill-outcomes.mjs |
| `REQ-persistence-f72ea126` | When multiple log entries share a snapshot ID, the last entry is returned for that ID. | scripts/lib/bakeoff/log.mjs |
| `REQ-persistence-f75cbd9e` | Annotations can be recorded for issues in any lifecycle state without updating the issue row. | scripts/lib/store/upstream-issues.mjs |
| `REQ-persistence-f7baa488` | Visual contract bootstrap writes a draft contract and only requests forced replacement when --force is supplied. | scripts/visual-audit.mjs |
| `REQ-persistence-f84e322c` | Normal regeneration prunes enumerated destination skill files absent from the corresponding source skill. | scripts/regenerate-skill-copies.mjs |
| `REQ-persistence-f8679d51` | Prune requests aborted runs older than 7 days, transient runs older than 30 days, and weekly checkpoints older than 90 days. | scripts/symbol-index/prune.mjs |
| `REQ-persistence-f89144c9` | Arm seeding reports each arm whose upsert fails or writes zero rows without aborting the remaining seeds. | scripts/lib/store/model-ab.mjs |
| `REQ-persistence-f9bfb087` | Migration records a new ledger entry only after its SQL has executed successfully. | scripts/setup-postgres.mjs |
| `REQ-persistence-fa4870ff` | Importing audit-store-writers populates the writer registry without requiring an explicit registration call. | scripts/lib/audit-store-writers.mjs |
| `REQ-persistence-facc3df2` | Annotations are written to a separate outbox before any remote annotation attempt. | scripts/lib/upstream/commands.mjs |
| `REQ-persistence-fb0c0aec` | Snapshot promotion locking uses a transaction-scoped advisory lock keyed by cohort ID and snapshot ID. | scripts/lib/store/campaign.mjs |
| `REQ-persistence-fcf8cc26` | Clearing a calibration stores a timestamped tombstone that getBandCalibration reads as null. | scripts/lib/store/arch/snapshots.mjs |
| `REQ-persistence-fde3dcb9` | Probe runs disable ledger and cloud recording and run in shadow mode. | scripts/verify-anchor-contract.mjs |
| `REQ-persistence-fdee6224` | Prune processes transient deletion before demoting excess rollback runs. | scripts/symbol-index/prune.mjs |
| `REQ-persistence-fe484649` | An unterminated quickfix JSONL tail is retained for a later drain rather than processed as a complete record. | scripts/learning/backfill-outcomes.mjs |
| `REQ-persistence-ffa03ea3` | Cloud false-positive patterns retain their persisted pattern_value as their suppression identity. | scripts/lib/suppression-policy.mjs |
| `REQ-safety-25a3ec7f` | Outside migration context, statements not classified as read-only pass through schema-realization checking before execution. | scripts/lib/db/query.mjs |
| `REQ-safety-3908fe5b` | The outcomes CLI refuses persistence when valid declared rounds from the flag, result, and filename conflict. | scripts/write-code-outcomes.mjs |
| `REQ-safety-46491336` | Adjudication dry runs do not create worksheets, persist worksheet rows, record verdicts, or call the adjudicator. | scripts/campaign.mjs |
| `REQ-safety-86cd0124` | The harvester writes candidate reports only when --apply is supplied. | scripts/defect-harvest.mjs |
| `REQ-safety-c3c3399c` | Nav bootstrap refuses to overwrite an existing contract unless --force is supplied. | scripts/nav-audit.mjs |
| `REQ-safety-cfd35ca8` | A non-persisting bandit view clones the parent arms and does not save changes through its store. | scripts/bandit.mjs |
| `REQ-safety-f49b09d7` | At capacity, a new decision is admitted only after the oldest decision of its type is successfully written to the outbox. | scripts/lib/learning/decision-logger.mjs |
| `REQ-safety-fcdcbe87` | A failed cloud outcome write does not prevent an attempt to write local outcomes. | scripts/lib/outcome-sync.mjs |

## By file

| File | 🟢 | 🟡 | ⚪ |
|---|--:|--:|--:|
| `scripts/anthropic-ping.mjs` | 1 | 0 | 3 |
| `scripts/arch-coverage-gate.mjs` | 7 | 0 | 3 |
| `scripts/arch-intent-bootstrap.mjs` | 9 | 0 | 3 |
| `scripts/audit-clean.mjs` | 9 | 0 | 3 |
| `scripts/audit-full.mjs` | 7 | 0 | 0 |
| `scripts/audit-loop.mjs` | 14 | 0 | 20 |
| `scripts/audit-metrics.mjs` | 4 | 0 | 6 |
| `scripts/azure-doctor.mjs` | 19 | 0 | 12 |
| `scripts/azure-limits.mjs` | 3 | 0 | 0 |
| `scripts/bakeoff-collect.mjs` | 16 | 2 | 11 |
| `scripts/bandit.mjs` | 7 | 0 | 7 |
| `scripts/brainstorm-round.mjs` | 26 | 2 | 14 |
| `scripts/build-audit-transcript.mjs` | 7 | 0 | 3 |
| `scripts/build-dashboard.mjs` | 7 | 0 | 10 |
| `scripts/build-manifest.mjs` | 8 | 0 | 15 |
| `scripts/build-surfaces-manifest.mjs` | 12 | 0 | 13 |
| `scripts/cache-hitrate-check.mjs` | 11 | 3 | 15 |
| `scripts/campaign.mjs` | 25 | 0 | 14 |
| `scripts/cheap-triager-validate.mjs` | 8 | 0 | 12 |
| `scripts/check-architecture-intent-drift.mjs` | 6 | 0 | 9 |
| `scripts/check-audit-tool-version.mjs` | 3 | 0 | 3 |
| `scripts/check-cli-flags.mjs` | 12 | 0 | 2 |
| `scripts/check-context-drift.mjs` | 19 | 0 | 6 |
| `scripts/check-db-suite-enrolment.mjs` | 4 | 0 | 4 |
| `scripts/check-deps.mjs` | 8 | 0 | 11 |
| `scripts/check-doc-citations.mjs` | 8 | 0 | 3 |
| `scripts/check-docs-placement.mjs` | 4 | 0 | 3 |
| `scripts/check-docs-refs.mjs` | 18 | 0 | 10 |
| `scripts/check-gate-contracts.mjs` | 9 | 0 | 2 |
| `scripts/check-gate-poison-pills.mjs` | 20 | 0 | 3 |
| `scripts/check-isolation-inventory.mjs` | 1 | 0 | 0 |
| `scripts/check-model-freshness.mjs` | 10 | 0 | 11 |
| `scripts/check-npm-run-args.mjs` | 4 | 0 | 5 |
| `scripts/check-plan-status.mjs` | 15 | 0 | 10 |
| `scripts/check-rls.mjs` | 9 | 3 | 1 |
| `scripts/check-setup.mjs` | 17 | 0 | 13 |
| `scripts/check-skill-descriptions.mjs` | 3 | 2 | 6 |
| `scripts/check-skill-refs.mjs` | 2 | 0 | 2 |
| `scripts/check-stale-skill-surface.mjs` | 7 | 0 | 7 |
| `scripts/check-sync.mjs` | 6 | 0 | 6 |
| `scripts/claudemd-lint.mjs` | 5 | 0 | 8 |
| `scripts/context-staleness.mjs` | 4 | 0 | 6 |
| `scripts/cross-skill.mjs` | 3 | 0 | 2 |
| `scripts/db-suites-gate.mjs` | 7 | 0 | 6 |
| `scripts/db-test-container.mjs` | 15 | 0 | 18 |
| `scripts/debt-auto-capture.mjs` | 14 | 0 | 11 |
| `scripts/debt-backfill.mjs` | 4 | 0 | 5 |
| `scripts/debt-budget-check.mjs` | 2 | 0 | 3 |
| `scripts/debt-health-check.mjs` | 2 | 0 | 15 |
| `scripts/debt-pr-comment.mjs` | 4 | 4 | 7 |
| `scripts/debt-resolve.mjs` | 7 | 0 | 2 |
| `scripts/debt-review.mjs` | 13 | 1 | 9 |
| `scripts/defect-harvest.mjs` | 13 | 0 | 6 |
| `scripts/efficacy-lints-check.mjs` | 1 | 2 | 3 |
| `scripts/ensure-branch-protection.mjs` | 4 | 0 | 5 |
| `scripts/evolve-prompts.mjs` | 14 | 2 | 13 |
| `scripts/explain-history.mjs` | 10 | 0 | 12 |
| `scripts/final-review-bakeoff.mjs` | 4 | 0 | 16 |
| `scripts/friction-log.mjs` | 7 | 0 | 4 |
| `scripts/gemini-review.mjs` | 26 | 0 | 25 |
| `scripts/generate-plans-index.mjs` | 7 | 0 | 14 |
| `scripts/grok-effort-preflight.mjs` | 12 | 0 | 4 |
| `scripts/install-git-hooks.mjs` | 4 | 0 | 0 |
| `scripts/install-prepush-hook.mjs` | 29 | 0 | 22 |
| `scripts/install-skills.mjs` | 15 | 0 | 14 |
| `scripts/knip-gate.mjs` | 4 | 0 | 9 |
| `scripts/learning-store.mjs` | 1 | 0 | 1 |
| `scripts/learning/backfill-outcomes.mjs` | 23 | 6 | 23 |
| `scripts/learning/replay.mjs` | 9 | 0 | 15 |
| `scripts/learning/weekly-review.mjs` | 13 | 1 | 11 |
| `scripts/ledger-decompose.mjs` | 5 | 0 | 12 |
| `scripts/lib/adjudication-worksheet.mjs` | 0 | 0 | 3 |
| `scripts/lib/anthropic-client.mjs` | 29 | 0 | 16 |
| `scripts/lib/arch-intent/adapter-contract.mjs` | 11 | 0 | 9 |
| `scripts/lib/arch-intent/adapters/java.mjs` | 0 | 0 | 6 |
| `scripts/lib/arch-intent/adapters/js-ts.mjs` | 1 | 0 | 3 |
| `scripts/lib/arch-intent/adapters/postgres.mjs` | 1 | 0 | 6 |
| `scripts/lib/arch-intent/adapters/python.mjs` | 9 | 0 | 2 |
| `scripts/lib/arch-intent/domain-resolver.mjs` | 0 | 0 | 5 |
| `scripts/lib/arch-intent/errors.mjs` | 0 | 0 | 0 |
| `scripts/lib/arch-intent/intent-doc-parser.mjs` | 0 | 0 | 0 |
| `scripts/lib/arch-intent/load-config.mjs` | 2 | 0 | 0 |
| `scripts/lib/arch-intent/semantic-validator.mjs` | 0 | 0 | 5 |
| `scripts/lib/arch-memory/background-calibration.mjs` | 0 | 0 | 6 |
| `scripts/lib/arch-memory/calibrate.mjs` | 31 | 0 | 13 |
| `scripts/lib/arch-memory/json-cache.mjs` | 0 | 0 | 4 |
| `scripts/lib/arch-memory/normalize-intent.mjs` | 3 | 1 | 9 |
| `scripts/lib/arch-render.mjs` | 25 | 0 | 21 |
| `scripts/lib/arm-eval/capture-trigger.mjs` | 3 | 0 | 6 |
| `scripts/lib/arm-eval/cross-checks.mjs` | 0 | 0 | 3 |
| `scripts/lib/arm-eval/decision.mjs` | 0 | 0 | 9 |
| `scripts/lib/arm-eval/experiments.mjs` | 1 | 0 | 1 |
| `scripts/lib/arm-eval/export.mjs` | 0 | 0 | 3 |
| `scripts/lib/arm-eval/intent-context.mjs` | 3 | 0 | 8 |
| `scripts/lib/arm-eval/judge.mjs` | 11 | 0 | 9 |
| `scripts/lib/arm-eval/plan-seed.mjs` | 2 | 0 | 0 |
| `scripts/lib/arm-eval/producers/_shared.mjs` | 0 | 0 | 0 |
| `scripts/lib/arm-eval/producers/brainstorm.mjs` | 9 | 0 | 0 |
| `scripts/lib/arm-eval/producers/model-call.mjs` | 5 | 0 | 6 |
| `scripts/lib/arm-eval/producers/plan.mjs` | 5 | 0 | 0 |
| `scripts/lib/arm-eval/run.mjs` | 10 | 0 | 3 |
| `scripts/lib/arm-eval/toggle.mjs` | 7 | 0 | 2 |
| `scripts/lib/assert-repo-root.mjs` | 8 | 0 | 0 |
| `scripts/lib/ast.mjs` | 3 | 0 | 0 |
| `scripts/lib/audit-arms.mjs` | 5 | 0 | 0 |
| `scripts/lib/audit-scope.mjs` | 24 | 0 | 16 |
| `scripts/lib/audit-shadow.mjs` | 17 | 0 | 21 |
| `scripts/lib/audit-store-writers.mjs` | 8 | 0 | 9 |
| `scripts/lib/audit/adjacency-compose.mjs` | 4 | 0 | 4 |
| `scripts/lib/audit/adjacency-detector.mjs` | 10 | 0 | 8 |
| `scripts/lib/audit/adjacency-pass.mjs` | 5 | 0 | 8 |
| `scripts/lib/audit/adjacency-report.mjs` | 13 | 0 | 5 |
| `scripts/lib/audit/adjacency-state.mjs` | 5 | 2 | 2 |
| `scripts/lib/audit/architecture-pass.mjs` | 11 | 0 | 4 |
| `scripts/lib/audit/candidate-envelope.mjs` | 1 | 0 | 7 |
| `scripts/lib/audit/control-markers.mjs` | 2 | 0 | 0 |
| `scripts/lib/audit/convergence.mjs` | 8 | 0 | 8 |
| `scripts/lib/audit/cost-budget.mjs` | 1 | 0 | 5 |
| `scripts/lib/audit/deferral-classifier.mjs` | 1 | 0 | 9 |
| `scripts/lib/audit/detector.mjs` | 11 | 0 | 3 |
| `scripts/lib/audit/diff-path-map.mjs` | 10 | 2 | 7 |
| `scripts/lib/audit/diff-scope-resolver.mjs` | 12 | 0 | 6 |
| `scripts/lib/audit/discovery-diff-scope.mjs` | 5 | 0 | 1 |
| `scripts/lib/audit/discovery-fallback.mjs` | 2 | 0 | 2 |
| `scripts/lib/audit/discovery-portfolio.mjs` | 1 | 0 | 6 |
| `scripts/lib/audit/discovery-prompts.mjs` | 0 | 0 | 8 |
| `scripts/lib/audit/duplication-detector.mjs` | 8 | 0 | 10 |
| `scripts/lib/audit/duplication-pass.mjs` | 11 | 0 | 22 |
| `scripts/lib/audit/duplication-report.mjs` | 13 | 0 | 8 |
| `scripts/lib/audit/event-wiring-pass.mjs` | 5 | 0 | 5 |
| `scripts/lib/audit/evidence-triage.mjs` | 0 | 0 | 21 |
| `scripts/lib/audit/file-coverage.mjs` | 15 | 0 | 11 |
| `scripts/lib/audit/final-adjudication.mjs` | 11 | 0 | 16 |
| `scripts/lib/audit/finalization-contract.mjs` | 2 | 0 | 4 |
| `scripts/lib/audit/finding-assembly.mjs` | 26 | 0 | 18 |
| `scripts/lib/audit/finding-grounding.mjs` | 3 | 0 | 9 |
| `scripts/lib/audit/finding-verification.mjs` | 18 | 2 | 15 |
| `scripts/lib/audit/findings-pipeline.mjs` | 21 | 0 | 7 |
| `scripts/lib/audit/gate-evidence.mjs` | 8 | 0 | 0 |
| `scripts/lib/audit/glob-match.mjs` | 0 | 0 | 1 |
| `scripts/lib/audit/gpt-sentinel-trigger.mjs` | 3 | 0 | 17 |
| `scripts/lib/audit/legacy-production-audit.mjs` | 12 | 0 | 8 |
| `scripts/lib/audit/llm-helpers.mjs` | 12 | 0 | 8 |
| `scripts/lib/audit/malformed-details.mjs` | 0 | 0 | 4 |
| `scripts/lib/audit/map-reduce-scheduler.mjs` | 12 | 0 | 14 |
| `scripts/lib/audit/orphan-introduced.mjs` | 7 | 0 | 3 |
| `scripts/lib/audit/orphan-metrics.mjs` | 5 | 0 | 11 |
| `scripts/lib/audit/orphan-pass.mjs` | 7 | 0 | 5 |
| `scripts/lib/audit/pass-result-cache.mjs` | 4 | 0 | 3 |
| `scripts/lib/audit/plan-audit-cloud.mjs` | 12 | 0 | 8 |
| `scripts/lib/audit/prompt-builder.mjs` | 0 | 0 | 8 |
| `scripts/lib/audit/provider-readiness.mjs` | 1 | 0 | 3 |
| `scripts/lib/audit/review-effort-event.mjs` | 0 | 0 | 2 |
| `scripts/lib/audit/run-finalization.mjs` | 13 | 0 | 11 |
| `scripts/lib/audit/run-persistence.mjs` | 18 | 1 | 17 |
| `scripts/lib/audit/run-telemetry.mjs` | 2 | 0 | 24 |
| `scripts/lib/audit/stage0-debt-routing.mjs` | 5 | 0 | 6 |
| `scripts/lib/audit/stage0-relevance-context.mjs` | 2 | 0 | 11 |
| `scripts/lib/audit/stage1-triage.mjs` | 10 | 0 | 12 |
| `scripts/lib/audit/stage1-triager-resolver.mjs` | 0 | 0 | 3 |
| `scripts/lib/audit/tiered-model-selection.mjs` | 3 | 0 | 3 |
| `scripts/lib/audit/tiered-pipeline.mjs` | 11 | 0 | 9 |
| `scripts/lib/audit/tiered-provider-calls.mjs` | 6 | 0 | 4 |
| `scripts/lib/audit/tiered-shadow-compare.mjs` | 1 | 0 | 18 |
| `scripts/lib/audit/tiered-shadow-contract-digest.mjs` | 3 | 1 | 4 |
| `scripts/lib/audit/tiered-shadow-summary.mjs` | 13 | 0 | 9 |
| `scripts/lib/audit/time-utils.mjs` | 0 | 0 | 0 |
| `scripts/lib/audit/transcript.mjs` | 12 | 0 | 20 |
| `scripts/lib/audit/usage-event.mjs` | 6 | 3 | 4 |
| `scripts/lib/audit/wave-eligibility.mjs` | 3 | 0 | 1 |
| `scripts/lib/azure-throttle.mjs` | 1 | 0 | 3 |
| `scripts/lib/azure/embed-discovery.mjs` | 7 | 1 | 9 |
| `scripts/lib/backfill-parser.mjs` | 0 | 0 | 3 |
| `scripts/lib/bakeoff/arms.mjs` | 5 | 0 | 11 |
| `scripts/lib/bakeoff/log.mjs` | 5 | 0 | 4 |
| `scripts/lib/bakeoff/module-contract.mjs` | 1 | 0 | 4 |
| `scripts/lib/bakeoff/progress.mjs` | 5 | 0 | 4 |
| `scripts/lib/bakeoff/scope.mjs` | 3 | 0 | 1 |
| `scripts/lib/bakeoff/spawn.mjs` | 8 | 2 | 7 |
| `scripts/lib/bakeoff/summary.mjs` | 17 | 0 | 17 |
| `scripts/lib/brainstorm/arch-context.mjs` | 1 | 0 | 4 |
| `scripts/lib/brainstorm/artifact-context.mjs` | 2 | 0 | 13 |
| `scripts/lib/brainstorm/debate-prompt.mjs` | 0 | 0 | 3 |
| `scripts/lib/brainstorm/depth-config.mjs` | 22 | 0 | 11 |
| `scripts/lib/brainstorm/gemini-adapter.mjs` | 5 | 0 | 3 |
| `scripts/lib/brainstorm/id-validator.mjs` | 1 | 0 | 0 |
| `scripts/lib/brainstorm/insight-store.mjs` | 3 | 0 | 8 |
| `scripts/lib/brainstorm/openai-adapter.mjs` | 11 | 3 | 3 |
| `scripts/lib/brainstorm/policy-context.mjs` | 5 | 0 | 4 |
| `scripts/lib/brainstorm/pricing.mjs` | 0 | 0 | 8 |
| `scripts/lib/brainstorm/prompt.mjs` | 0 | 0 | 0 |
| `scripts/lib/brainstorm/provider-limits.mjs` | 3 | 0 | 1 |
| `scripts/lib/brainstorm/resume-context.mjs` | 0 | 0 | 5 |
| `scripts/lib/brainstorm/schemas.mjs` | 6 | 0 | 1 |
| `scripts/lib/brainstorm/session-store.mjs` | 12 | 0 | 8 |
| `scripts/lib/branch-protection.mjs` | 1 | 0 | 0 |
| `scripts/lib/browser/perceivable.mjs` | 1 | 0 | 4 |
| `scripts/lib/campaign/adjudicate.mjs` | 18 | 0 | 8 |
| `scripts/lib/campaign/cited-source.mjs` | 8 | 0 | 17 |
| `scripts/lib/campaign/config.mjs` | 7 | 0 | 7 |
| `scripts/lib/campaign/lock.mjs` | 2 | 0 | 8 |
| `scripts/lib/campaign/promote.mjs` | 13 | 0 | 15 |
| `scripts/lib/campaign/verdict.mjs` | 13 | 0 | 15 |
| `scripts/lib/canonical-hash.mjs` | 2 | 0 | 3 |
| `scripts/lib/claudemd/autofix.mjs` | 7 | 0 | 8 |
| `scripts/lib/claudemd/doc-similarity.mjs` | 0 | 0 | 1 |
| `scripts/lib/claudemd/file-scanner.mjs` | 2 | 0 | 2 |
| `scripts/lib/claudemd/ref-checker.mjs` | 1 | 0 | 0 |
| `scripts/lib/claudemd/rules.mjs` | 0 | 0 | 6 |
| `scripts/lib/claudemd/sarif-formatter.mjs` | 0 | 0 | 0 |
| `scripts/lib/cli-io.mjs` | 11 | 0 | 9 |
| `scripts/lib/code-analysis.mjs` | 7 | 0 | 8 |
| `scripts/lib/command-input.mjs` | 4 | 0 | 0 |
| `scripts/lib/commit-trailers.mjs` | 28 | 0 | 12 |
| `scripts/lib/comparison/arms.mjs` | 8 | 0 | 0 |
| `scripts/lib/comparison/controls.mjs` | 12 | 0 | 7 |
| `scripts/lib/concurrency.mjs` | 0 | 0 | 3 |
| `scripts/lib/config.mjs` | 29 | 0 | 16 |
| `scripts/lib/consumer-repos.mjs` | 25 | 0 | 10 |
| `scripts/lib/context-staleness.mjs` | 5 | 0 | 6 |
| `scripts/lib/context.mjs` | 9 | 0 | 14 |
| `scripts/lib/coverage-schema.mjs` | 0 | 0 | 18 |
| `scripts/lib/cycle/topology.mjs` | 0 | 0 | 4 |
| `scripts/lib/dashboard/anchors.mjs` | 0 | 0 | 0 |
| `scripts/lib/dashboard/audit-run-presenter.mjs` | 1 | 0 | 3 |
| `scripts/lib/dashboard/author-tier-agg.mjs` | 0 | 0 | 2 |
| `scripts/lib/dashboard/collect-audit-run.mjs` | 9 | 0 | 1 |
| `scripts/lib/dashboard/collect-campaigns.mjs` | 4 | 0 | 14 |
| `scripts/lib/dashboard/collect-cli.mjs` | 5 | 0 | 4 |
| `scripts/lib/dashboard/collect-nav.mjs` | 2 | 0 | 1 |
| `scripts/lib/dashboard/collect-purposes.mjs` | 0 | 0 | 5 |
| `scripts/lib/dashboard/collect-reference.mjs` | 17 | 0 | 20 |
| `scripts/lib/dashboard/collect-telemetry.mjs` | 25 | 1 | 13 |
| `scripts/lib/dashboard/collect-visual.mjs` | 0 | 0 | 1 |
| `scripts/lib/dashboard/helpers.mjs` | 2 | 0 | 0 |
| `scripts/lib/dashboard/load-assets.mjs` | 0 | 0 | 2 |
| `scripts/lib/dashboard/render.mjs` | 8 | 0 | 1 |
| `scripts/lib/dashboard/schema.mjs` | 24 | 0 | 22 |
| `scripts/lib/dashboard/sections/architecture.mjs` | 5 | 0 | 7 |
| `scripts/lib/dashboard/sections/audit-effectiveness.mjs` | 0 | 0 | 0 |
| `scripts/lib/dashboard/sections/audit-run-detail.mjs` | 3 | 0 | 1 |
| `scripts/lib/dashboard/sections/audit-runs.mjs` | 0 | 0 | 3 |
| `scripts/lib/dashboard/sections/author-tier.mjs` | 0 | 0 | 0 |
| `scripts/lib/dashboard/sections/campaigns.mjs` | 4 | 0 | 12 |
| `scripts/lib/dashboard/sections/cli.mjs` | 0 | 0 | 6 |
| `scripts/lib/dashboard/sections/flows.mjs` | 0 | 0 | 0 |
| `scripts/lib/dashboard/sections/learning.mjs` | 0 | 0 | 0 |
| `scripts/lib/dashboard/sections/model-ab.mjs` | 0 | 0 | 2 |
| `scripts/lib/dashboard/sections/nav-audit.mjs` | 0 | 0 | 2 |
| `scripts/lib/dashboard/sections/persona-tests.mjs` | 1 | 0 | 6 |
| `scripts/lib/dashboard/sections/plans.mjs` | 0 | 0 | 3 |
| `scripts/lib/dashboard/sections/prompt-variants.mjs` | 0 | 0 | 0 |
| `scripts/lib/dashboard/sections/purpose-health.mjs` | 0 | 0 | 0 |
| `scripts/lib/dashboard/sections/purpose.mjs` | 0 | 0 | 3 |
| `scripts/lib/dashboard/sections/requirements.mjs` | 0 | 0 | 0 |
| `scripts/lib/dashboard/sections/security.mjs` | 0 | 0 | 0 |
| `scripts/lib/dashboard/sections/ship-health.mjs` | 2 | 0 | 3 |
| `scripts/lib/dashboard/sections/skills.mjs` | 0 | 0 | 1 |
| `scripts/lib/dashboard/sections/start-here.mjs` | 0 | 0 | 1 |
| `scripts/lib/dashboard/sections/tiered-shadow.mjs` | 3 | 0 | 1 |
| `scripts/lib/dashboard/sections/visual-audit.mjs` | 0 | 0 | 2 |
| `scripts/lib/dashboard/serve.mjs` | 7 | 0 | 5 |
| `scripts/lib/db/client.mjs` | 19 | 0 | 17 |
| `scripts/lib/db/errors.mjs` | 4 | 0 | 9 |
| `scripts/lib/db/query.mjs` | 12 | 0 | 9 |
| `scripts/lib/db/rpc.mjs` | 8 | 0 | 9 |
| `scripts/lib/db/schema-realization.mjs` | 12 | 0 | 9 |
| `scripts/lib/debt-capture.mjs` | 9 | 1 | 8 |
| `scripts/lib/debt-events.mjs` | 9 | 0 | 5 |
| `scripts/lib/debt-git-history.mjs` | 3 | 0 | 7 |
| `scripts/lib/debt-ledger.mjs` | 24 | 0 | 18 |
| `scripts/lib/debt-memory.mjs` | 8 | 0 | 7 |
| `scripts/lib/debt-review-helpers.mjs` | 7 | 0 | 10 |
| `scripts/lib/dependency-identity.mjs` | 5 | 0 | 4 |
| `scripts/lib/device-presets.mjs` | 6 | 2 | 5 |
| `scripts/lib/diff-annotation.mjs` | 9 | 0 | 9 |
| `scripts/lib/diff-scope-admission.mjs` | 4 | 0 | 3 |
| `scripts/lib/doc-citations.mjs` | 13 | 0 | 9 |
| `scripts/lib/doc-sections.mjs` | 0 | 0 | 6 |
| `scripts/lib/duplicate-justification-pragma.mjs` | 14 | 0 | 10 |
| `scripts/lib/durable-write.mjs` | 25 | 0 | 8 |
| `scripts/lib/efficacy-lints.mjs` | 12 | 0 | 6 |
| `scripts/lib/embed-text.mjs` | 3 | 0 | 9 |
| `scripts/lib/env-setting.mjs` | 11 | 0 | 3 |
| `scripts/lib/file-io.mjs` | 17 | 0 | 29 |
| `scripts/lib/file-lock.mjs` | 10 | 0 | 7 |
| `scripts/lib/file-store.mjs` | 1 | 0 | 5 |
| `scripts/lib/file-taxonomy.mjs` | 5 | 0 | 9 |
| `scripts/lib/final-review-credit.mjs` | 7 | 2 | 13 |
| `scripts/lib/final-review/envelope.mjs` | 13 | 0 | 8 |
| `scripts/lib/final-review/gap-projection.mjs` | 6 | 0 | 2 |
| `scripts/lib/final-review/scope.mjs` | 10 | 0 | 10 |
| `scripts/lib/finalize-outcomes.mjs` | 10 | 0 | 7 |
| `scripts/lib/find-rmsync-sites.mjs` | 3 | 0 | 2 |
| `scripts/lib/finding-match.mjs` | 16 | 0 | 3 |
| `scripts/lib/findings-format.mjs` | 1 | 0 | 4 |
| `scripts/lib/findings-outcomes.mjs` | 0 | 0 | 1 |
| `scripts/lib/findings-tracker.mjs` | 1 | 0 | 7 |
| `scripts/lib/findings.mjs` | 1 | 0 | 2 |
| `scripts/lib/fit-check/detect.mjs` | 3 | 0 | 2 |
| `scripts/lib/fit-check/rules.mjs` | 5 | 0 | 3 |
| `scripts/lib/friction/breadcrumb.mjs` | 4 | 0 | 6 |
| `scripts/lib/friction/commands.mjs` | 0 | 0 | 10 |
| `scripts/lib/gate-honesty/loader.mjs` | 0 | 0 | 3 |
| `scripts/lib/gate-honesty/oracles.mjs` | 9 | 0 | 22 |
| `scripts/lib/gate-honesty/ratchet.mjs` | 2 | 0 | 2 |
| `scripts/lib/gate-honesty/schema.mjs` | 11 | 0 | 12 |
| `scripts/lib/gate-honesty/verb-pattern.mjs` | 1 | 0 | 1 |
| `scripts/lib/gemini-usage.mjs` | 2 | 0 | 6 |
| `scripts/lib/git-env-sanitize.mjs` | 4 | 0 | 1 |
| `scripts/lib/git-lock-retry.mjs` | 0 | 0 | 2 |
| `scripts/lib/glob-match.mjs` | 1 | 0 | 4 |
| `scripts/lib/import-binding.mjs` | 2 | 0 | 5 |
| `scripts/lib/install/conflict-detector.mjs` | 1 | 0 | 0 |
| `scripts/lib/install/deps.mjs` | 15 | 0 | 4 |
| `scripts/lib/install/legacy-surfaces.mjs` | 0 | 0 | 6 |
| `scripts/lib/install/prompt.mjs` | 0 | 0 | 0 |
| `scripts/lib/install/receipt.mjs` | 0 | 0 | 4 |
| `scripts/lib/install/safe-destination.mjs` | 4 | 0 | 8 |
| `scripts/lib/install/surface-paths.mjs` | 0 | 0 | 6 |
| `scripts/lib/install/transaction.mjs` | 21 | 2 | 17 |
| `scripts/lib/language-profiles.mjs` | 15 | 0 | 13 |
| `scripts/lib/learning/author-tier-observation.mjs` | 0 | 0 | 6 |
| `scripts/lib/learning/beta-posterior.mjs` | 0 | 0 | 5 |
| `scripts/lib/learning/cold-start.mjs` | 1 | 0 | 0 |
| `scripts/lib/learning/decision-logger.mjs` | 14 | 0 | 20 |
| `scripts/lib/learning/quickfix-stats.mjs` | 9 | 0 | 10 |
| `scripts/lib/learning/replay.mjs` | 6 | 0 | 14 |
| `scripts/lib/learning/stats.mjs` | 0 | 0 | 1 |
| `scripts/lib/ledger.mjs` | 22 | 0 | 27 |
| `scripts/lib/lint/on-conflict.mjs` | 6 | 0 | 10 |
| `scripts/lib/linter.mjs` | 21 | 0 | 17 |
| `scripts/lib/llm-auditor.mjs` | 0 | 0 | 0 |
| `scripts/lib/llm-wrappers.mjs` | 3 | 0 | 5 |
| `scripts/lib/load-shared-env.mjs` | 12 | 0 | 6 |
| `scripts/lib/markdown-fence-tracker.mjs` | 1 | 0 | 4 |
| `scripts/lib/memory-paths.mjs` | 8 | 0 | 8 |
| `scripts/lib/model-ab-decision.mjs` | 14 | 0 | 11 |
| `scripts/lib/model-eval/adjudicator-executor.mjs` | 6 | 1 | 1 |
| `scripts/lib/model-eval/arm-generation.mjs` | 10 | 0 | 10 |
| `scripts/lib/model-eval/blind-judge.mjs` | 1 | 0 | 10 |
| `scripts/lib/model-eval/cli-shared.mjs` | 2 | 0 | 0 |
| `scripts/lib/model-eval/config/schema.mjs` | 0 | 0 | 3 |
| `scripts/lib/model-eval/contracts.mjs` | 3 | 0 | 3 |
| `scripts/lib/model-eval/cost.mjs` | 7 | 0 | 9 |
| `scripts/lib/model-eval/deterministic-scorer.mjs` | 3 | 0 | 9 |
| `scripts/lib/model-eval/egress-path-scan.mjs` | 0 | 0 | 2 |
| `scripts/lib/model-eval/executors.mjs` | 17 | 0 | 7 |
| `scripts/lib/model-eval/finalize-shadow-eval.mjs` | 4 | 0 | 14 |
| `scripts/lib/model-eval/known-defect-corpus.mjs` | 4 | 0 | 12 |
| `scripts/lib/model-eval/manifest-driver.mjs` | 6 | 0 | 8 |
| `scripts/lib/model-eval/provider-adapter.mjs` | 6 | 0 | 9 |
| `scripts/lib/model-eval/route-catalog.mjs` | 16 | 0 | 13 |
| `scripts/lib/model-eval/shadow-overlap.mjs` | 3 | 0 | 3 |
| `scripts/lib/model-eval/structured-extractor.mjs` | 12 | 0 | 5 |
| `scripts/lib/model-eval/verdict.mjs` | 17 | 0 | 7 |
| `scripts/lib/model-pricing.mjs` | 24 | 0 | 8 |
| `scripts/lib/model-resolver.mjs` | 14 | 0 | 16 |
| `scripts/lib/module-graph.mjs` | 4 | 0 | 11 |
| `scripts/lib/nav/adapters/index.mjs` | 0 | 0 | 3 |
| `scripts/lib/nav/adapters/next-file.mjs` | 1 | 0 | 4 |
| `scripts/lib/nav/adapters/react-router.mjs` | 4 | 0 | 0 |
| `scripts/lib/nav/adapters/vanilla-switchview.mjs` | 0 | 0 | 0 |
| `scripts/lib/nav/approot.mjs` | 1 | 0 | 0 |
| `scripts/lib/nav/ast-lite.mjs` | 0 | 0 | 0 |
| `scripts/lib/nav/ast.mjs` | 0 | 0 | 2 |
| `scripts/lib/nav/bootstrap-draft.mjs` | 2 | 0 | 7 |
| `scripts/lib/nav/contract.mjs` | 0 | 0 | 6 |
| `scripts/lib/nav/drift.mjs` | 0 | 0 | 5 |
| `scripts/lib/nav/envelope.mjs` | 2 | 0 | 0 |
| `scripts/lib/nav/extract.mjs` | 6 | 0 | 9 |
| `scripts/lib/nav/findings.mjs` | 0 | 0 | 15 |
| `scripts/lib/nav/live-attribution.mjs` | 0 | 0 | 5 |
| `scripts/lib/nav/model.mjs` | 4 | 2 | 3 |
| `scripts/lib/nav/normalize.mjs` | 1 | 0 | 3 |
| `scripts/lib/nav/persona-seed.mjs` | 0 | 0 | 4 |
| `scripts/lib/nav/render.mjs` | 0 | 0 | 0 |
| `scripts/lib/nav/schema.mjs` | 0 | 0 | 4 |
| `scripts/lib/nav/verify-store.mjs` | 1 | 0 | 3 |
| `scripts/lib/nav/verify.mjs` | 14 | 0 | 19 |
| `scripts/lib/neighbourhood-query.mjs` | 26 | 0 | 14 |
| `scripts/lib/node-modules-resolver.mjs` | 3 | 0 | 0 |
| `scripts/lib/npm-script-enumerator.mjs` | 2 | 0 | 4 |
| `scripts/lib/observed-deps.mjs` | 12 | 2 | 11 |
| `scripts/lib/openai-client.mjs` | 9 | 0 | 4 |
| `scripts/lib/openai-responses-capability.mjs` | 3 | 0 | 2 |
| `scripts/lib/oss-call-policy.mjs` | 0 | 0 | 4 |
| `scripts/lib/oss-structured-output.mjs` | 2 | 0 | 6 |
| `scripts/lib/outbox-envelope.mjs` | 1 | 0 | 11 |
| `scripts/lib/outcome-sync.mjs` | 12 | 0 | 5 |
| `scripts/lib/owner-resolver.mjs` | 1 | 0 | 4 |
| `scripts/lib/path-validation.mjs` | 10 | 4 | 15 |
| `scripts/lib/persona-test/canary.mjs` | 1 | 0 | 5 |
| `scripts/lib/persona-test/consistency.mjs` | 1 | 0 | 22 |
| `scripts/lib/persona-test/ledger.mjs` | 0 | 0 | 7 |
| `scripts/lib/persona-test/manifest-resolver.mjs` | 0 | 0 | 5 |
| `scripts/lib/persona-test/schemas.mjs` | 2 | 0 | 4 |
| `scripts/lib/persona-test/semantic-compare.mjs` | 0 | 0 | 8 |
| `scripts/lib/persona-test/session-id.mjs` | 0 | 0 | 4 |
| `scripts/lib/persona/audit-correlator.mjs` | 9 | 0 | 12 |
| `scripts/lib/plan-criteria-parser.mjs` | 6 | 1 | 3 |
| `scripts/lib/plan-fp-tracker.mjs` | 0 | 0 | 3 |
| `scripts/lib/plan-paths.mjs` | 23 | 0 | 12 |
| `scripts/lib/plan-status.mjs` | 10 | 0 | 8 |
| `scripts/lib/playwright-runner.mjs` | 10 | 0 | 4 |
| `scripts/lib/prepush-sandbox-cleanup.mjs` | 9 | 0 | 14 |
| `scripts/lib/preview-gate-vocabulary.mjs` | 1 | 0 | 2 |
| `scripts/lib/prompt-registry.mjs` | 3 | 0 | 3 |
| `scripts/lib/prompt-seeds.mjs` | 14 | 0 | 9 |
| `scripts/lib/push-range.mjs` | 9 | 0 | 10 |
| `scripts/lib/quickfix-patterns.mjs` | 21 | 1 | 17 |
| `scripts/lib/quickfix-policy.mjs` | 2 | 0 | 0 |
| `scripts/lib/redact.mjs` | 0 | 0 | 3 |
| `scripts/lib/remove-legacy-synced.mjs` | 7 | 0 | 9 |
| `scripts/lib/repo-context.mjs` | 6 | 0 | 8 |
| `scripts/lib/repo-identity.mjs` | 4 | 0 | 0 |
| `scripts/lib/repo-inventory.mjs` | 6 | 0 | 4 |
| `scripts/lib/repo-scope.mjs` | 5 | 0 | 9 |
| `scripts/lib/repo-stack.mjs` | 4 | 0 | 14 |
| `scripts/lib/requirements/context.mjs` | 13 | 0 | 7 |
| `scripts/lib/requirements/extract.mjs` | 14 | 0 | 9 |
| `scripts/lib/requirements/gap-challenge.mjs` | 10 | 1 | 4 |
| `scripts/lib/requirements/ledger.mjs` | 19 | 0 | 9 |
| `scripts/lib/requirements/llm-json.mjs` | 0 | 0 | 2 |
| `scripts/lib/requirements/render.mjs` | 1 | 0 | 5 |
| `scripts/lib/requirements/schema.mjs` | 13 | 2 | 9 |
| `scripts/lib/retry-transient-fs.mjs` | 0 | 0 | 4 |
| `scripts/lib/rng.mjs` | 0 | 0 | 4 |
| `scripts/lib/robustness.mjs` | 13 | 2 | 27 |
| `scripts/lib/rule-metadata.mjs` | 1 | 0 | 4 |
| `scripts/lib/sanitizer.mjs` | 3 | 3 | 18 |
| `scripts/lib/schemas-install.mjs` | 0 | 0 | 4 |
| `scripts/lib/schemas.mjs` | 63 | 0 | 47 |
| `scripts/lib/secret-patterns.mjs` | 3 | 0 | 10 |
| `scripts/lib/security/predicates.mjs` | 13 | 0 | 6 |
| `scripts/lib/security/sarif.mjs` | 14 | 0 | 18 |
| `scripts/lib/security/secret-classifier.mjs` | 5 | 0 | 4 |
| `scripts/lib/security/triage-router.mjs` | 3 | 0 | 5 |
| `scripts/lib/semantic-suppression.mjs` | 8 | 0 | 26 |
| `scripts/lib/sensitive-egress-gate.mjs` | 7 | 3 | 5 |
| `scripts/lib/sensitive-paths.mjs` | 11 | 0 | 6 |
| `scripts/lib/shared-cloud-config.mjs` | 23 | 2 | 22 |
| `scripts/lib/shell-quote.mjs` | 1 | 0 | 2 |
| `scripts/lib/skill-description-lint.mjs` | 7 | 0 | 3 |
| `scripts/lib/skill-packaging.mjs` | 2 | 0 | 3 |
| `scripts/lib/skill-recommender.mjs` | 0 | 0 | 5 |
| `scripts/lib/skill-refs-parser.mjs` | 4 | 0 | 14 |
| `scripts/lib/skill-surface-identity.mjs` | 5 | 0 | 11 |
| `scripts/lib/skills-index.mjs` | 8 | 0 | 3 |
| `scripts/lib/solo-control/cheap-triager-validate.mjs` | 2 | 0 | 7 |
| `scripts/lib/solo-control/cluster-propose.mjs` | 0 | 0 | 8 |
| `scripts/lib/solo-control/scoring.mjs` | 10 | 0 | 12 |
| `scripts/lib/solo-control/stratified-sample.mjs` | 0 | 0 | 5 |
| `scripts/lib/status-vocabulary.mjs` | 1 | 0 | 0 |
| `scripts/lib/store/arch-memory.mjs` | 0 | 0 | 0 |
| `scripts/lib/store/arch/_shared.mjs` | 4 | 0 | 3 |
| `scripts/lib/store/arch/coverage.mjs` | 10 | 0 | 7 |
| `scripts/lib/store/arch/domain-summaries.mjs` | 0 | 0 | 4 |
| `scripts/lib/store/arch/imports.mjs` | 9 | 4 | 6 |
| `scripts/lib/store/arch/neighbourhood.mjs` | 3 | 0 | 2 |
| `scripts/lib/store/arch/refresh-runs.mjs` | 18 | 0 | 4 |
| `scripts/lib/store/arch/snapshots.mjs` | 13 | 3 | 12 |
| `scripts/lib/store/arch/symbols.mjs` | 16 | 1 | 18 |
| `scripts/lib/store/arm-eval.mjs` | 1 | 0 | 4 |
| `scripts/lib/store/bandit-fp.mjs` | 0 | 2 | 16 |
| `scripts/lib/store/campaign.mjs` | 58 | 1 | 32 |
| `scripts/lib/store/debt.mjs` | 10 | 0 | 13 |
| `scripts/lib/store/friction.mjs` | 1 | 0 | 4 |
| `scripts/lib/store/learning-decisions.mjs` | 7 | 0 | 11 |
| `scripts/lib/store/model-ab.mjs` | 31 | 0 | 17 |
| `scripts/lib/store/model-eval.mjs` | 21 | 0 | 16 |
| `scripts/lib/store/nav-audit.mjs` | 4 | 0 | 4 |
| `scripts/lib/store/persona-outcomes-hash-backfill.mjs` | 9 | 0 | 9 |
| `scripts/lib/store/persona-outcomes.mjs` | 10 | 2 | 16 |
| `scripts/lib/store/persona.mjs` | 24 | 0 | 19 |
| `scripts/lib/store/plans-ship.mjs` | 0 | 0 | 2 |
| `scripts/lib/store/purpose-health.mjs` | 0 | 2 | 6 |
| `scripts/lib/store/repo.mjs` | 5 | 0 | 14 |
| `scripts/lib/store/runs-findings.mjs` | 0 | 0 | 0 |
| `scripts/lib/store/security.mjs` | 6 | 0 | 6 |
| `scripts/lib/store/tiered-shadow.mjs` | 5 | 0 | 10 |
| `scripts/lib/store/upstream-issues.mjs` | 15 | 0 | 17 |
| `scripts/lib/subprocess.mjs` | 9 | 2 | 10 |
| `scripts/lib/suppression-policy.mjs` | 16 | 0 | 7 |
| `scripts/lib/symbol-index-contracts.mjs` | 8 | 0 | 16 |
| `scripts/lib/symbol-index.mjs` | 1 | 0 | 5 |
| `scripts/lib/symbol-index/domain-tagger.mjs` | 2 | 0 | 0 |
| `scripts/lib/symbol-index/files-manifest.mjs` | 0 | 0 | 6 |
| `scripts/lib/symbol-index/graph-coverage.mjs` | 7 | 0 | 12 |
| `scripts/lib/symbol-index/graph-verdict.mjs` | 5 | 3 | 18 |
| `scripts/lib/symbol-index/stale-pragma-sweep.mjs` | 0 | 0 | 1 |
| `scripts/lib/symbol-index/thin-delegate.mjs` | 0 | 0 | 1 |
| `scripts/lib/sync-banner.mjs` | 8 | 0 | 9 |
| `scripts/lib/sync-eol-pins.mjs` | 6 | 2 | 2 |
| `scripts/lib/sync-gitignore.mjs` | 4 | 4 | 10 |
| `scripts/lib/sync-inventory.mjs` | 6 | 0 | 14 |
| `scripts/lib/sync-isolation-verify.mjs` | 23 | 0 | 29 |
| `scripts/lib/sync-manifest.mjs` | 18 | 1 | 24 |
| `scripts/lib/sync-ownership.mjs` | 4 | 0 | 2 |
| `scripts/lib/sync-path-map.mjs` | 5 | 0 | 7 |
| `scripts/lib/sync-rewriter.mjs` | 0 | 0 | 9 |
| `scripts/lib/sync-untrack.mjs` | 4 | 0 | 6 |
| `scripts/lib/temp-paths.mjs` | 0 | 0 | 4 |
| `scripts/lib/test-file-search.mjs` | 0 | 0 | 2 |
| `scripts/lib/test-guard-reporter.mjs` | 1 | 0 | 2 |
| `scripts/lib/text-normalize.mjs` | 2 | 0 | 0 |
| `scripts/lib/text-similarity.mjs` | 0 | 0 | 1 |
| `scripts/lib/upstream/commands.mjs` | 24 | 0 | 28 |
| `scripts/lib/ux-lock/capture.mjs` | 9 | 0 | 26 |
| `scripts/lib/ux-lock/selector-policy.mjs` | 0 | 0 | 18 |
| `scripts/lib/vcs.mjs` | 16 | 0 | 19 |
| `scripts/lib/visual/changed-scope.mjs` | 2 | 0 | 2 |
| `scripts/lib/visual/contract.mjs` | 4 | 0 | 4 |
| `scripts/lib/visual/contrast.mjs` | 0 | 0 | 2 |
| `scripts/lib/visual/drift.mjs` | 6 | 0 | 6 |
| `scripts/lib/visual/effective-background.mjs` | 0 | 0 | 4 |
| `scripts/lib/visual/explain.mjs` | 1 | 0 | 3 |
| `scripts/lib/visual/extract.mjs` | 23 | 0 | 21 |
| `scripts/lib/visual/findings.mjs` | 4 | 0 | 4 |
| `scripts/lib/visual/interactive-color-lint.mjs` | 3 | 0 | 3 |
| `scripts/lib/visual/layout-physics.mjs` | 7 | 0 | 4 |
| `scripts/lib/visual/node-key.mjs` | 1 | 0 | 0 |
| `scripts/lib/visual/provenance-resolver.mjs` | 4 | 0 | 2 |
| `scripts/lib/visual/reconcile-tokens.mjs` | 0 | 0 | 5 |
| `scripts/lib/visual/render.mjs` | 5 | 0 | 0 |
| `scripts/lib/visual/schema.mjs` | 7 | 0 | 5 |
| `scripts/lib/visual/signifiers.mjs` | 0 | 0 | 2 |
| `scripts/lib/visual/source-coherence.mjs` | 0 | 0 | 1 |
| `scripts/lib/visual/store.mjs` | 0 | 0 | 3 |
| `scripts/lib/visual/theme-parity.mjs` | 13 | 0 | 36 |
| `scripts/lib/visual/theme-safety-scope.mjs` | 0 | 0 | 1 |
| `scripts/lib/visual/tokens.mjs` | 8 | 0 | 12 |
| `scripts/lib/visual/unadapted-color.mjs` | 2 | 0 | 5 |
| `scripts/lib/worktree-identity.mjs` | 15 | 0 | 7 |
| `scripts/lint-plan-mermaid.mjs` | 3 | 0 | 1 |
| `scripts/maintenance-checks.mjs` | 21 | 1 | 11 |
| `scripts/memory-health.mjs` | 9 | 0 | 7 |
| `scripts/memory-pgvector-prototype.mjs` | 0 | 0 | 9 |
| `scripts/meta-assess.mjs` | 13 | 0 | 12 |
| `scripts/migrations/2026-05-20-persona-test-to-audit-loop.mjs` | 1 | 0 | 5 |
| `scripts/model-eval-adjudicator.mjs` | 9 | 0 | 13 |
| `scripts/model-eval-auditor.mjs` | 31 | 0 | 21 |
| `scripts/model-eval-discovery.mjs` | 14 | 0 | 6 |
| `scripts/mutation-test.mjs` | 5 | 0 | 4 |
| `scripts/nav-audit.mjs` | 14 | 0 | 7 |
| `scripts/on-conflict-lint.mjs` | 5 | 0 | 3 |
| `scripts/openai-audit.mjs` | 36 | 0 | 35 |
| `scripts/persona-consistency-run.mjs` | 8 | 2 | 29 |
| `scripts/phase7-check.mjs` | 2 | 0 | 2 |
| `scripts/plan-file-coverage-check.mjs` | 8 | 0 | 2 |
| `scripts/postgres-parity/check-non-core-references.mjs` | 2 | 0 | 4 |
| `scripts/postgres-parity/generate-expected-schema.mjs` | 3 | 0 | 3 |
| `scripts/prepush-check.mjs` | 13 | 1 | 24 |
| `scripts/reconcile-repo-identity.mjs` | 9 | 0 | 11 |
| `scripts/refine-prompts.mjs` | 4 | 0 | 4 |
| `scripts/regenerate-skill-copies.mjs` | 15 | 0 | 8 |
| `scripts/requirements.mjs` | 18 | 0 | 4 |
| `scripts/run-tests.mjs` | 18 | 1 | 14 |
| `scripts/security-memory/incident-status.mjs` | 6 | 0 | 5 |
| `scripts/security-memory/parse-strategy.mjs` | 2 | 0 | 2 |
| `scripts/security-memory/refresh-incidents.mjs` | 14 | 4 | 9 |
| `scripts/security-triage.mjs` | 19 | 0 | 8 |
| `scripts/semantic-suppress.mjs` | 6 | 0 | 5 |
| `scripts/setup-cloud.mjs` | 5 | 0 | 4 |
| `scripts/setup-permissions.mjs` | 0 | 0 | 2 |
| `scripts/setup-postgres.mjs` | 25 | 2 | 23 |
| `scripts/shared.mjs` | 0 | 0 | 1 |
| `scripts/ship-commit.mjs` | 18 | 0 | 18 |
| `scripts/skills-fit-check.mjs` | 4 | 0 | 3 |
| `scripts/skills-help.mjs` | 6 | 0 | 4 |
| `scripts/solo-control-audit.mjs` | 27 | 0 | 13 |
| `scripts/spikes/observed-graph-discovery-spike.mjs` | 11 | 0 | 20 |
| `scripts/symbol-index/drift.mjs` | 11 | 2 | 10 |
| `scripts/symbol-index/duplicates.mjs` | 9 | 0 | 5 |
| `scripts/symbol-index/embed.mjs` | 3 | 0 | 14 |
| `scripts/symbol-index/extract.mjs` | 13 | 0 | 6 |
| `scripts/symbol-index/prune.mjs` | 5 | 0 | 4 |
| `scripts/symbol-index/refresh-args.mjs` | 5 | 0 | 0 |
| `scripts/symbol-index/refresh-errors.mjs` | 0 | 0 | 0 |
| `scripts/symbol-index/refresh-file-scope.mjs` | 0 | 0 | 7 |
| `scripts/symbol-index/refresh-lock.mjs` | 5 | 3 | 2 |
| `scripts/symbol-index/refresh-mode.mjs` | 6 | 0 | 2 |
| `scripts/symbol-index/refresh-repo-setup.mjs` | 0 | 0 | 4 |
| `scripts/symbol-index/refresh-subprocess.mjs` | 9 | 1 | 1 |
| `scripts/symbol-index/refresh.mjs` | 23 | 0 | 24 |
| `scripts/symbol-index/render-mermaid.mjs` | 21 | 0 | 17 |
| `scripts/symbol-index/spike-extract.mjs` | 0 | 0 | 0 |
| `scripts/symbol-index/summarise-domains.mjs` | 7 | 0 | 3 |
| `scripts/symbol-index/summarise.mjs` | 19 | 0 | 10 |
| `scripts/sync-refresh.mjs` | 6 | 0 | 5 |
| `scripts/sync-shared-audit-refs.mjs` | 10 | 0 | 1 |
| `scripts/sync-to-repos.mjs` | 54 | 0 | 22 |
| `scripts/tiered-shadow-report.mjs` | 7 | 0 | 4 |
| `scripts/update-auditloop.mjs` | 9 | 0 | 5 |
| `scripts/ux-lock-run.mjs` | 13 | 1 | 18 |
| `scripts/verify-anchor-contract.mjs` | 18 | 0 | 16 |
| `scripts/visual-audit.mjs` | 18 | 0 | 15 |
| `scripts/write-code-outcomes.mjs` | 5 | 0 | 3 |
| `scripts/write-ledger-entries.mjs` | 15 | 0 | 17 |
| `scripts/write-ledger-r1.mjs` | 2 | 0 | 3 |
| `scripts/write-plan-outcomes.mjs` | 0 | 0 | 1 |
| `tests/helpers/fixtures.mjs` | 4 | 0 | 2 |
