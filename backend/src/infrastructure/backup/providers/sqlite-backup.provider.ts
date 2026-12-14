import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { BackupProviderPort, RawSnapshotResult } from '../../../domain/ports/backup.port';
import { SqliteDatabaseAdapter } from '../../database/sqlite/sqlite-database.adapter';

/**
 * Estratégia de backup atômico para bancos SQLite locais.
 *
 * Implementação:
 * - Executa `VACUUM INTO` em uma conexão read-only `node:sqlite` para gerar snapshot
 *   consistente a quente (mesmo com WAL ativo e consultas simultâneas).
 * - Comprime com `node:zlib.gzipSync` (nível 6) e calcula digest `SHA-256` via `node:crypto`.
 * - Na restauração, descompacta com `gunzipSync`, substitui o arquivo SQLite de forma segura
 *   e reabre o `SqliteDatabaseAdapter`.
 * - Limites/falhas: requer permissão de escrita em `os.tmpdir()` e no diretório do banco SQLite.
 */
export class SqliteBackupProvider implements BackupProviderPort {
  readonly driver = 'sqlite' as const;

  constructor(private readonly adapter: SqliteDatabaseAdapter) {}

  async createCompressedSnapshot(label?: string): Promise<RawSnapshotResult> {
    const dbPath = this.adapter.getFilePath();
    if (dbPath === ':memory:') {
      throw new Error('Backup em arquivo não é suportado para SQLite :memory:.');
    }

    const createdAt = new Date().toISOString();
    const stamp = createdAt.replace(/[:.]/g, '-');
    const safeLabel = label ? `-${label.toLowerCase().replace(/[^a-z0-9-_]+/g, '').slice(0, 24)}` : '';
    const id = `backup-sqlite-${stamp}${safeLabel}`;
    const tmpSnapshot = path.join(os.tmpdir(), `${id}.sqlite`);

    try {
      const reader = new DatabaseSync(dbPath, { readOnly: true });
      try {
        reader.exec(`VACUUM INTO '${tmpSnapshot.replace(/'/g, "''")}'`);
      } finally {
        reader.close();
      }

      const rawBuf = fs.readFileSync(tmpSnapshot);
      const gzBuf = zlib.gzipSync(rawBuf, { level: 6 });
      const sha256 = crypto.createHash('sha256').update(gzBuf).digest('hex');

      return {
        id,
        driver: 'sqlite',
        fileName: `${id}.sqlite.gz`,
        buffer: gzBuf,
        rawBytes: rawBuf.length,
        compressedBytes: gzBuf.length,
        sha256,
        createdAt,
      };
    } finally {
      if (fs.existsSync(tmpSnapshot)) {
        fs.rmSync(tmpSnapshot, { force: true });
      }
    }
  }

  async restoreFromCompressedBuffer(buffer: Buffer): Promise<void> {
    const dbPath = this.adapter.getFilePath();
    if (dbPath === ':memory:') {
      throw new Error('Restauração em arquivo não é suportada para SQLite :memory:.');
    }

    const rawBuf = zlib.gunzipSync(buffer);
    await this.adapter.close();
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    for (const suffix of ['-wal', '-shm']) {
      if (fs.existsSync(dbPath + suffix)) fs.rmSync(dbPath + suffix, { force: true });
    }
    fs.writeFileSync(dbPath, rawBuf);
    this.adapter.reopen();
  }
}
