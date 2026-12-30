export type DatabaseDriver = 'sqlite' | 'postgres';
export type BackupStorageDriver = 'local' | 's3';

export interface BackupArtifact {
  id: string;
  driver: DatabaseDriver;
  storageDriver: BackupStorageDriver;
  fileName: string;
  storageLocation: string;
  createdAt: string;
  rawBytes: number;
  compressedBytes: number;
  sha256: string;
  label?: string;
}

export interface DatabaseRuntimeInfo {
  driver: DatabaseDriver;
  targetSummary: string;
  healthy: boolean;
  backupStorageDriver: BackupStorageDriver;
  backupTargetSummary: string;
  retentionCount: number;
  lastIngestion: {
    referenceMonth: string;
    mode: string;
    estabelecimentosCount: number;
    empresasCount: number;
    accountantsDetected: number;
    createdAt: string;
  } | null;
  migrationGuide: {
    activeAdapter: string;
    availableAdapters: DatabaseDriver[];
    switchSteps: string[];
  };
}
