import {
  PostgresDatabaseAdapter,
  convertPlaceholdersToPostgres,
} from './postgres/postgres-database.adapter';
import { SqliteDatabaseAdapter } from './sqlite/sqlite-database.adapter';
import { loadAppConfig } from '../config/app-config';

describe('Database Portability (Hexagonal Ports & Adapters)', () => {
  it('traduz placeholders posicionais SQLite (?) para PostgreSQL ($1..$n)', () => {
    const sql = 'SELECT * FROM estabelecimentos WHERE uf = ? AND situacao_cadastral = ? LIMIT ? OFFSET ?';
    expect(convertPlaceholdersToPostgres(sql)).toBe(
      'SELECT * FROM estabelecimentos WHERE uf = $1 AND situacao_cadastral = $2 LIMIT $3 OFFSET $4',
    );
  });

  it('valida obrigatoriedade de DATABASE_URL e mascara credenciais no PostgresDatabaseAdapter', async () => {
    expect(() => new PostgresDatabaseAdapter('')).toThrow(/DATABASE_URL é obrigatório/);

    const pgAdapter = new PostgresDatabaseAdapter(
      'postgresql://notorium_user:super_secret_123@db.empresa.local:5432/notorium_cnpj',
    );
    expect(pgAdapter.driver).toBe('postgres');
    expect(pgAdapter.targetSummary).toBe(
      'postgresql://notorium_user:***@db.empresa.local:5432/notorium_cnpj',
    );
    expect(pgAdapter.targetSummary).not.toContain('super_secret_123');
    await pgAdapter.close();
  });

  it('inicializa schema automaticamente e responde ping no SqliteDatabaseAdapter', async () => {
    const sqlite = new SqliteDatabaseAdapter(':memory:');
    expect(sqlite.driver).toBe('sqlite');
    expect(await sqlite.ping()).toBe(true);
    const tables = await sqlite.query<{ name: string }>(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('empresas', 'estabelecimentos', 'accountants')`,
    );
    expect(tables.map((t) => t.name).sort()).toEqual(['accountants', 'empresas', 'estabelecimentos']);
    await sqlite.close();
  });

  it('alterna drivers de banco e backup dinamicamente apenas por variáveis de ambiente', () => {
    const localCfg = loadAppConfig({
      DATABASE_DRIVER: 'sqlite',
      BACKUP_STORAGE_DRIVER: 'local',
      BACKUP_RETENTION_COUNT: '7',
    });
    expect(localCfg.databaseDriver).toBe('sqlite');
    expect(localCfg.backupStorageDriver).toBe('local');
    expect(localCfg.backupRetentionCount).toBe(7);

    const cloudCfg = loadAppConfig({
      DATABASE_DRIVER: 'postgres',
      DATABASE_URL: 'postgresql://app:pwd@rds.internal:5432/cnpj',
      DATABASE_SSL: 'true',
      BACKUP_STORAGE_DRIVER: 's3',
      BACKUP_S3_BUCKET: 'notorium-backups',
    });
    expect(cloudCfg.databaseDriver).toBe('postgres');
    expect(cloudCfg.postgresSsl).toBe(true);
    expect(cloudCfg.backupStorageDriver).toBe('s3');
    expect(cloudCfg.s3Bucket).toBe('notorium-backups');
  });
});
