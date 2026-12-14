import { Module } from '@nestjs/common';
import {
  APP_CONFIG,
  BACKUP_PROVIDER,
  BACKUP_STORAGE,
  DATABASE_ADAPTER,
} from '../../domain/ports/tokens';
import { BackupProviderPort, BackupStoragePort } from '../../domain/ports/backup.port';
import { DatabaseAdapterPort } from '../../domain/ports/database.port';
import { AppConfig } from '../config/app-config';
import { SqliteDatabaseAdapter } from '../database/sqlite/sqlite-database.adapter';
import { SqliteBackupProvider } from './providers/sqlite-backup.provider';
import { PostgresBackupProvider } from './providers/postgres-backup.provider';
import { LocalFilesystemBackupStorage } from './storage/local-filesystem-backup.storage';
import { S3CompatibleBackupStorage } from './storage/s3-compatible-backup.storage';

/**
 * Módulo NestJS que implementa o Strategy Pattern para provedores e destinos de backup.
 *
 * Seleciona automaticamente:
 * - `BACKUP_PROVIDER`: `SqliteBackupProvider` ou `PostgresBackupProvider` conforme `DATABASE_DRIVER`.
 * - `BACKUP_STORAGE`: `LocalFilesystemBackupStorage` ou `S3CompatibleBackupStorage` conforme `BACKUP_STORAGE_DRIVER`.
 */
@Module({
  providers: [
    {
      provide: BACKUP_PROVIDER,
      inject: [APP_CONFIG, DATABASE_ADAPTER],
      useFactory: (config: AppConfig, adapter: DatabaseAdapterPort): BackupProviderPort => {
        if (config.databaseDriver === 'postgres') {
          return new PostgresBackupProvider(config.postgresUrl);
        }
        return new SqliteBackupProvider(adapter as SqliteDatabaseAdapter);
      },
    },
    {
      provide: BACKUP_STORAGE,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig): BackupStoragePort => {
        if (config.backupStorageDriver === 's3') {
          return new S3CompatibleBackupStorage({
            endpoint: config.s3Endpoint,
            bucket: config.s3Bucket,
            region: config.s3Region,
            prefix: config.s3Prefix,
          });
        }
        return new LocalFilesystemBackupStorage(config.backupLocalDir);
      },
    },
  ],
  exports: [BACKUP_PROVIDER, BACKUP_STORAGE],
})
export class BackupInfrastructureModule {}
