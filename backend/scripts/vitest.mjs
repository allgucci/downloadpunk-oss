// Runs Vitest with a normalised working directory. On Windows a lower-case drive letter (as used by VS Code
// terminals, e.g. "c:\...") makes Vitest load two copies of itself and every suite fails. No-op elsewhere.
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const cwd = process.cwd().replace(/^[a-z]:/, (d) => d.toUpperCase());
const bin = path.join(cwd, 'node_modules', 'vitest', 'vitest.mjs');
const r = spawnSync(process.execPath, [bin, ...process.argv.slice(2)], { cwd, stdio: 'inherit' });
process.exit(r.status ?? 1);
