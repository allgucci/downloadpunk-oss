import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';
import { createDb, migrateToLatest } from '../src/db/database.js';

/**
 * Starts ONE real PostgreSQL server (embedded-postgres: official PostgreSQL binaries, no mocks) for the whole
 * test run, and prepares a migrated template database. Each test app clones the template into its own fresh
 * database (CREATE DATABASE … TEMPLATE), so tests are isolated and never share rows.
 */
const parent = path.join(os.tmpdir(), 'downloadpunk-tests');
let server: EmbeddedPostgres | undefined;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(port));
    });
    s.on('error', reject);
  });
}

export async function setup() {
  await fs.rm(parent, { recursive: true, force: true });
  await fs.mkdir(parent, { recursive: true });
  const port = await freePort();
  const password = `pw-${process.pid}`;
  server = new EmbeddedPostgres({
    databaseDir: path.join(parent, `pg-${process.pid}`),
    user: 'postgres',
    password,
    port,
    persistent: false,
    postgresFlags: ['-c', 'max_connections=400', '-c', 'fsync=off', '-c', 'synchronous_commit=off'],
    onLog: () => undefined,
    onError: () => undefined,
  });
  await server.initialise();
  await server.start();
  const base = `postgresql://postgres:${password}@127.0.0.1:${port}`;
  const admin = new pg.Client({ connectionString: `${base}/postgres` });
  await admin.connect();
  await admin.query('CREATE DATABASE dp_template');
  await admin.end();
  const db = createDb(`${base}/dp_template`, { max: 1 });
  await migrateToLatest(db);
  await db.destroy();
  process.env.TEST_PG_BASE_URL = base;
}

export async function teardown() {
  await server?.stop().catch(() => undefined);
  await fs.rm(parent, { recursive: true, force: true }).catch(() => undefined);
}
