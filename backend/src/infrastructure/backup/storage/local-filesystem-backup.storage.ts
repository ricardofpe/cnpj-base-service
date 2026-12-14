import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { BackupArtifact } from '../../../domain/entities/backup.entity';
import { BackupStoragePort, RawSnapshotResult } from '../../../domain/ports/backup.port';

/**
 * Adapter de armazenamento local de backups em sistema de arquivos com manifesto JSON.
 *
 * Implementação:
 * - Salva o artefato comprimido (`.sqlite.gz` ou `.sql.gz`) acompanhado de `<id>.manifest.json`.
 * - Na leitura (`loadBuffer`), recalcula `SHA-256` via `node:crypto` e falha caso haja corrupção.
 * - `prune(retentionCount)` mantém apenas os N backups mais recentes, removendo os excedentes.
 */
export class LocalFilesystemBackupStorage implements BackupStoragePort {
  readonly storageDriver = 'local' as const;
  readonly targetSummary: string;

  constructor(private readonly directory: string) {
    this.targetSummary = directory;
    fs.mkdirSync(directory, { recursive: true });
  }

  async save(snapshot: RawSnapshotResult, label?: string): Promise<BackupArtifact> {
    fs.mkdirSync(this.directory, { recursive: true });
    const filePath = path.join(this.directory, snapshot.fileName);
    const manifestPath = path.join(this.directory, `${snapshot.id}.manifest.json`);

    fs.writeFileSync(filePath, snapshot.buffer);

    const artifact: BackupArtifact = {
      id: snapshot.id,
      driver: snapshot.driver,
      storageDriver: 'local',
      fileName: snapshot.fileName,
      storageLocation: filePath,
      createdAt: snapshot.createdAt,
      rawBytes: snapshot.rawBytes,
      compressedBytes: snapshot.compressedBytes,
      sha256: snapshot.sha256,
      label: label || undefined,
    };

    fs.writeFileSync(manifestPath, JSON.stringify(artifact, null, 2), 'utf8');
    return artifact;
  }

  async list(): Promise<BackupArtifact[]> {
    if (!fs.existsSync(this.directory)) return [];
    const manifestFiles = fs
      .readdirSync(this.directory)
      .filter((f) => f.endsWith('.manifest.json'))
      .sort()
      .reverse();

    const artifacts: BackupArtifact[] = [];
    for (const file of manifestFiles) {
      try {
        const parsed = JSON.parse(
          fs.readFileSync(path.join(this.directory, file), 'utf8'),
        ) as Partial<BackupArtifact>;
        if (!parsed.id || !parsed.fileName) continue;
        artifacts.push({
          id: parsed.id,
          driver: parsed.driver || 'sqlite',
          storageDriver: parsed.storageDriver || 'local',
          fileName: parsed.fileName,
          storageLocation: parsed.storageLocation || path.join(this.directory, parsed.fileName),
          createdAt: parsed.createdAt || '',
          rawBytes: Number(parsed.rawBytes ?? 0),
          compressedBytes: Number(parsed.compressedBytes ?? 0),
          sha256: parsed.sha256 || '',
          label: parsed.label,
        });
      } catch {
        // Ignora manifestos malformados
      }
    }
    return artifacts.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async loadBuffer(backupId: string): Promise<{ artifact: BackupArtifact; buffer: Buffer }> {
    const items = await this.list();
    const artifact = items.find((item) => item.id === backupId);
    if (!artifact) {
      throw new Error(`Backup "${backupId}" não encontrado em ${this.directory}.`);
    }
    const filePath = path.join(this.directory, artifact.fileName);
    if (!fs.existsSync(filePath)) {
      throw new Error(`Arquivo de backup ausente: ${filePath}`);
    }
    const buffer = fs.readFileSync(filePath);
    if (artifact.sha256) {
      const actual = crypto.createHash('sha256').update(buffer).digest('hex');
      if (actual !== artifact.sha256) {
        throw new Error(
          `Integridade comprometida no backup "${backupId}": esperado ${artifact.sha256}, obtido ${actual}.`,
        );
      }
    }
    return { artifact, buffer };
  }

  async prune(retentionCount: number): Promise<number> {
    const safeRetention = Math.max(1, retentionCount);
    const items = await this.list();
    const toRemove = items.slice(safeRetention);
    let removed = 0;

    for (const artifact of toRemove) {
      const gzPath = path.join(this.directory, artifact.fileName);
      const manifestPath = path.join(this.directory, `${artifact.id}.manifest.json`);
      if (fs.existsSync(gzPath)) fs.rmSync(gzPath, { force: true });
      if (fs.existsSync(manifestPath)) fs.rmSync(manifestPath, { force: true });
      removed += 1;
    }
    return removed;
  }
}
