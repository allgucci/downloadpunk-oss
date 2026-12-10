import fs from 'node:fs/promises';
import path from 'node:path';

const JOB_DIR = /^job-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Owns the temporary working directory. Every job gets `<root>/job-<uuid>`; nothing else is ever created or
 * deleted. Directory names are derived only from server-generated UUIDs, never from user input.
 */
export class TempStore {
  readonly root: string;
  constructor(root: string) {
    this.root = path.resolve(root);
  }

  /** Creates the root and removes anything left behind by a previous crash/restart. */
  async init(): Promise<number> {
    await fs.mkdir(this.root, { recursive: true, mode: 0o700 });
    let removed = 0;
    for (const name of await fs.readdir(this.root)) {
      if (JOB_DIR.test(name)) {
        await fs.rm(path.join(this.root, name), { recursive: true, force: true });
        removed++;
      }
    }
    return removed;
  }

  dirFor(jobId: string): string {
    if (!UUID.test(jobId)) throw new Error('Invalid job id');
    return path.join(this.root, `job-${jobId}`);
  }

  async create(jobId: string): Promise<string> {
    const dir = this.dirFor(jobId);
    await fs.mkdir(dir, { recursive: false, mode: 0o700 });
    return dir;
  }

  async remove(jobId: string): Promise<void> {
    await fs.rm(this.dirFor(jobId), { recursive: true, force: true });
  }

  /** True when `file` is located inside the job's directory (defence against path confusion). */
  contains(jobId: string, file: string): boolean {
    const dir = this.dirFor(jobId);
    const rel = path.relative(dir, path.resolve(file));
    return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
  }

  /**
   * Deletes job directories that no live job references. A short grace period avoids racing a job that is
   * just being created.
   */
  async sweep(liveJobIds: ReadonlySet<string>, graceMs = 30_000): Promise<string[]> {
    const removed: string[] = [];
    let names: string[];
    try {
      names = await fs.readdir(this.root);
    } catch {
      return removed;
    }
    const now = Date.now();
    for (const name of names) {
      const m = JOB_DIR.exec(name);
      if (!m?.[1] || liveJobIds.has(m[1])) continue;
      const full = path.join(this.root, name);
      try {
        const st = await fs.stat(full);
        if (now - st.mtimeMs < graceMs) continue;
        await fs.rm(full, { recursive: true, force: true });
        removed.push(m[1]);
      } catch {
        // Already gone.
      }
    }
    return removed;
  }
}
