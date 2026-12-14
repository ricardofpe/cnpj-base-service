import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BackupOrchestratorService } from './backup-orchestrator.service';
import { SqliteDatabaseAdapter } from '../../infrastructure/database/sqlite/sqlite-database.adapter';
import { SqlCnpjRepository } from '../../infrastructure/database/repositories/sql-cnpj.repository';
import { SqliteBackupProvider } from '../../infrastructure/backup/providers/sqlite-backup.provider';
import { LocalFilesystemBackupStorage } from '../../infrastructure/backup/storage/local-filesystem-backup.storage';
import { S3CompatibleBackupStorage } from '../../infrastructure/backup/storage/s3-compatible-backup.storage';
import { loadAppConfig } from '../../infrastructure/config/app-config';

describe('BackupOrchestratorService (Strategy + Atomic Snapshot & Restore)', () => {
  let tmpDir: string;
  let dbPath: string;
  let backupDir: string;
  let adapter: SqliteDatabaseAdapter;
  let storage: LocalFilesystemBackupStorage;
  let orchestrator: BackupOrchestratorService;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'notorium-backup-test-'));
    dbPath = path.join(tmpDir, 'test.sqlite');
    backupDir = path.join(tmpDir, 'backups');

    adapter = new SqliteDatabaseAdapter(dbPath);
    const repo = new SqlCnpjRepository(adapter);
    const provider = new SqliteBackupProvider(adapter);
    storage = new LocalFilesystemBackupStorage(backupDir);
    const cfg = loadAppConfig({
      DATABASE_DRIVER: 'sqlite',
      SQLITE_DB_PATH: dbPath,
      BACKUP_STORAGE_DRIVER: 'local',
      BACKUP_LOCAL_DIR: backupDir,
      BACKUP_RETENTION_COUNT: '2',
    });

    orchestrator = new BackupOrchestratorService(cfg, adapter, repo, provider, storage);

    await adapter.execute(
      `INSERT INTO empresas (cnpj_basico, razao_social, capital_social) VALUES ('55555555', 'EMPRESA ORIGINAL LTDA', 50000)`,
    );
  });

  afterEach(async () => {
    await adapter.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('cria backup atômico comprimido com SHA-256, aplica rotação de retenção e restaura dados removidos', async () => {
    const first = await orchestrator.createBackup('antes-alteracao');
    expect(first.artifact.driver).toBe('sqlite');
    expect(first.artifact.sha256).toHaveLength(64);
    expect(first.artifact.compressedBytes).toBeGreaterThan(0);

    // Remover dado crítico após backup
    await adapter.execute(`DELETE FROM empresas WHERE cnpj_basico = '55555555'`);
    const gone = await adapter.queryOne(`SELECT * FROM empresas WHERE cnpj_basico = '55555555'`);
    expect(gone).toBeNull();

    // Restaurar backup e confirmar recuperação integral
    await orchestrator.restoreBackup(first.artifact.id);
    const restored = await adapter.queryOne<{ razao_social: string }>(
      `SELECT razao_social FROM empresas WHERE cnpj_basico = '55555555'`,
    );
    expect(restored?.razao_social).toBe('EMPRESA ORIGINAL LTDA');

    // Criar mais 2 backups para validar retenção máxima = 2
    await new Promise((r) => setTimeout(r, 15));
    await orchestrator.createBackup('b2');
    await new Promise((r) => setTimeout(r, 15));
    const third = await orchestrator.createBackup('b3');
    expect(third.prunedCount).toBe(1);

    const listed = await orchestrator.listBackups();
    expect(listed).toHaveLength(2);
  });

  it('rejeita restauração quando o arquivo de backup sofre corrupção de checksum SHA-256', async () => {
    const { artifact } = await orchestrator.createBackup('integridade');
    const filePath = path.join(backupDir, artifact.fileName);
    fs.appendFileSync(filePath, Buffer.from('CORRUPTED_BYTES'));

    await expect(orchestrator.restoreBackup(artifact.id)).rejects.toThrow(
      /Integridade comprometida/,
    );
  });

  it('constrói chaves S3 corretas e exige bucket configurado no S3CompatibleBackupStorage', () => {
    expect(
      () =>
        new S3CompatibleBackupStorage({
          endpoint: 'https://s3.amazonaws.com',
          bucket: '',
          region: 'sa-east-1',
          prefix: 'cnpj',
        }),
    ).toThrow(/BACKUP_S3_BUCKET é obrigatório/);

    const s3 = new S3CompatibleBackupStorage({
      endpoint: 'https://s3.amazonaws.com',
      bucket: 'notorium-prod',
      region: 'sa-east-1',
      prefix: '/cnpj/backups/',
    });
    expect(s3.buildObjectKey('snap.sql.gz')).toBe('cnpj/backups/snap.sql.gz');
    expect(s3.targetSummary).toContain('s3://notorium-prod/cnpj/backups/');
  });

  it('retorna diagnóstico completo de runtime e guia de migração SQLite -> PostgreSQL', async () => {
    const info = await orchestrator.getDatabaseRuntimeInfo();
    expect(info.healthy).toBe(true);
    expect(info.driver).toBe('sqlite');
    expect(info.backupStorageDriver).toBe('local');
    expect(info.migrationGuide.availableAdapters).toEqual(['sqlite', 'postgres']);
    expect(info.migrationGuide.switchSteps.length).toBeGreaterThanOrEqual(4);
  });
});
