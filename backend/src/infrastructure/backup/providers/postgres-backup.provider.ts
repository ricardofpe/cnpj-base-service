import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { BackupProviderPort, RawSnapshotResult } from '../../../domain/ports/backup.port';

const execFileAsync = promisify(execFile);

/**
 * Estratégia de backup para instâncias PostgreSQL remotas ou em servidor dedicado.
 *
 * Implementação:
 * - Aciona `pg_dump --format=plain --no-owner --no-acl` via `node:child_process.execFile`.
 * - Comprime a saída com `node:zlib.gzipSync` e gera hash de integridade `SHA-256`.
 * - Na restauração, descompacta e executa via `psql` apontando para `DATABASE_URL`.
 * - Limites/falhas: requer os binários `pg_dump` e `psql` disponíveis no PATH do servidor.
 */
export class PostgresBackupProvider implements BackupProviderPort {
  readonly driver = 'postgres' as const;

  constructor(private readonly connectionUrl: string) {}

  async createCompressedSnapshot(label?: string): Promise<RawSnapshotResult> {
    const createdAt = new Date().toISOString();
    const stamp = createdAt.replace(/[:.]/g, '-');
    const safeLabel = label ? `-${label.toLowerCase().replace(/[^a-z0-9-_]+/g, '').slice(0, 24)}` : '';
    const id = `backup-postgres-${stamp}${safeLabel}`;
    const tmpFile = path.join(os.tmpdir(), `${id}.sql`);

    try {
      await execFileAsync('pg_dump', [
        '--format=plain',
        '--no-owner',
        '--no-acl',
        '--file',
        tmpFile,
        this.connectionUrl,
      ]);
      const rawBuf = fs.readFileSync(tmpFile);
      const gzBuf = zlib.gzipSync(rawBuf, { level: 6 });
      const sha256 = crypto.createHash('sha256').update(gzBuf).digest('hex');

      return {
        id,
        driver: 'postgres',
        fileName: `${id}.sql.gz`,
        buffer: gzBuf,
        rawBytes: rawBuf.length,
        compressedBytes: gzBuf.length,
        sha256,
        createdAt,
      };
    } finally {
      if (fs.existsSync(tmpFile)) fs.rmSync(tmpFile, { force: true });
    }
  }

  async restoreFromCompressedBuffer(buffer: Buffer): Promise<void> {
    const tmpFile = path.join(os.tmpdir(), `restore-postgres-${Date.now()}.sql`);
    try {
      const rawBuf = zlib.gunzipSync(buffer);
      fs.writeFileSync(tmpFile, rawBuf);
      await execFileAsync('psql', ['-v', 'ON_ERROR_STOP=1', '-f', tmpFile, this.connectionUrl]);
    } finally {
      if (fs.existsSync(tmpFile)) fs.rmSync(tmpFile, { force: true });
    }
  }
}
