/**
 * @fileoverview Which PowerShell to launch on Windows.
 *
 * `powershell.exe` is always Windows PowerShell 5.1 — built into Windows, never
 * upgraded. PowerShell 7 is a separate program, `pwsh.exe`, installed beside it.
 * So every caller that names `powershell.exe` runs 5.1 even where 7 is installed.
 *
 * This prefers PowerShell 7 by its ABSOLUTE install path, never a bare `pwsh`
 * PATH lookup (a PATH entry ahead of Program Files could otherwise choose the
 * program), and falls back to `powershell.exe`, which every Windows machine has —
 * consumers included, so a missing PowerShell 7 never breaks a caller.
 *
 * @module scripts/lib/powershell-exe
 */
import fs from 'node:fs';
import path from 'node:path';

let cached;

/**
 * @param {{env?: Record<string, string|undefined>, exists?: (p: string) => boolean, fresh?: boolean}} [deps]
 * @returns {string} the absolute path to pwsh.exe, else `powershell.exe`
 */
export function powershellExe({ env = process.env, exists = fs.existsSync, fresh = false } = {}) {
  if (cached !== undefined && !fresh) return cached;
  const roots = [env.ProgramFiles, env.ProgramW6432].filter(Boolean);
  let found = 'powershell.exe';
  for (const root of roots) {
    const candidate = path.win32.join(root, 'PowerShell', '7', 'pwsh.exe');
    try { if (exists(candidate)) { found = candidate; break; } } catch { /* unreadable: keep looking */ }
  }
  if (!fresh) cached = found;
  return found;
}
