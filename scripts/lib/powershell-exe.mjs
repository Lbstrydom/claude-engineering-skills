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
  for (const root of new Set([env.ProgramFiles, env.ProgramW6432].filter(Boolean))) {
    const base = path.win32.join(root, 'PowerShell');
    let names = [];
    try { names = list(base); } catch { continue; } // no PowerShell folder under this root
    for (const name of names) {
      if (!/^\d+$/.test(name)) continue; // stable majors only: skip 7-preview and the like
      const candidate = path.win32.join(base, name, 'pwsh.exe');
      try {
        if (exists(candidate) && (!best || Number(name) > best.major)) best = { major: Number(name), candidate };
      } catch { /* unreadable: skip */ }
    }
  }
  const found = best ? best.candidate : 'powershell.exe';
  if (!fresh) cached = found;
  return found;
}
