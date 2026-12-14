import path from 'node:path';
import dotenv from 'dotenv';
import { BackupStorageDriver, DatabaseDriver } from '../../domain/entities/backup.entity';

export interface AppConfig {
  port: number;
  corsOrigin: string;
  databaseDriver: DatabaseDriver;
  sqliteDbPath: string;
  postgresUrl: string;
  postgresSsl: boolean;
  backupStorageDriver: BackupStorageDriver;
  backupLocalDir: string;
  backupRetentionCount: number;
  s3Endpoint: string;
  s3Bucket: string;
  s3Region: string;
  s3Prefix: string;
}

/**
 * Carrega e valida as variáveis de ambiente de banco de dados e backup.
 * Permite alternar SQLite <-> PostgreSQL e Local <-> S3 apenas alterando `.env`.
 */
export function loadAppConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  dotenv.config({ path: path.resolve(process.cwd(), '../.env') });
  dotenv.config({ path: path.resolve(process.cwd(), '.env') });

  const rawDriver = (env.DATABASE_DRIVER || 'sqlite').toLowerCase();
  const databaseDriver: DatabaseDriver = rawDriver === 'postgres' ? 'postgres' : 'sqlite';

  const rawStorage = (env.BACKUP_STORAGE_DRIVER || 'local').toLowerCase();
  const backupStorageDriver: BackupStorageDriver = rawStorage === 's3' ? 's3' : 'local';

  const defaultDbPath = path.resolve(__dirname, '../../../../data/db/notorium_cnpj.sqlite');
  const defaultBackupDir = path.resolve(__dirname, '../../../../data/backups');

  return {
    port: Number(env.PORT || 3001),
    corsOrigin: env.CORS_ORIGIN || 'http://localhost:5173',
    databaseDriver,
    sqliteDbPath: env.SQLITE_DB_PATH
      ? path.resolve(process.cwd(), env.SQLITE_DB_PATH)
      : defaultDbPath,
    postgresUrl: env.DATABASE_URL || '',
    postgresSsl: env.DATABASE_SSL === 'true',
    backupStorageDriver,
    backupLocalDir: env.BACKUP_LOCAL_DIR
      ? path.resolve(process.cwd(), env.BACKUP_LOCAL_DIR)
      : defaultBackupDir,
    backupRetentionCount: Math.max(1, Number(env.BACKUP_RETENTION_COUNT || 10)),
    s3Endpoint: env.BACKUP_S3_ENDPOINT || '',
    s3Bucket: env.BACKUP_S3_BUCKET || '',
    s3Region: env.BACKUP_S3_REGION || 'sa-east-1',
    s3Prefix: env.BACKUP_S3_PREFIX || 'cnpj/',
  };
}
