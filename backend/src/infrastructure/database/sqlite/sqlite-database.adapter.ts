import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import Piscina from 'piscina';
import { DatabaseAdapterPort } from '../../../domain/ports/database.port';

function resolveReadWorkerPath(): string {
  const candidates = [
    path.resolve(__dirname, 'sqlite-read.worker.cjs'),
    path.resolve(
      process.cwd(),
      'src/infrastructure/database/sqlite/sqlite-read.worker.cjs',
    ),
    path.resolve(
      process.cwd(),
      'backend/src/infrastructure/database/sqlite/sqlite-read.worker.cjs',
    ),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return candidates[0];
}

/**
 * Adapter de banco de dados local baseado em `node:sqlite` (`DatabaseSync`)
 * com **Worker Thread Pool (`piscina`)** para leituras não-bloqueantes em bancos grandes (18+ GB).
 *
 * Implementação:
 * - Escritas (`execute`) usam a conexão primária em modo WAL (`journal_mode = WAL`).
 * - Leituras (`query` / `queryOne`) em bancos em disco rodam em paralelo em 2–4 worker threads
 *   read-only com timeout de segurança (`15s`), mantendo o event loop do NestJS 100% livre.
 * - Bancos `:memory:` (testes unitários) ou `SQLITE_WORKER_POOL=false` executam direto em memória.
 */
export class SqliteDatabaseAdapter implements DatabaseAdapterPort {
  readonly driver = 'sqlite' as const;
  readonly targetSummary: string;
  private db: DatabaseSync;
  private readPool: Piscina | null = null;
  private readonly useWorkerPool: boolean;
  private readonly queryTimeoutMs: number;

  constructor(private readonly dbPath: string) {
    this.targetSummary = dbPath;
    const isMemory = dbPath === ':memory:';
    if (!isMemory) {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 8000;');
    if (!isMemory) {
      this.db.exec('PRAGMA journal_mode = WAL; PRAGMA cache_size = -65536;');
    }
    this.ensureSchemaIfEmpty();

    this.queryTimeoutMs = Number(process.env.SQLITE_QUERY_TIMEOUT_MS || 15_000);
    const poolFlag = (process.env.SQLITE_WORKER_POOL || 'true').toLowerCase();
    this.useWorkerPool = !isMemory && poolFlag !== 'false';
    if (this.useWorkerPool) {
      this.initReadPool();
    }
  }

  private initReadPool(): void {
    const workerFile = resolveReadWorkerPath();
    if (!fs.existsSync(workerFile)) return;
    this.readPool = new Piscina({
      filename: workerFile,
      minThreads: 2,
      maxThreads: Number(process.env.SQLITE_READ_WORKERS || 4),
      idleTimeout: 60_000,
      workerData: { dbPath: this.dbPath },
    });
  }

  private ensureSchemaIfEmpty(): void {
    const row = this.db
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'estabelecimentos'`)
      .get();
    if (!row) {
      const schemaPath = path.resolve(__dirname, '../../../../../database/schema.sqlite.sql');
      if (fs.existsSync(schemaPath)) {
        this.db.exec(fs.readFileSync(schemaPath, 'utf8'));
      }
      return;
    }

    const columns = this.db
      .prepare(`PRAGMA table_info(estabelecimentos)`)
      .all() as Array<{ name: string }>;
    const existing = new Set(columns.map((c) => c.name));
    const additions: Array<[string, string]> = [
      ['situacao_especial', `TEXT DEFAULT ''`],
      ['data_situacao_especial', `TEXT DEFAULT ''`],
      ['external_enriched_at', `TEXT`],
      ['external_enriched_source', `TEXT`],
    ];
    for (const [col, def] of additions) {
      if (!existing.has(col)) {
        this.db.exec(`ALTER TABLE estabelecimentos ADD COLUMN ${col} ${def}`);
      }
    }

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS rfb_facet_states (uf TEXT PRIMARY KEY, count INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS rfb_facet_cnaes (codigo TEXT PRIMARY KEY, descricao TEXT NOT NULL, count INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS rfb_facet_municipios (
        uf TEXT NOT NULL,
        codigo TEXT NOT NULL,
        descricao TEXT NOT NULL,
        count INTEGER NOT NULL,
        PRIMARY KEY (uf, codigo)
      );
    `);
  }

  async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
    if (this.readPool) {
      return (await this.readPool.run(
        { kind: 'query', sql, params, dbPath: this.dbPath },
        { signal: AbortSignal.timeout(this.queryTimeoutMs) },
      )) as T[];
    }
    const stmt = this.db.prepare(sql);
    const rows = stmt.all(...(params as Array<string | number | null | Uint8Array>));
    return rows.map((row) => ({ ...row })) as T[];
  }

  async queryOne<T = Record<string, unknown>>(
    sql: string,
    params: unknown[] = [],
  ): Promise<T | null> {
    if (this.readPool) {
      return (await this.readPool.run(
        { kind: 'queryOne', sql, params, dbPath: this.dbPath },
        { signal: AbortSignal.timeout(this.queryTimeoutMs) },
      )) as T | null;
    }
    const stmt = this.db.prepare(sql);
    const row = stmt.get(...(params as Array<string | number | null | Uint8Array>));
    return row ? ({ ...row } as T) : null;
  }

  async execute(
    sql: string,
    params: unknown[] = [],
  ): Promise<{ changes: number; lastInsertId?: number }> {
    const stmt = this.db.prepare(sql);
    const res = stmt.run(...(params as Array<string | number | null | Uint8Array>));
    return {
      changes: Number(res.changes ?? 0),
      lastInsertId:
        res.lastInsertRowid !== undefined ? Number(res.lastInsertRowid) : undefined,
    };
  }

  async ping(): Promise<boolean> {
    try {
      const row = await this.queryOne<{ ok: number }>('SELECT 1 AS ok');
      return row?.ok === 1;
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    if (this.readPool) {
      const pool = this.readPool;
      this.readPool = null;
      await pool.destroy().catch(() => undefined);
    }
    this.db.close();
  }

  /**
   * Reabre a conexão primária e recria o pool de leitura após restauração de backup local.
   */
  reopen(): void {
    if (this.readPool) {
      const oldPool = this.readPool;
      this.readPool = null;
      void oldPool.destroy().catch(() => undefined);
    }
    try {
      this.db.close();
    } catch {
      // ignore if already closed
    }
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec(
      'PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 8000; PRAGMA journal_mode = WAL; PRAGMA cache_size = -65536;',
    );
    if (this.useWorkerPool) {
      this.initReadPool();
    }
  }

  getFilePath(): string {
    return this.dbPath;
  }

  getWorkerPoolStats(): { enabled: boolean; threads: number; queueSize: number } {
    return {
      enabled: Boolean(this.readPool),
      threads: this.readPool?.threads.length ?? 0,
      queueSize: this.readPool?.queueSize ?? 0,
    };
  }
}
