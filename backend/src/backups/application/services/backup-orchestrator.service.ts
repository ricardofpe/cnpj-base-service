import { Inject, Injectable } from '@nestjs/common';
import { BackupArtifact, DatabaseRuntimeInfo } from '../../domain/entities/backup.entity';
import { BackupProviderPort, BackupStoragePort } from '../../domain/ports/backup.port';
import { CnpjRepositoryPort } from '../../../cnpjs/domain/ports/cnpj-repository.port';
import { DatabaseAdapterPort } from '../../../domain/ports/database.port';
import {
  APP_CONFIG,
  BACKUP_PROVIDER,
  BACKUP_STORAGE,
  CNPJ_REPOSITORY,
  DATABASE_ADAPTER,
} from '../../../domain/ports/tokens';
import { AppConfig } from '../../../infrastructure/config/app-config';










@Injectable()
export class BackupOrchestratorService {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(DATABASE_ADAPTER) private readonly dbAdapter: DatabaseAdapterPort,
    @Inject(CNPJ_REPOSITORY) private readonly cnpjRepo: CnpjRepositoryPort,
    @Inject(BACKUP_PROVIDER) private readonly backupProvider: BackupProviderPort,
    @Inject(BACKUP_STORAGE) private readonly backupStorage: BackupStoragePort,
  ) {}

  


  async createBackup(label?: string): Promise<{ artifact: BackupArtifact; prunedCount: number }> {
    const snapshot = await this.backupProvider.createCompressedSnapshot(label);
    const artifact = await this.backupStorage.save(snapshot, label);
    const prunedCount = await this.backupStorage.prune(this.config.backupRetentionCount);
    return { artifact, prunedCount };
  }

  


  async listBackups(): Promise<BackupArtifact[]> {
    return this.backupStorage.list();
  }

  


  async restoreBackup(backupId: string): Promise<{ restored: BackupArtifact }> {
    const { artifact, buffer } = await this.backupStorage.loadBuffer(backupId);
    await this.backupProvider.restoreFromCompressedBuffer(buffer);
    return { restored: artifact };
  }

  



  async getDatabaseRuntimeInfo(): Promise<DatabaseRuntimeInfo> {
    const [healthy, lastIngestion] = await Promise.all([
      this.dbAdapter.ping(),
      this.cnpjRepo.getLastIngestionRun(),
    ]);

    return {
      driver: this.dbAdapter.driver,
      targetSummary: this.dbAdapter.targetSummary,
      healthy,
      backupStorageDriver: this.backupStorage.storageDriver,
      backupTargetSummary: this.backupStorage.targetSummary,
      retentionCount: this.config.backupRetentionCount,
      lastIngestion,
      migrationGuide: {
        activeAdapter:
          this.dbAdapter.driver === 'postgres'
            ? 'PostgresDatabaseAdapter (pg.Pool)'
            : 'SqliteDatabaseAdapter (node:sqlite WAL)',
        availableAdapters: ['sqlite', 'postgres'],
        switchSteps: [
          '1. Provisione PostgreSQL no servidor destino e execute database/schema.postgres.sql.',
          '2. Migre os dados com pgloader data/db/base_cnpj.sqlite "$DATABASE_URL" (ou reimporte os ZIPs).',
          '3. Altere DATABASE_DRIVER=postgres e DATABASE_URL=... no arquivo .env.',
          '4. (Opcional) Altere BACKUP_STORAGE_DRIVER=s3 e BACKUP_S3_BUCKET=... para backups em nuvem.',
          '5. Reinicie o servidor NestJS — zero alterações no código de negócio ou na UI.',
        ],
      },
    };
  }
}
