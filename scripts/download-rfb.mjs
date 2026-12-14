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
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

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
    month: 'latest',
    preset: 'minimal',
    outDir: path.resolve(process.cwd(), 'data/raw'),
    force: false,
    dryRun: false,
  };
  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--month' && argv[i + 1]) opts.month = argv[++i];
    else if (arg === '--latest') opts.month = 'latest';
    else if (arg === '--preset' && argv[i + 1]) opts.preset = argv[++i];
    else if (arg === '--out' && argv[i + 1]) opts.outDir = path.resolve(argv[++i]);
    else if (arg === '--force') opts.force = true;
    else if (arg === '--dry-run') opts.dryRun = true;
  }
  return opts;
}

async function findLatestMonth() {
  const response = await fetch(`${BASE_WEBDAV}/`, {
    method: 'PROPFIND',
    headers: { Depth: '1', 'Content-Type': 'application/xml; charset=utf-8' },
    body: '<d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>',
  });
  if (!response.ok) {
    throw new Error(`Não foi possível listar as competências da Receita (${response.status}). Informe --month YYYY-MM.`);
  }
  const xml = await response.text();
  const months = [...xml.matchAll(/(20\d{2}-(0[1-9]|1[0-2]))/g)]
    .map((match) => match[1])
    .sort();
  if (months.length === 0) throw new Error('Nenhuma competência YYYY-MM encontrada na listagem WebDAV da Receita.');
  return months.at(-1);
}

async function downloadFile(url, dest) {
  const partialPath = `${dest}.part`;
  let lastError;
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    try {
      const partialSize = fs.existsSync(partialPath) ? fs.statSync(partialPath).size : 0;
      const headers = partialSize > 0 ? { Range: `bytes=${partialSize}-` } : {};
      const response = await fetch(url, { headers });
      if (response.status === 416 && partialSize > 0) {
        const expectedTotal = Number(response.headers.get('content-range')?.match(/\*\/(\d+)$/)?.[1]);
        if (Number.isFinite(expectedTotal) && expectedTotal === partialSize) {
          if (fs.existsSync(dest)) fs.unlinkSync(dest);
          fs.renameSync(partialPath, dest);
          return;
        }
      }
      if (!response.ok || !response.body) {
        throw new Error(`HTTP ${response.status} ao baixar ${path.basename(dest)}`);
      }

      const append = partialSize > 0 && response.status === 206;
      await pipeline(
        Readable.fromWeb(response.body),
        fs.createWriteStream(partialPath, { flags: append ? 'a' : 'w' }),
      );

      const downloadedSize = fs.statSync(partialPath).size;
      const contentRange = response.headers.get('content-range');
      const contentLength = Number(response.headers.get('content-length'));
      const expectedTotal = contentRange ? Number(contentRange.match(/\/(\d+)$/)?.[1]) : contentLength;
      if (downloadedSize === 0 || (Number.isFinite(expectedTotal) && expectedTotal > 0 && downloadedSize !== expectedTotal)) {
        throw new Error(`Download incompleto de ${path.basename(dest)} (${downloadedSize}/${expectedTotal || '?'} bytes)`);
      }

      if (fs.existsSync(dest)) fs.unlinkSync(dest);
      fs.renameSync(partialPath, dest);
      return;
    } catch (err) {
      lastError = err;
      console.warn(`  [tentativa ${attempt}/4] ${err.message}`);
      if (attempt < 4) await new Promise((resolve) => setTimeout(resolve, attempt * 3000));
    }
  }
  throw lastError;
}

async function main() {
  const opts = parseArgs(process.argv);
  const files = PRESETS[opts.preset];
  if (!files) {
    console.error(`Preset inválido: "${opts.preset}". Use: minimal | balanced | full`);
    process.exit(1);
  }

  if (opts.month === 'latest') {
    opts.month = await findLatestMonth();
    console.log(`[download-rfb] Competência mais recente encontrada: ${opts.month}`);
  }
  if (!/^20\d{2}-(0[1-9]|1[0-2])$/.test(opts.month)) {
    console.error(`Competência inválida: "${opts.month}". Use YYYY-MM ou latest.`);
    process.exit(1);
  }

  const targetDir = path.join(opts.outDir, opts.month);
  fs.mkdirSync(targetDir, { recursive: true });

  console.log(`[download-rfb] Mês referência: ${opts.month} | Preset: ${opts.preset} (${files.length} arquivos)`);
  console.log(`[download-rfb] Destino: ${targetDir}`);

  for (const file of files) {
    const url = `${BASE_WEBDAV}/${opts.month}/${file}`;
    const dest = path.join(targetDir, file);
    if (fs.existsSync(dest) && fs.statSync(dest).size > 0 && !opts.force) {
      const sizeMb = (fs.statSync(dest).size / (1024 * 1024)).toFixed(2);
      console.log(`  [skip] ${file} já existe (${sizeMb} MB)`);
      continue;
    }
    if (opts.dryRun) {
      console.log(`  [dry-run] ${url} -> ${dest}`);
      continue;
    }
    console.log(`  [baixando] ${file}...`);
    await downloadFile(url, dest);
  }

  console.log('[download-rfb] Concluído.');
}

main().catch((err) => {
  console.error('[download-rfb] Erro fatal:', err.message);
  process.exit(1);
});
