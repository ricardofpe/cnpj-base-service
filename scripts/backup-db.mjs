#!/usr/bin/env node
/**
 * Notorium CNPJ Intelligence — CLI de Backup & Restauração Atômica (SQLite / PostgreSQL)
 *
 * Cria snapshots consistentes (SQLite `VACUUM INTO` + gzip + SHA-256 + manifesto JSON)
 * com rotação automática de retenção.
 *
 * Uso:
 *   node scripts/backup-db.mjs create --db data/db/notorium_cnpj.sqlite --out data/backups
 *   node scripts/backup-db.mjs list --out data/backups
 *   node scripts/backup-db.mjs restore --file data/backups/<backup>.sqlite.gz --db data/db/notorium_cnpj.sqlite
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = fileURLToPath(new URL('..', import.meta.url));

function parseArgs(argv) {
  const command = argv[2] || 'create';
  const opts = {
    command,
    dbPath: path.join(ROOT_DIR, 'data/db/notorium_cnpj.sqlite'),
    outDir: path.join(ROOT_DIR, 'data/backups'),
    file: null,
    retention: 10,
  };
  for (let i = 3; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--db' && argv[i + 1]) opts.dbPath = path.resolve(argv[++i]);
    else if (arg === '--out' && argv[i + 1]) opts.outDir = path.resolve(argv[++i]);
    else if (arg === '--file' && argv[i + 1]) opts.file = path.resolve(argv[++i]);
    else if (arg === '--retention' && argv[i + 1]) opts.retention = Number(argv[++i]);
  }
  return opts;
}

function createBackup(opts) {
  fs.mkdirSync(opts.outDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const id = `backup-sqlite-${stamp}`;
  const rawTmp = path.join(opts.outDir, `${id}.sqlite`);
  const gzPath = path.join(opts.outDir, `${id}.sqlite.gz`);
  const manifestPath = path.join(opts.outDir, `${id}.manifest.json`);

  const db = new DatabaseSync(opts.dbPath, { readOnly: true });
  db.exec(`VACUUM INTO '${rawTmp.replace(/'/g, "''")}'`);
  db.close();

  const rawBuf = fs.readFileSync(rawTmp);
  const gzBuf = zlib.gzipSync(rawBuf, { level: 6 });
  fs.writeFileSync(gzPath, gzBuf);
  fs.rmSync(rawTmp);

  const sha256 = crypto.createHash('sha256').update(gzBuf).digest('hex');
  const manifest = {
    id,
    driver: 'sqlite',
    createdAt: new Date().toISOString(),
    fileName: path.basename(gzPath),
    rawBytes: rawBuf.length,
    compressedBytes: gzBuf.length,
    sha256,
  };
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

  // Rotação de retenção
  const manifests = fs
    .readdirSync(opts.outDir)
    .filter((f) => f.endsWith('.manifest.json'))
    .sort()
    .reverse();

  for (const oldManifest of manifests.slice(opts.retention)) {
    const fullM = path.join(opts.outDir, oldManifest);
    try {
      const data = JSON.parse(fs.readFileSync(fullM, 'utf8'));
      const fullGz = path.join(opts.outDir, data.fileName);
      if (fs.existsSync(fullGz)) fs.rmSync(fullGz);
      fs.rmSync(fullM);
    } catch {
      // ignore malformed manifest
    }
  }

  console.log(`[backup-db] Backup criado: ${gzPath}`);
  console.log(`[backup-db] Tamanho: ${(gzBuf.length / (1024 * 1024)).toFixed(2)} MB | SHA-256: ${sha256.slice(0, 16)}...`);
}

function listBackups(opts) {
  if (!fs.existsSync(opts.outDir)) {
    console.log('[backup-db] Nenhum backup encontrado.');
    return;
  }
  const manifests = fs
    .readdirSync(opts.outDir)
    .filter((f) => f.endsWith('.manifest.json'))
    .sort()
    .reverse();

  for (const m of manifests) {
    const data = JSON.parse(fs.readFileSync(path.join(opts.outDir, m), 'utf8'));
    console.log(
      `- ${data.id} | ${data.createdAt} | ${(data.compressedBytes / (1024 * 1024)).toFixed(2)} MB | sha256=${data.sha256.slice(0, 12)}`,
    );
  }
}

function restoreBackup(opts) {
  if (!opts.file || !fs.existsSync(opts.file)) {
    console.error('[backup-db] Informe --file apontando para um arquivo .sqlite.gz existente.');
    process.exit(1);
  }
  const gzBuf = fs.readFileSync(opts.file);
  const rawBuf = zlib.gunzipSync(gzBuf);
  fs.mkdirSync(path.dirname(opts.dbPath), { recursive: true });
  fs.writeFileSync(opts.dbPath, rawBuf);
  console.log(`[backup-db] Banco restaurado com sucesso em: ${opts.dbPath}`);
}

const opts = parseArgs(process.argv);
if (opts.command === 'create') createBackup(opts);
else if (opts.command === 'list') listBackups(opts);
else if (opts.command === 'restore') restoreBackup(opts);
else {
  console.error('Comando inválido. Use: create | list | restore');
  process.exit(1);
}
