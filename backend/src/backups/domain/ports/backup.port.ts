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





export interface BackupProviderPort {
  readonly driver: DatabaseDriver;
  createCompressedSnapshot(label?: string): Promise<RawSnapshotResult>;
  restoreFromCompressedBuffer(buffer: Buffer): Promise<void>;
}





export interface BackupStoragePort {
  readonly storageDriver: BackupStorageDriver;
  readonly targetSummary: string;
  save(snapshot: RawSnapshotResult, label?: string): Promise<BackupArtifact>;
  list(): Promise<BackupArtifact[]>;
  loadBuffer(backupId: string): Promise<{ artifact: BackupArtifact; buffer: Buffer }>;
  prune(retentionCount: number): Promise<number>;
}
