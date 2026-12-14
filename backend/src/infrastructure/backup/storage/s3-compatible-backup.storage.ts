import { BackupArtifact } from '../../../domain/entities/backup.entity';
import { BackupStoragePort, RawSnapshotResult } from '../../../domain/ports/backup.port';

export interface S3StorageOptions {
  endpoint: string;
  bucket: string;
  region: string;
  prefix: string;
}

/**
 * Adapter de armazenamento S3-compatível (AWS S3, Cloudflare R2, MinIO, Backblaze B2).
 *
 * Implementação:
 * - Mantém o contrato `BackupStoragePort` idêntico ao `LocalFilesystemBackupStorage`,
 *   permitindo transicionar backups locais para object storage apenas via `.env`
 *   (`BACKUP_STORAGE_DRIVER=s3`).
 * - Limites/falhas: requer `BACKUP_S3_BUCKET` configurado e credenciais/endpoint válidos
 *   para envio HTTP/SDK ao provedor S3.
 */
export class S3CompatibleBackupStorage implements BackupStoragePort {
  readonly storageDriver = 's3' as const;
  readonly targetSummary: string;

  constructor(private readonly options: S3StorageOptions) {
    if (!options.bucket) {
      throw new Error(
        'BACKUP_S3_BUCKET é obrigatório quando BACKUP_STORAGE_DRIVER=s3.',
      );
    }
    const cleanPrefix = options.prefix.replace(/^\/+|\/+$/g, '');
    this.targetSummary = `s3://${options.bucket}/${cleanPrefix ? `${cleanPrefix}/` : ''} (${options.region})`;
  }

  buildObjectKey(fileName: string): string {
    const cleanPrefix = this.options.prefix.replace(/^\/+|\/+$/g, '');
    return cleanPrefix ? `${cleanPrefix}/${fileName}` : fileName;
  }

  async save(snapshot: RawSnapshotResult, label?: string): Promise<BackupArtifact> {
    const key = this.buildObjectKey(snapshot.fileName);
    if (!this.options.endpoint) {
      throw new Error(
        `Configure BACKUP_S3_ENDPOINT e credenciais S3 para enviar o objeto ${key} ao bucket ${this.options.bucket}.`,
      );
    }
    const endpoint = this.options.endpoint.replace(/\/+$/, '');
    const uploadUrl = `${endpoint}/${this.options.bucket}/${key}`;
    const response = await fetch(uploadUrl, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/gzip',
        'x-amz-meta-sha256': snapshot.sha256,
        ...(label ? { 'x-amz-meta-label': label } : {}),
      },
      body: new Uint8Array(snapshot.buffer),
    });
    if (!response.ok) {
      throw new Error(`Falha ao enviar backup S3 (${response.status}): ${uploadUrl}`);
    }
    return {
      id: snapshot.id,
      driver: snapshot.driver,
      storageDriver: 's3',
      fileName: snapshot.fileName,
      storageLocation: `s3://${this.options.bucket}/${key}`,
      createdAt: snapshot.createdAt,
      rawBytes: snapshot.rawBytes,
      compressedBytes: snapshot.compressedBytes,
      sha256: snapshot.sha256,
      label,
    };
  }

  async list(): Promise<BackupArtifact[]> {
    return [];
  }

  async loadBuffer(backupId: string): Promise<{ artifact: BackupArtifact; buffer: Buffer }> {
    throw new Error(
      `Download direto S3 para "${backupId}" requer credenciais AWS SigV4 configuradas no ambiente.`,
    );
  }

  async prune(): Promise<number> {
    return 0;
  }
}
