#!/usr/bin/env node
/**
 * Notorium CNPJ Intelligence — Enriquecimento Offline 100% QSA + Situação Especial
 *
 * Preserva todos os dados já existentes (contadores manuais, call_logs, empresas e estabelecimentos),
 * aplica migração segura das novas colunas do Cartão CNPJ (`situacao_especial`, `data_situacao_especial`,
 * `external_enriched_at`, `external_enriched_source`), atualiza `situacao_especial` a partir de
 * `Estabelecimentos*.zip` e carrega 100% dos Sócios (QSA) de TODOS os 10 shards `Socios0..9.zip`
 * correspondentes às empresas presentes no banco local!
 *
 * Uso:
 *   node scripts/load-all-socios.mjs --raw-dir data/raw/2026-11 --db data/db/notorium_cnpj.sqlite
 */

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { parseRfbLine } from './populate-db.mjs';

const ROOT_DIR = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

function parseArgs(argv) {
  const opts = {
    rawDir: path.join(ROOT_DIR, 'data/raw/2026-11'),
    dbPath: path.join(ROOT_DIR, 'data/db/notorium_cnpj.sqlite'),
  };
  for (let i = 2; i < argv.length; i += 1) {
    if (argv[i] === '--raw-dir' && argv[i + 1]) opts.rawDir = path.resolve(argv[++i]);
    else if (argv[i] === '--db' && argv[i + 1]) opts.dbPath = path.resolve(argv[++i]);
  }
  return opts;
}

async function streamZipLines(zipPath, onLine) {
  return new Promise((resolve, reject) => {
    const child = spawn('unzip', ['-p', zipPath], { stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.setEncoding('latin1');
    const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    let count = 0;
    rl.on('line', (line) => {
      if (!line) return;
      count += 1;
      onLine(line);
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0 || code === null) resolve(count);
      else reject(new Error(`unzip falhou (${code}) em ${path.basename(zipPath)}`));
    });
  });
}

function listZips(rawDir, prefix) {
  return fs
    .readdirSync(rawDir)
    .filter((f) => f.toLowerCase().startsWith(prefix.toLowerCase()) && f.endsWith('.zip'))
    .sort()
    .map((f) => path.join(rawDir, f));
}

function ensureCartaoColumns(db) {
  const existingCols = new Set(
    db.prepare(`PRAGMA table_info(estabelecimentos)`).all().map((c) => String(c.name)),
  );
  const toAdd = [
    ['situacao_especial', 'TEXT'],
    ['data_situacao_especial', 'TEXT'],
    ['external_enriched_at', 'TEXT'],
    ['external_enriched_source', 'TEXT'],
  ];
  for (const [col, type] of toAdd) {
    if (!existingCols.has(col)) {
      db.exec(`ALTER TABLE estabelecimentos ADD COLUMN ${col} ${type}`);
      console.log(`  [migration] Coluna adicionada em estabelecimentos: ${col}`);
    }
  }
}

async function main() {
  const started = Date.now();
  const opts = parseArgs(process.argv);
  const db = new DatabaseSync(opts.dbPath);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');

  console.log('[load-all-socios] Garantindo colunas completas do Cartão CNPJ...');
  ensureCartaoColumns(db);

  const loadedBasicos = new Set(
    db.prepare(`SELECT DISTINCT cnpj_basico FROM estabelecimentos`).all().map((r) => String(r.cnpj_basico)),
  );
  const loadedCnpjs = new Set(
    db.prepare(`SELECT cnpj FROM estabelecimentos`).all().map((r) => String(r.cnpj)),
  );
  console.log(`[load-all-socios] Raízes CNPJ no banco: ${loadedBasicos.size.toLocaleString('pt-BR')} (${loadedCnpjs.size.toLocaleString('pt-BR')} estabelecimentos)`);

  // 1. Backfill situacao_especial e data_situacao_especial dos Estabelecimentos*.zip
  const estabZips = listZips(opts.rawDir, 'Estabelecimentos');
  const updateSpecial = db.prepare(`
    UPDATE estabelecimentos
    SET situacao_especial = ?, data_situacao_especial = ?
    WHERE cnpj = ?
  `);
  let specialUpdated = 0;
  db.exec('BEGIN');
  try {
    for (const z of estabZips) {
      await streamZipLines(z, (line) => {
        const basico = line.slice(1, 9);
        if (!loadedBasicos.has(basico)) return;
        const f = parseRfbLine(line);
        const cnpj = `${f[0]}${f[1]}${f[2]}`;
        if (!loadedCnpjs.has(cnpj)) return;
        const sitEsp = f[28] || '';
        const dtSitEsp = f[29] || '';
        if (sitEsp || dtSitEsp) {
          updateSpecial.run(sitEsp, dtSitEsp, cnpj);
          specialUpdated += 1;
        }
      });
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  console.log(`[1/2] Situação Especial atualizada: ${specialUpdated.toLocaleString('pt-BR')} registros com situação especial.`);

  // 2. Carregar 100% dos Socios*.zip (todos os 10 shards!)
  const socioZips = listZips(opts.rawDir, 'Socios');
  console.log(`[2/2] Processando ${socioZips.length} shards de Sócios (${socioZips.map((z) => path.basename(z)).join(', ')})...`);

  const insertSocio = db.prepare(`
    INSERT INTO socios (
      cnpj_basico, identificador_socio, nome_socio, cnpj_cpf_socio,
      qualificacao_socio, data_entrada_sociedade, pais,
      representante_legal, nome_representante, qualificacao_representante, faixa_etaria
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  let totalSocios = 0;
  const empresasComQsa = new Set();

  db.exec('BEGIN');
  try {
    db.exec('DELETE FROM socios');
    for (const z of socioZips) {
      let shardCount = 0;
      await streamZipLines(z, (line) => {
        const basico = line.slice(1, 9);
        if (!loadedBasicos.has(basico)) return;
        const f = parseRfbLine(line);
        insertSocio.run(
          f[0], f[1] || '', f[2] || '', f[3] || '',
          f[4] || '', f[5] || '', f[6] || '',
          f[7] || '', f[8] || '', f[9] || '', f[10] || '',
        );
        shardCount += 1;
        totalSocios += 1;
        empresasComQsa.add(f[0]);
      });
      console.log(`  [${path.basename(z)}] +${shardCount.toLocaleString('pt-BR')} sócios carregados`);
    }

    db.prepare(`
      UPDATE ingestion_runs
      SET socios_count = ?
      WHERE id = (SELECT MAX(id) FROM ingestion_runs)
    `).run(totalSocios);

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  db.exec('ANALYZE');
  db.close();

  const elapsed = ((Date.now() - started) / 1000).toFixed(1);
  console.log(
    `\n[load-all-socios] Concluído em ${elapsed}s | Total de Sócios (QSA): ${totalSocios.toLocaleString('pt-BR')} | Empresas com QSA: ${empresasComQsa.size.toLocaleString('pt-BR')}`,
  );
}

main().catch((err) => {
  console.error('[load-all-socios] Erro fatal:', err);
  process.exit(1);
});
