#!/usr/bin/env node
/**
 * Notorium CNPJ Intelligence — Download oficial dos Dados Abertos CNPJ (RFB)
 *
 * Fonte oficial descoberta via dados.gov.br:
 *   https://arquivos.receitafederal.gov.br/index.php/s/YggdBLfdninEJX9
 * Endpoint WebDAV público para download direto:
 *   https://arquivos.receitafederal.gov.br/public.php/dav/files/YggdBLfdninEJX9/<YYYY-MM>/<Arquivo.zip>
 *
 * Uso:
 *   node scripts/download-rfb.mjs --month 2026-11 --preset minimal
 *   node scripts/download-rfb.mjs --month 2026-11 --preset full
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const SHARE_TOKEN = 'YggdBLfdninEJX9';
const BASE_WEBDAV = `https://arquivos.receitafederal.gov.br/public.php/dav/files/${SHARE_TOKEN}`;

const AUX_FILES = [
  'Cnaes.zip',
  'Motivos.zip',
  'Municipios.zip',
  'Naturezas.zip',
  'Paises.zip',
  'Qualificacoes.zip',
];

const ALL_SHARDS = Array.from({ length: 10 }, (_, i) => i);

const PRESETS = {
  minimal: [
    ...AUX_FILES,
    'Empresas1.zip',
    'Estabelecimentos2.zip',
    ...ALL_SHARDS.map((i) => `Socios${i}.zip`),
    'Simples.zip',
  ],
  balanced: [
    ...AUX_FILES,
    'Empresas1.zip',
    'Empresas2.zip',
    'Estabelecimentos1.zip',
    'Estabelecimentos2.zip',
    'Socios2.zip',
    'Socios3.zip',
    'Simples.zip',
  ],
  full: [
    ...AUX_FILES,
    'Simples.zip',
    ...ALL_SHARDS.map((i) => `Empresas${i}.zip`),
    ...ALL_SHARDS.map((i) => `Estabelecimentos${i}.zip`),
    ...ALL_SHARDS.map((i) => `Socios${i}.zip`),
  ],
};

function parseArgs(argv) {
  const opts = {
    month: '2026-11',
    preset: 'minimal',
    outDir: path.resolve(process.cwd(), 'data/raw'),
    force: false,
    dryRun: false,
  };
  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--month' && argv[i + 1]) opts.month = argv[++i];
    else if (arg === '--preset' && argv[i + 1]) opts.preset = argv[++i];
    else if (arg === '--out' && argv[i + 1]) opts.outDir = path.resolve(argv[++i]);
    else if (arg === '--force') opts.force = true;
    else if (arg === '--dry-run') opts.dryRun = true;
  }
  return opts;
}

function main() {
  const opts = parseArgs(process.argv);
  const files = PRESETS[opts.preset];
  if (!files) {
    console.error(`Preset inválido: "${opts.preset}". Use: minimal | balanced | full`);
    process.exit(1);
  }

  const targetDir = path.join(opts.outDir, opts.month);
  fs.mkdirSync(targetDir, { recursive: true });

  console.log(`[download-rfb] Mês referência: ${opts.month} | Preset: ${opts.preset} (${files.length} arquivos)`);
  console.log(`[download-rfb] Destino: ${targetDir}`);

  for (const file of files) {
    const url = `${BASE_WEBDAV}/${opts.month}/${file}`;
    const dest = path.join(targetDir, file);
    if (fs.existsSync(dest) && !opts.force) {
      const sizeMb = (fs.statSync(dest).size / (1024 * 1024)).toFixed(2);
      console.log(`  [skip] ${file} já existe (${sizeMb} MB)`);
      continue;
    }
    if (opts.dryRun) {
      console.log(`  [dry-run] ${url} -> ${dest}`);
      continue;
    }
    console.log(`  [baixando] ${file}...`);
    execFileSync(
      'curl',
      ['-fSL', '--retry', '3', '--retry-delay', '3', '-C', '-', '-o', dest, url],
      { stdio: 'inherit' },
    );
  }

  console.log('[download-rfb] Concluído.');
}

main();
