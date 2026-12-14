/** Coverage-recorder fixture. */
import { createCoverageRecorder } from '../../scripts/lib/audit/file-coverage.mjs';

/** A recorder fed `{passName: {completed, stats}}`. */
export const recorderFor = (passes) => {
  const r = createCoverageRecorder();
  for (const [name, { completed, stats }] of Object.entries(passes)) { r.recordRead(name, stats); r.markPass(name, completed); }
  return r;
};
