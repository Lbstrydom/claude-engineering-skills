/**
 * @fileoverview A throwaway machine-lease directory for this test process. `fleet` and `prepush-check` read and write ONE
 * lease shared by every repo on the machine (`FLEET_MACHINE_DIR`, default `~/.claude-fleet`); a test child that inherited
 * the default would queue for the real gate slot and write `prepush:case-N` waiters that hold up every repo. Every helper
 * that builds a child env for a fixture repo sets it to this. Freshly made per process, so nothing is left over from another run.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const TEST_MACHINE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-machine-test-'));
process.on('exit', () => { try { fs.rmSync(TEST_MACHINE_DIR, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); } catch { /* best effort */ } });
