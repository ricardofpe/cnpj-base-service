#!/usr/bin/env node













import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { streamZipLines } from './lib/zip-stream.mjs';
import { parseRfbLine } from './populate-db.mjs';

const ROOT_DIR = fileURLToPath(new URL('..', import.meta.url));

function parseArgs(argv) {
  const opts = {
    rawDir: path.join(ROOT_DIR, 'data/raw/2026-11'),
    dbPath: path.join(ROOT_DIR, 'data/db/base_cnpj.sqlite'),
  };
  for (let i = 2; i < argv.length; i += 1) {
    if (argv[i] === '--raw-dir' && argv[i + 1]) opts.rawDir = path.resolve(argv[++i]);
    else if (argv[i] === '--db' && argv[i + 1]) opts.dbPath = path.resolve(argv[++i]);
  }
  return opts;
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
