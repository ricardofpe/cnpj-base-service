import { Inject, Injectable } from '@nestjs/common';
import { BackupArtifact, DatabaseRuntimeInfo } from '../../domain/entities/backup.entity';
import { BackupProviderPort, BackupStoragePort } from '../../domain/ports/backup.port';
import { CnpjRepositoryPort } from '../../domain/ports/cnpj-repository.port';
import { DatabaseAdapterPort } from '../../domain/ports/database.port';
import {
  APP_CONFIG,
  BACKUP_PROVIDER,
  BACKUP_STORAGE,
  CNPJ_REPOSITORY,
  DATABASE_ADAPTER,
} from '../../domain/ports/tokens';
import { AppConfig } from '../../infrastructure/config/app-config';

/**
 * Orquestrador de Backups e Diagnóstico de Migração de Banco de Dados.
 *
 * Implementação:
 * - Combina os Strategy Ports `BackupProviderPort` (SQLite `VACUUM INTO` ou PostgreSQL `pg_dump`)
 *   e `BackupStoragePort` (Filesystem local ou S3-compatível).
 * - Aplica política automática de retenção (`prune`) após cada backup criado.
 * - Expõe status da conexão ativa (`ping`) e roteiro de transição SQLite -> PostgreSQL.
 */
@Injectable()
export class BackupOrchestratorService {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(DATABASE_ADAPTER) private readonly dbAdapter: DatabaseAdapterPort,
    @Inject(CNPJ_REPOSITORY) private readonly cnpjRepo: CnpjRepositoryPort,
    @Inject(BACKUP_PROVIDER) private readonly backupProvider: BackupProviderPort,
    @Inject(BACKUP_STORAGE) private readonly backupStorage: BackupStoragePort,
  ) {}

  /**
   * Gera um novo backup comprimido + SHA-256, grava no storage configurado e aplica rotação.
   */
  async createBackup(label?: string): Promise<{ artifact: BackupArtifact; prunedCount: number }> {
    const snapshot = await this.backupProvider.createCompressedSnapshot(label);
    const artifact = await this.backupStorage.save(snapshot, label);
    const prunedCount = await this.backupStorage.prune(this.config.backupRetentionCount);
    return { artifact, prunedCount };
  }

  /**
   * Lista os backups disponíveis no destino de armazenamento configurado.
   */
  async listBackups(): Promise<BackupArtifact[]> {
    return this.backupStorage.list();
  }

  /**
   * Valida integridade SHA-256 de um backup e restaura no banco de dados ativo.
   */
  async restoreBackup(backupId: string): Promise<{ restored: BackupArtifact }> {
    const { artifact, buffer } = await this.backupStorage.loadBuffer(backupId);
    await this.backupProvider.restoreFromCompressedBuffer(buffer);
    return { restored: artifact };
  }

  /**
   * Retorna informações de runtime sobre o adapter de banco ativo, storage de backup,
   * último lote RFB ingerido e passos exatos para migrar de local para remoto.
   */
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
          '2. Migre os dados com pgloader data/db/notorium_cnpj.sqlite "$DATABASE_URL" (ou reimporte os ZIPs).',
          '3. Altere DATABASE_DRIVER=postgres e DATABASE_URL=... no arquivo .env.',
          '4. (Opcional) Altere BACKUP_STORAGE_DRIVER=s3 e BACKUP_S3_BUCKET=... para backups em nuvem.',
          '5. Reinicie o servidor NestJS — zero alterações no código de negócio ou na UI.',
        ],
      },
    };
  }
}
