/**
 * @fileoverview The one settings object of the CES benchmark (docs/plans/ces-benchmark.md §1, §2.1, C6).
 * Everything a run depends on is here, so `freeze` can lock it as one value. Deep-frozen: nothing changes it at run time.
 *
 * @module scripts/lib/ces-benchmark/settings
 */

/** Freeze an object and everything inside it. */
export function deepFreeze(o) {
  if (o && typeof o === 'object') { for (const v of Object.values(o)) deepFreeze(v); Object.freeze(o); }
  return o;
}

const ADDRESSES = { subnet: '10.87.0.0/24', gatewayIp: '10.87.0.2', rigIp: '10.87.0.3', callPort: 8080, controlHost: '127.0.0.1', controlPort: 9090 };
const GATEWAY = `http://${ADDRESSES.gatewayIp}:${ADDRESSES.callPort}`;

export const SETTINGS = deepFreeze({
  contractEpoch: 1,
  modelProfile: 'opus-5.6',
  modelProfiles: {
    'opus-5.6': { model: 'claude-opus-5-6', claudeCodeVersion: '2.1.357' },
    'opus-5.5': { model: 'claude-opus-5-5', claudeCodeVersion: '2.1.280' },
  },
  effort: 'medium',
  /** Models Claude Code may use beside the tested one (small background calls, sub-agents): recorded, not a defect. */
  sideModels: ['claude-haiku-5-5', 'claude-sonnet-5-6'],
  pins: {
    harness: 'de70a479acce7b565d2d0c772f48d7c881c15510',
    problems: '9cd9ca3a51c3d3e2a99d2488a25baf73a2204451',
    ces: '1a27c94db966953e1419e26c0e31c784bd316131',
    ruff: '0.14.10',
  },
  reviewers: { openai: 'gpt-6.1-terra', google: 'gemini-3.1-pro-preview' },
  packageDate: '2026-12-23T00:00:00Z',
  stepLimitSeconds: 7200,
  harnessTimeoutSeconds: 7500,
  outputTokenLimit: 32000,
  runCapPerStepUsd: { bare: 3, ces: 12 },
  stages: { 1: { capUsd: 50 }, 2: { capUsd: 450 } },
  selection: { salt: 'ces-scb-epoch-1', quotas: { easy: 3, medium: 4, hard: 3 } },
  rehearsal: { name: 'file_backup', steps: 4 },
  names: { network: 'ces-bench-int', gateway: 'ces-bench-gw', rig: 'ces-bench-rig' },
  addresses: ADDRESSES,
  allowedHosts: [
    'api.anthropic.com', 'api.openai.com', 'generativelanguage.googleapis.com',
    'pypi.org', 'files.pythonhosted.org',
  ],
  baseUrls: {
    ANTHROPIC_BASE_URL: `${GATEWAY}/anthropic`,
    OPENAI_BASE_URL: `${GATEWAY}/openai/v1`,
    GOOGLE_GEMINI_BASE_URL: `${GATEWAY}/google`,
  },
});

/** The model and Claude Code version of the chosen profile. An unknown profile name is an error, never a default. */
export function activeProfile(settings) {
  const p = settings.modelProfiles[settings.modelProfile];
  if (!p) throw new Error(`unknown modelProfile "${settings.modelProfile}"`);
  return p;
}
