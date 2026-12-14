import { BackupArtifact, BackupStorageDriver, DatabaseDriver } from '../entities/backup.entity';

export interface RawSnapshotResult {
  id: string;
  driver: DatabaseDriver;
  fileName: string;
  buffer: Buffer;
  rawBytes: number;
  compressedBytes: number;
  sha256: string;
  createdAt: string;
}

/**
 * Strategy Port responsável por gerar e restaurar snapshots consistentes
 * conforme o motor de banco de dados ativo (SQLite `VACUUM INTO` ou PostgreSQL `pg_dump`).
 */
export interface BackupProviderPort {
  readonly driver: DatabaseDriver;
  createCompressedSnapshot(label?: string): Promise<RawSnapshotResult>;
  restoreFromCompressedBuffer(buffer: Buffer): Promise<void>;
}

/**
 * Strategy Port responsável por persistir, listar, recuperar e rotacionar
 * backups em diferentes destinos (Filesystem local ou S3/R2/MinIO).
 */
export interface BackupStoragePort {
  readonly storageDriver: BackupStorageDriver;
  readonly targetSummary: string;
  save(snapshot: RawSnapshotResult, label?: string): Promise<BackupArtifact>;
  list(): Promise<BackupArtifact[]>;
  loadBuffer(backupId: string): Promise<{ artifact: BackupArtifact; buffer: Buffer }>;
  prune(retentionCount: number): Promise<number>;
}
