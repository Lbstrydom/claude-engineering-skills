/**
 * @fileoverview Which PowerShell to launch on Windows.
 *
 * `powershell.exe` is always Windows PowerShell 5.1 — built into Windows, never
 * upgraded. PowerShell 7+ is a separate program, `pwsh.exe`, installed beside it
 * under `Program Files\PowerShell\<major>\`. So every caller that names
 * `powershell.exe` runs 5.1 even where a newer PowerShell is installed.
 *
 * This takes the HIGHEST numbered major folder that holds a pwsh.exe (so a
 * future `PowerShell\8\` wins over `7\` with no code change; point releases
 * upgrade in place inside their folder). Preview folders (`7-preview`) are not
 * numeric and are skipped. It resolves by ABSOLUTE path, never a bare `pwsh`
 * PATH lookup (a PATH entry ahead of Program Files could otherwise choose the
 * program), and falls back to `powershell.exe`, which every Windows machine has —
 * consumers included, so a machine without PowerShell 7+ never breaks a caller.
 * A Microsoft Store install of PowerShell lives outside Program Files and is
 * reachable only through a PATH alias, so it is deliberately not discovered:
 * those machines run 5.1 here, as before.
 *
 * @module scripts/lib/powershell-exe
 */
import fs from 'node:fs';
import path from 'node:path';

let cached;

/**
 * @param {{env?: Record<string, string|undefined>, exists?: (p: string) => boolean,
 *          list?: (dir: string) => string[], fresh?: boolean}} [deps]
 * @returns {string} the absolute path to the newest pwsh.exe, else `powershell.exe`
 */
export function powershellExe({ env = process.env, exists = fs.existsSync, list = fs.readdirSync, fresh = false } = {}) {
  if (cached !== undefined && !fresh) return cached;
  let best = null;
  // Only a fully qualified root (C:\... or \\server\...): a relative one would
  // resolve against the working directory, which may be a checked-out workspace.
  const roots = [env.ProgramFiles, env.ProgramW6432, env['ProgramFiles(x86)']].filter((r) => typeof r === 'string' && /^(?:[A-Za-z]:[\\/]|\\\\)/.test(r));
  for (const root of new Set(roots)) {
    const base = path.win32.join(root, 'PowerShell');
    let names = [];
    try { names = list(base); } catch { continue; } // no PowerShell folder under this root
    for (const name of names) {
      // Stable majors 7 and up only: skip 7-preview, and PowerShell Core 6 (end of life).
      if (!/^\d+$/.test(name) || Number(name) < 7) continue;
      const candidate = path.win32.join(base, name, 'pwsh.exe');
      try {
        if (exists(candidate) && (!best || Number(name) > best.major)) best = { major: Number(name), candidate };
      } catch { /* unreadable: skip */ }
    }
  }
  // The fallback is Windows PowerShell 5.1 by its absolute System32 path too; a
  // bare name only when SystemRoot is missing or not fully qualified.
  const sysRoot = env.SystemRoot || env.SYSTEMROOT;
  const legacy = typeof sysRoot === 'string' && /^[A-Za-z]:[\\/]/.test(sysRoot)
    ? path.win32.join(sysRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    : 'powershell.exe';
  const found = best ? best.candidate : legacy;
  if (!fresh) cached = found;
  return found;
}
