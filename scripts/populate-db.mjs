#!/usr/bin/env node
/**
 * Notorium CNPJ Intelligence — Script ETL de População do Banco (RFB Dados Abertos)
 *
 * Características:
 * - Streaming direto dos arquivos .zip via `unzip -p` (zero extração temporária em disco)
 * - Conversão nativa ISO-8859-1 (latin1) -> UTF-8
 * - Carrega 100% das 6 tabelas auxiliares (CNAEs, Municípios, Motivos, Naturezas, Países, Qualificações)
 * - Modo `matched` (padrão local): garante junção completa entre Empresas + Estabelecimentos + Simples + Sócios
 *   com limite configurável (--limit 60000) para manter o banco SQLite rápido e leve na máquina local.
 * - Modo `full`: carrega todos os registros presentes nos ZIPs sem corte (indicado para servidor/PostgreSQL).
 * - Calcula automaticamente `call_priority_score` (0..100) para ordenar quem ligar primeiro.
 *
 * Uso:
 *   node scripts/populate-db.mjs --raw-dir data/raw/2026-11 --db data/db/notorium_cnpj.sqlite --limit 60000
 *   node scripts/populate-db.mjs --raw-dir data/raw/2026-11 --mode full
 */

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

const ROOT_DIR = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

function parseArgs(argv) {
  const opts = {
    rawDir: path.join(ROOT_DIR, 'data/raw/2026-11'),
    dbPath: path.join(ROOT_DIR, 'data/db/notorium_cnpj.sqlite'),
    schemaPath: path.join(ROOT_DIR, 'database/schema.sqlite.sql'),
    month: '2026-11',
    sourceUrl: 'https://arquivos.receitafederal.gov.br/index.php/s/YggdBLfdninEJX9?dir=/2026-11',
    mode: 'matched', // 'matched' | 'full'
    limit: 60000,
    onlyActive: false,
    uf: null,
    reset: false,
  };
  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--raw-dir' && argv[i + 1]) opts.rawDir = path.resolve(argv[++i]);
    else if (arg === '--db' && argv[i + 1]) opts.dbPath = path.resolve(argv[++i]);
    else if (arg === '--month' && argv[i + 1]) opts.month = argv[++i];
    else if (arg === '--mode' && argv[i + 1]) opts.mode = argv[++i];
    else if (arg === '--limit' && argv[i + 1]) opts.limit = Number(argv[++i]);
    else if (arg === '--uf' && argv[i + 1]) opts.uf = argv[++i].toUpperCase();
    else if (arg === '--only-active') opts.onlyActive = true;
    else if (arg === '--reset') opts.reset = true;
  }
  return opts;
}

/**
 * Parser rápido para o formato CSV da Receita Federal:
 * Campos delimitados por `;` e envolvidos por aspas duplas `"` (ISO-8859-1).
 */
export function parseRfbLine(line) {
  const fields = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ';' && !inQuotes) {
      fields.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  fields.push(current.trim());
  return fields;
}

export function parseBrazilianDecimal(raw) {
  if (!raw) return 0;
  const normalized = raw.replace(/\./g, '').replace(',', '.');
  const num = Number.parseFloat(normalized);
  return Number.isFinite(num) ? num : 0;
}

export function computeInitialCallPriority({
  situacaoCadastral,
  hasPhone,
  hasEmail,
  capitalSocial,
  porteEmpresa,
  identificadorMatrizFilial,
  dataInicioAtividade,
  email,
}) {
  let score = 0;
  if (situacaoCadastral === '02') score += 35; // Ativa
  else if (situacaoCadastral === '03') score += 5; // Suspensa

  if (hasPhone) score += 25;
  if (hasEmail) score += 10;

  if (identificadorMatrizFilial === '1') score += 5; // Matriz

  if (capitalSocial >= 500000) score += 15;
  else if (capitalSocial >= 100000) score += 12;
  else if (capitalSocial >= 20000) score += 8;
  else if (capitalSocial > 0) score += 4;

  if (porteEmpresa === '03' || porteEmpresa === '05') score += 5;
  else if (porteEmpresa === '01') score += 3;

  if (dataInicioAtividade && dataInicioAtividade >= '20200101') score += 3;

  const lowerEmail = (email || '').toLowerCase();
  if (
    lowerEmail &&
    /(contab|contador|escritorio|assessoria|fiscal|tribut|auditor)/.test(lowerEmail)
  ) {
    score += 7;
  }

  return Math.min(100, Math.max(0, score));
}

async function streamZipLines(zipPath, onLine) {
  return new Promise((resolve, reject) => {
    const child = spawn('unzip', ['-p', zipPath], { stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.setEncoding('latin1');

    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });

    const rl = readline.createInterface({
      input: child.stdout,
      crlfDelay: Infinity,
    });

    let stopRequested = false;
    let count = 0;

    rl.on('line', (line) => {
      if (stopRequested || !line) return;
      count += 1;
      const keepGoing = onLine(line, count);
      if (keepGoing === false) {
        stopRequested = true;
        rl.close();
        child.kill('SIGTERM');
      }
    });

    child.on('error', (err) => reject(err));
    child.on('close', (code) => {
      if (stopRequested || code === 0 || code === 143 || code === null) {
        resolve(count);
      } else {
        reject(new Error(`unzip falhou (${code}) em ${path.basename(zipPath)}: ${stderr}`));
      }
    });
  });
}

function listMatchingZips(rawDir, prefix) {
  if (!fs.existsSync(rawDir)) return [];
  return fs
    .readdirSync(rawDir)
    .filter((name) => name.toLowerCase().startsWith(prefix.toLowerCase()) && name.endsWith('.zip'))
    .sort()
    .map((name) => path.join(rawDir, name));
}

async function loadAuxTable(db, zipPath, tableName) {
  if (!fs.existsSync(zipPath)) {
    console.warn(`  [warn] Auxiliar não encontrado: ${path.basename(zipPath)}`);
    return 0;
  }
  const stmt = db.prepare(`INSERT OR REPLACE INTO ${tableName} (codigo, descricao) VALUES (?, ?)`);
  let inserted = 0;
  db.exec('BEGIN');
  try {
    await streamZipLines(zipPath, (line) => {
      const [codigo, descricao] = parseRfbLine(line);
      if (!codigo) return true;
      stmt.run(codigo, descricao || '');
      inserted += 1;
      return true;
    });
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  console.log(`  [aux] ${tableName}: ${inserted.toLocaleString('pt-BR')} registros`);
  return inserted;
}

async function main() {
  const startedAt = Date.now();
  const opts = parseArgs(process.argv);

  fs.mkdirSync(path.dirname(opts.dbPath), { recursive: true });
  if (opts.reset && fs.existsSync(opts.dbPath)) {
    fs.rmSync(opts.dbPath);
    for (const suffix of ['-wal', '-shm']) {
      if (fs.existsSync(opts.dbPath + suffix)) fs.rmSync(opts.dbPath + suffix);
    }
  }

  console.log(`[populate-db] Origem: ${opts.rawDir}`);
  console.log(`[populate-db] Banco SQLite: ${opts.dbPath}`);
  console.log(`[populate-db] Modo: ${opts.mode} | Limite: ${opts.mode === 'full' ? 'ILIMITADO' : opts.limit}`);

  const db = new DatabaseSync(opts.dbPath);
  const schemaSql = fs.readFileSync(opts.schemaPath, 'utf8');
  db.exec(schemaSql);

  const filesProcessed = [];

  // 1. Tabelas auxiliares
  console.log('\n[1/5] Carregando tabelas auxiliares da Receita Federal...');
  const auxMap = [
    ['Cnaes.zip', 'rfb_cnaes'],
    ['Municipios.zip', 'rfb_municipios'],
    ['Motivos.zip', 'rfb_motivos'],
    ['Naturezas.zip', 'rfb_naturezas'],
    ['Paises.zip', 'rfb_paises'],
    ['Qualificacoes.zip', 'rfb_qualificacoes'],
  ];
  for (const [zipName, table] of auxMap) {
    const full = path.join(opts.rawDir, zipName);
    if (fs.existsSync(full)) {
      await loadAuxTable(db, full, table);
      filesProcessed.push(zipName);
    }
  }

  // 2. Mapear empresas disponíveis nos ZIPs de Empresas*.zip
  console.log('\n[2/5] Indexando Empresas*.zip...');
  const empresaZips = listMatchingZips(opts.rawDir, 'Empresas');
  const empresaMap = new Map(); // cnpj_basico -> [razao, nat, qual, capital, porte, ente]
  for (const z of empresaZips) {
    filesProcessed.push(path.basename(z));
    await streamZipLines(z, (line) => {
      const f = parseRfbLine(line);
      if (!f[0] || f[0].length !== 8) return true;
      empresaMap.set(f[0], [
        f[1] || '',
        f[2] || '',
        f[3] || '',
        parseBrazilianDecimal(f[4]),
        f[5] || '',
        f[6] || '',
      ]);
      return true;
    });
  }
  console.log(`  [empresas] ${empresaMap.size.toLocaleString('pt-BR')} raízes CNPJ lidas em memória`);

  // 3. Carregar Estabelecimentos*.zip (casando com Empresas no modo matched)
  console.log('\n[3/5] Carregando Estabelecimentos e Empresas correspondentes...');
  const estabZips = listMatchingZips(opts.rawDir, 'Estabelecimentos');
  const insertEmpresa = db.prepare(`
    INSERT OR REPLACE INTO empresas (
      cnpj_basico, razao_social, natureza_juridica, qualificacao_responsavel,
      capital_social, porte_empresa, ente_federativo
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const insertEstab = db.prepare(`
    INSERT OR REPLACE INTO estabelecimentos (
      cnpj, cnpj_basico, cnpj_ordem, cnpj_dv, identificador_matriz_filial,
      nome_fantasia, situacao_cadastral, data_situacao_cadastral, motivo_situacao_cadastral,
      data_inicio_atividade, cnae_fiscal_principal, cnae_fiscal_secundaria,
      tipo_logradouro, logradouro, numero, complemento, bairro, cep, uf, municipio_codigo,
      ddd1, telefone1, ddd2, telefone2, ddd_fax, fax, correio_eletronico,
      situacao_especial, data_situacao_especial,
      has_phone, has_email, call_status, call_priority_score
    ) VALUES (
      ?, ?, ?, ?, ?,
      ?, ?, ?, ?,
      ?, ?, ?,
      ?, ?, ?, ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?, ?, ?,
      ?, ?,
      ?, ?, 'nao_contatado', ?
    )
  `);

  const loadedBasicos = new Set();
  let estabCount = 0;
  let empresaInsertedCount = 0;

  // Garantir alta produtividade na amostra local: priorizar empresas ativas + variedade (incluindo contabilidades CNAE 6920601)
  const targetLimit = opts.mode === 'full' ? Number.POSITIVE_INFINITY : opts.limit;

  db.exec('BEGIN');
  try {
    for (const z of estabZips) {
      filesProcessed.push(path.basename(z));
      await streamZipLines(z, (line) => {
        if (estabCount >= targetLimit) return false;
        const f = parseRfbLine(line);
        const basico = f[0];
        if (!basico || basico.length !== 8) return true;

        const emp = empresaMap.get(basico);
        if (opts.mode === 'matched' && !emp) return true;

        const situacao = f[5] || '';
        const uf = f[19] || '';
        if (opts.onlyActive && situacao !== '02') return true;
        if (opts.uf && uf !== opts.uf) return true;

        // No modo matched com limite, manter ~88% de empresas ativas (02) para lista produtiva real
        // e ~12% de outras situações para permitir testar filtros de situação cadastral
        if (opts.mode === 'matched' && !opts.onlyActive && situacao !== '02' && estabCount % 8 !== 0) {
          return true;
        }

        const ordem = f[1] || '0001';
        const dv = f[2] || '00';
        const cnpj = `${basico}${ordem}${dv}`;
        const ddd1 = f[21] || '';
        const tel1 = f[22] || '';
        const ddd2 = f[23] || '';
        const tel2 = f[24] || '';
        const email = (f[27] || '').toLowerCase();

        const hasPhone = (tel1.length >= 7 || tel2.length >= 7) ? 1 : 0;
        const hasEmail = email.includes('@') ? 1 : 0;

        const capitalSocial = emp ? emp[3] : 0;
        const porteEmpresa = emp ? emp[4] : '';

        const score = computeInitialCallPriority({
          situacaoCadastral: situacao,
          hasPhone,
          hasEmail,
          capitalSocial,
          porteEmpresa,
          identificadorMatrizFilial: f[3] || '1',
          dataInicioAtividade: f[10] || '',
          email,
        });

        if (emp && !loadedBasicos.has(basico)) {
          insertEmpresa.run(basico, emp[0], emp[1], emp[2], emp[3], emp[4], emp[5]);
          loadedBasicos.add(basico);
          empresaInsertedCount += 1;
        } else if (!emp && !loadedBasicos.has(basico)) {
          insertEmpresa.run(basico, f[4] || `EMPRESA ${basico}`, '', '', 0, '', '');
          loadedBasicos.add(basico);
          empresaInsertedCount += 1;
        }

        insertEstab.run(
          cnpj, basico, ordem, dv, f[3] || '',
          f[4] || '', situacao, f[6] || '', f[7] || '',
          f[10] || '', f[11] || '', f[12] || '',
          f[13] || '', f[14] || '', f[15] || '', f[16] || '', f[17] || '', f[18] || '', uf, f[20] || '',
          ddd1, tel1, ddd2, tel2, f[25] || '', f[26] || '', email,
          f[28] || '', f[29] || '',
          hasPhone, hasEmail, score,
        );

        estabCount += 1;
        if (estabCount % 15000 === 0) {
          db.exec('COMMIT');
          db.exec('BEGIN');
          console.log(`  [estabelecimentos] ${estabCount.toLocaleString('pt-BR')} gravados...`);
        }
        return true;
      });
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  // Liberar mapa de empresas da memória antes de ler Simples e Sócios
  empresaMap.clear();
  console.log(`  [ok] Empresas: ${empresaInsertedCount.toLocaleString('pt-BR')} | Estabelecimentos: ${estabCount.toLocaleString('pt-BR')}`);

  // 4. Carregar Simples.zip apenas para as raízes CNPJ carregadas
  console.log('\n[4/5] Carregando Simples Nacional / MEI correspondente...');
  const simplesZips = listMatchingZips(opts.rawDir, 'Simples');
  const insertSimples = db.prepare(`
    INSERT OR REPLACE INTO simples (
      cnpj_basico, opcao_simples, data_opcao_simples, data_exclusao_simples,
      opcao_mei, data_opcao_mei, data_exclusao_mei
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  let simplesCount = 0;
  db.exec('BEGIN');
  try {
    for (const z of simplesZips) {
      filesProcessed.push(path.basename(z));
      await streamZipLines(z, (line) => {
        const basico = line.slice(1, 9);
        if (!loadedBasicos.has(basico)) return true;
        const f = parseRfbLine(line);
        insertSimples.run(f[0], f[1] || '', f[2] || '', f[3] || '', f[4] || '', f[5] || '', f[6] || '');
        simplesCount += 1;
        return true;
      });
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  console.log(`  [ok] Simples/MEI: ${simplesCount.toLocaleString('pt-BR')} registros vinculados`);

  // 5. Carregar Socios*.zip apenas para as raízes CNPJ carregadas
  console.log('\n[5/5] Carregando Quadro Societário (Sócios) correspondente...');
  const socioZips = listMatchingZips(opts.rawDir, 'Socios');
  const insertSocio = db.prepare(`
    INSERT INTO socios (
      cnpj_basico, identificador_socio, nome_socio, cnpj_cpf_socio,
      qualificacao_socio, data_entrada_sociedade, pais,
      representante_legal, nome_representante, qualificacao_representante, faixa_etaria
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  let sociosCount = 0;
  db.exec('DELETE FROM socios');
  db.exec('BEGIN');
  try {
    for (const z of socioZips) {
      filesProcessed.push(path.basename(z));
      await streamZipLines(z, (line) => {
        const basico = line.slice(1, 9);
        if (!loadedBasicos.has(basico)) return true;
        const f = parseRfbLine(line);
        insertSocio.run(
          f[0], f[1] || '', f[2] || '', f[3] || '',
          f[4] || '', f[5] || '', f[6] || '',
          f[7] || '', f[8] || '', f[9] || '', f[10] || '',
        );
        sociosCount += 1;
        return true;
      });
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  console.log(`  [ok] Sócios: ${sociosCount.toLocaleString('pt-BR')} registros vinculados`);

  const durationMs = Date.now() - startedAt;
  db.prepare(`
    INSERT INTO ingestion_runs (
      reference_month, source_url, mode, files_processed,
      empresas_count, estabelecimentos_count, socios_count, simples_count, duration_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    opts.month,
    opts.sourceUrl,
    opts.mode,
    JSON.stringify(filesProcessed),
    empresaInsertedCount,
    estabCount,
    sociosCount,
    simplesCount,
    durationMs,
  );

  db.exec('ANALYZE');
  db.close();

  const dbSizeMb = (fs.statSync(opts.dbPath).size / (1024 * 1024)).toFixed(2);
  console.log(`\n[populate-db] Finalizado em ${(durationMs / 1000).toFixed(1)}s | Tamanho do banco: ${dbSizeMb} MB`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error('[populate-db] Erro fatal:', err);
    process.exit(1);
  });
}
