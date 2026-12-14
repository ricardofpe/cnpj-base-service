#!/usr/bin/env node
/**
 * Notorium CNPJ Intelligence — Enriquecimento / Importação via APIs Públicas Oficiais (Zero CAPTCHA)
 *
 * Cadeia multi-provedor com failover automático:
 *   1) BrasilAPI    (https://brasilapi.com.br/api/cnpj/v1/:cnpj)
 *   2) MinhaReceita (https://minhareceita.org/:cnpj)
 *   3) Publica CNPJ.ws (https://publica.cnpj.ws/cnpj/:cnpj)
 *
 * Uso:
 *   node scripts/enrich-cnpj-api.mjs --cnpj 19197157000187
 *   node scripts/enrich-cnpj-api.mjs --missing-qsa --limit 20 --delay 1200
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const ROOT_DIR = fileURLToPath(new URL('..', import.meta.url));

function parseArgs(argv) {
  const opts = {
    dbPath: path.join(ROOT_DIR, 'data/db/notorium_cnpj.sqlite'),
    cnpj: null,
    missingQsa: false,
    limit: 20,
    delayMs: 1000,
    apiBase: 'http://127.0.0.1:3001',
  };
  for (let i = 2; i < argv.length; i += 1) {
    if (argv[i] === '--db' && argv[i + 1]) opts.dbPath = path.resolve(argv[++i]);
    else if (argv[i] === '--cnpj' && argv[i + 1]) opts.cnpj = argv[++i].replace(/\D/g, '');
    else if (argv[i] === '--missing-qsa') opts.missingQsa = true;
    else if (argv[i] === '--limit' && argv[i + 1]) opts.limit = Number(argv[++i]);
    else if (argv[i] === '--delay' && argv[i + 1]) opts.delayMs = Number(argv[++i]);
    else if (argv[i] === '--api' && argv[i + 1]) opts.apiBase = argv[++i];
  }
  return opts;
}

async function enrichViaBackend(apiBase, cnpj) {
  const res = await fetch(`${apiBase}/api/cnpjs/${cnpj}/enrich`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${await res.text()}`);
  }
  return res.json();
}

async function main() {
  const opts = parseArgs(process.argv);
  const targets = [];

  if (opts.cnpj) {
    targets.push(opts.cnpj);
  } else if (opts.missingQsa) {
    const db = new DatabaseSync(opts.dbPath, { readOnly: true });
    const rows = db
      .prepare(
        `
        SELECT e.cnpj
        FROM estabelecimentos e
        WHERE e.situacao_cadastral = '02'
          AND NOT EXISTS (SELECT 1 FROM socios s WHERE s.cnpj_basico = e.cnpj_basico)
        ORDER BY e.data_inicio_atividade DESC
        LIMIT ?
        `,
      )
      .all(opts.limit);
    db.close();
    for (const r of rows) targets.push(String(r.cnpj));
  } else {
    console.log('Uso: node scripts/enrich-cnpj-api.mjs --cnpj 19197157000187');
    console.log(' ou: node scripts/enrich-cnpj-api.mjs --missing-qsa --limit 20');
    process.exit(0);
  }

  console.log(`[enrich-cnpj-api] Enriquecendo ${targets.length} CNPJ(s) via ${opts.apiBase}...`);
  let ok = 0;
  let fail = 0;

  for (let i = 0; i < targets.length; i += 1) {
    const cnpj = targets[i];
    try {
      const result = await enrichViaBackend(opts.apiBase, cnpj);
      ok += 1;
      console.log(
        `  [${i + 1}/${targets.length}] OK ${cnpj} | ${result.detail.razaoSocial} | QSA: ${result.detail.socios.length} | CNAEs sec.: ${result.detail.cnaesSecundarios.length} | fonte: ${result.provider}`,
      );
    } catch (err) {
      fail += 1;
      console.warn(`  [${i + 1}/${targets.length}] FALHA ${cnpj}: ${err.message}`);
    }
    if (i < targets.length - 1 && opts.delayMs > 0) {
      await new Promise((r) => setTimeout(r, opts.delayMs));
    }
  }

  console.log(`[enrich-cnpj-api] Finalizado: ${ok} enriquecidos, ${fail} falhas.`);
}

main().catch((err) => {
  console.error('[enrich-cnpj-api] Erro fatal:', err);
  process.exit(1);
});
