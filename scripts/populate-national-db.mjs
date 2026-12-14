#!/usr/bin/env node
/**
 * Notorium CNPJ Intelligence — Carga Nacional Completa (100% CNPJs Ativos do Brasil)
 *
 * Arquitetura de Alta Performance e Baixo Uso de Memória/Disco:
 *   1. Usa Bitset compacto (12,5 MB RAM para 100.000.000 raízes CNPJ) — zero OOM.
 *   2. Insere em staging SQLite SEM índices secundários/triggers (5-10x mais rápido).
 *   3. Carrega 100% dos estabelecimentos ATIVOS (situacao_cadastral = '02') de Estabelecimentos0..9.zip,
 *      100% das empresas correspondentes de Empresas0..9.zip, Simples.zip e 100% do QSA de Socios0..9.zip.
 *   4. Constrói índices B-tree enxutos + índices FTS5 external-content (empresas_fts, fantasia_fts, socios_fts)
 *      em C nativo via `rebuild` para busca instantânea (<10ms) por Razão Social, Fantasia e Nome de Sócio/QSA.
 *   5. Pré-computa facetas (rfb_facet_states, rfb_facet_cnaes, rfb_facet_municipios) para dropdowns em <1ms.
 *   6. Preserva contadores manuais e call_logs existentes e faz swap atômico do banco.
 *
 * Uso:
 *   node scripts/populate-national-db.mjs \
 *     --raw-dir data/raw/2026-11 \
 *     --db data/db/notorium_cnpj.sqlite \
 *     --cleanup-raw
 */

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { streamZipLines } from './lib/zip-stream.mjs';

function parseArgs(argv) {
  const opts = {
    rawDir: path.resolve(process.cwd(), 'data/raw/2026-11'),
    dbPath: path.resolve(process.cwd(), 'data/db/notorium_cnpj.sqlite'),
    includeInactive: false,
    cleanupRaw: false,
    incremental: false,
    referenceMonth: null,
  };
  for (let i = 2; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--raw-dir' && argv[i + 1]) opts.rawDir = path.resolve(argv[++i]);
    else if (a === '--db' && argv[i + 1]) opts.dbPath = path.resolve(argv[++i]);
    else if (a === '--include-inactive') opts.includeInactive = true;
    else if (a === '--cleanup-raw') opts.cleanupRaw = true;
    else if (a === '--incremental') opts.incremental = true;
    else if (a === '--month' && argv[i + 1]) opts.referenceMonth = argv[++i];
  }
  if (!opts.referenceMonth) opts.referenceMonth = path.basename(opts.rawDir);
  return opts;
}

/**
 * Parser ultrarrápido para o formato oficial RFB (`"campo1";"campo2";...`).
 * Fast-path em C++ (`split('";"')`) cobre ~99,99% das linhas; fallback char-by-char
 * trata casos raros com ponto-e-vírgula ou aspas escapadas dentro de valores.
 */
function parseRfbCsvLine(line, expectedCols = 0) {
  if (
    expectedCols > 0 &&
    line.charCodeAt(0) === 34 &&
    line.charCodeAt(line.length - 1) === 34 &&
    line.indexOf('""') === -1
  ) {
    const fast = line.slice(1, -1).split('";"');
    if (fast.length === expectedCols) {
      return fast;
    }
  }
  const fields = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line.charCodeAt(i);
    if (ch === 34) {
      if (inQuotes && line.charCodeAt(i + 1) === 34) {
        cur += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === 59 && !inQuotes) {
      fields.push(cur.trim());
      cur = '';
    } else {
      cur += line[i];
    }
  }
  fields.push(cur.trim());
  return fields;
}

function parseBrazilianFloat(val) {
  if (!val) return 0;
  const n = Number(val.replace(/\./g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
}

function createCoreTablesWithoutIndexes(db) {
  db.exec(`
    CREATE TABLE rfb_cnaes (codigo TEXT PRIMARY KEY, descricao TEXT NOT NULL);
    CREATE TABLE rfb_municipios (codigo TEXT PRIMARY KEY, descricao TEXT NOT NULL);
    CREATE TABLE rfb_motivos (codigo TEXT PRIMARY KEY, descricao TEXT NOT NULL);
    CREATE TABLE rfb_naturezas (codigo TEXT PRIMARY KEY, descricao TEXT NOT NULL);
    CREATE TABLE rfb_paises (codigo TEXT PRIMARY KEY, descricao TEXT NOT NULL);
    CREATE TABLE rfb_qualificacoes (codigo TEXT PRIMARY KEY, descricao TEXT NOT NULL);

    CREATE TABLE empresas (
      cnpj_basico TEXT PRIMARY KEY,
      razao_social TEXT NOT NULL,
      natureza_juridica TEXT,
      qualificacao_responsavel TEXT,
      capital_social REAL NOT NULL DEFAULT 0,
      porte_empresa TEXT,
      ente_federativo TEXT
    );

    CREATE TABLE simples (
      cnpj_basico TEXT PRIMARY KEY,
      opcao_simples TEXT,
      data_opcao_simples TEXT,
      data_exclusao_simples TEXT,
      opcao_mei TEXT,
      data_opcao_mei TEXT,
      data_exclusao_mei TEXT
    );

    CREATE TABLE estabelecimentos (
      cnpj TEXT PRIMARY KEY,
      cnpj_basico TEXT NOT NULL,
      cnpj_ordem TEXT NOT NULL,
      cnpj_dv TEXT NOT NULL,
      identificador_matriz_filial TEXT,
      nome_fantasia TEXT,
      situacao_cadastral TEXT,
      data_situacao_cadastral TEXT,
      motivo_situacao_cadastral TEXT,
      data_inicio_atividade TEXT,
      cnae_fiscal_principal TEXT,
      cnae_fiscal_secundaria TEXT,
      tipo_logradouro TEXT,
      logradouro TEXT,
      numero TEXT,
      complemento TEXT,
      bairro TEXT,
      cep TEXT,
      uf TEXT,
      municipio_codigo TEXT,
      ddd1 TEXT,
      telefone1 TEXT,
      ddd2 TEXT,
      telefone2 TEXT,
      ddd_fax TEXT,
      fax TEXT,
      correio_eletronico TEXT,
      situacao_especial TEXT,
      data_situacao_especial TEXT,
      external_enriched_at TEXT,
      external_enriched_source TEXT,
      has_phone INTEGER NOT NULL DEFAULT 0,
      has_email INTEGER NOT NULL DEFAULT 0,
      call_status TEXT NOT NULL DEFAULT 'nao_contatado',
      call_priority_score INTEGER NOT NULL DEFAULT 0,
      last_called_at TEXT,
      next_callback_at TEXT,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE socios (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cnpj_basico TEXT NOT NULL,
      identificador_socio TEXT,
      nome_socio TEXT,
      cnpj_cpf_socio TEXT,
      qualificacao_socio TEXT,
      data_entrada_sociedade TEXT,
      pais TEXT,
      representante_legal TEXT,
      nome_representante TEXT,
      qualificacao_representante TEXT,
      faixa_etaria TEXT
    );

    CREATE TABLE accountants (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nome TEXT NOT NULL,
      escritorio TEXT,
      crc TEXT,
      cnpj_escritorio TEXT,
      telefone TEXT,
      whatsapp TEXT,
      email TEXT,
      uf TEXT,
      municipio TEXT,
      origem TEXT NOT NULL DEFAULT 'manual',
      confianca INTEGER NOT NULL DEFAULT 50,
      observacoes TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE cnpj_accountants (
      cnpj TEXT NOT NULL,
      accountant_id INTEGER NOT NULL,
      is_primary INTEGER NOT NULL DEFAULT 1,
      relationship_source TEXT NOT NULL DEFAULT 'manual',
      confidence INTEGER NOT NULL DEFAULT 50,
      notes TEXT,
      linked_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (cnpj, accountant_id),
      FOREIGN KEY (cnpj) REFERENCES estabelecimentos(cnpj) ON DELETE CASCADE,
      FOREIGN KEY (accountant_id) REFERENCES accountants(id) ON DELETE CASCADE
    );

    CREATE TABLE call_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cnpj TEXT NOT NULL,
      accountant_id INTEGER,
      outcome TEXT NOT NULL,
      contacted_person TEXT,
      phone_used TEXT,
      notes TEXT,
      next_callback_at TEXT,
      created_by TEXT NOT NULL DEFAULT 'operador',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (cnpj) REFERENCES estabelecimentos(cnpj) ON DELETE CASCADE,
      FOREIGN KEY (accountant_id) REFERENCES accountants(id) ON DELETE SET NULL
    );

    CREATE TABLE ingestion_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      reference_month TEXT NOT NULL,
      source_url TEXT,
      mode TEXT NOT NULL,
      files_processed TEXT NOT NULL,
      empresas_count INTEGER NOT NULL DEFAULT 0,
      estabelecimentos_count INTEGER NOT NULL DEFAULT 0,
      socios_count INTEGER NOT NULL DEFAULT 0,
      simples_count INTEGER NOT NULL DEFAULT 0,
      accountants_detected INTEGER NOT NULL DEFAULT 0,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE rfb_facet_states (uf TEXT PRIMARY KEY, count INTEGER NOT NULL);
    CREATE TABLE rfb_facet_cnaes (codigo TEXT PRIMARY KEY, descricao TEXT NOT NULL, count INTEGER NOT NULL);
    CREATE TABLE rfb_facet_municipios (
      uf TEXT NOT NULL,
      codigo TEXT NOT NULL,
      descricao TEXT NOT NULL,
      count INTEGER NOT NULL,
      PRIMARY KEY (uf, codigo)
    );
  `);
}

function createIndexesAndFts(db) {
  db.exec(`PRAGMA temp_store = FILE; PRAGMA cache_size = -524288;`);
  console.log('[5/7] Criando índices B-tree enxutos...');
  const t0 = Date.now();
  const indexes = [
    `CREATE INDEX idx_estab_basico ON estabelecimentos(cnpj_basico)`,
    `CREATE INDEX idx_estab_inicio ON estabelecimentos(data_inicio_atividade DESC)`,
    `CREATE INDEX idx_estab_sit_phone_inicio ON estabelecimentos(situacao_cadastral, has_phone, data_inicio_atividade DESC)`,
    `CREATE INDEX idx_estab_uf_inicio ON estabelecimentos(uf, data_inicio_atividade DESC)`,
    `CREATE INDEX idx_estab_cnae ON estabelecimentos(cnae_fiscal_principal)`,
    `CREATE INDEX idx_estab_municipio ON estabelecimentos(municipio_codigo)`,
    `CREATE INDEX idx_estab_call_status ON estabelecimentos(call_status) WHERE call_status <> 'nao_contatado'`,
    `CREATE INDEX idx_estab_email ON estabelecimentos(correio_eletronico) WHERE correio_eletronico <> ''`,
    `CREATE INDEX idx_socios_basico ON socios(cnpj_basico)`,
    `CREATE INDEX idx_accountants_email ON accountants(email)`,
    `CREATE INDEX idx_accountants_telefone ON accountants(telefone)`,
    `CREATE INDEX idx_cnpj_accountants_acc ON cnpj_accountants(accountant_id)`,
    `CREATE INDEX idx_call_logs_cnpj ON call_logs(cnpj, created_at DESC)`,
  ];
  for (const sql of indexes) {
    const t = Date.now();
    db.exec(sql);
    const name = sql.match(/INDEX (\w+)/)?.[1] || sql;
    console.log(`  [idx] ${name} (${((Date.now() - t) / 1000).toFixed(1)}s)`);
  }
  console.log(`  [idx] Total B-tree: ${((Date.now() - t0) / 1000).toFixed(1)}s`);

  console.log('[6/7] Construindo índices FTS5 (External-Content) para Busca Profunda (<10ms)...');
  const tf1 = Date.now();
  db.exec(`
    CREATE VIRTUAL TABLE empresas_fts USING fts5(
      razao_social,
      content='empresas',
      content_rowid='rowid',
      tokenize='unicode61 remove_diacritics 2'
    );
    INSERT INTO empresas_fts(empresas_fts) VALUES('rebuild');
  `);
  console.log(`  [fts5] empresas_fts concluído (${((Date.now() - tf1) / 1000).toFixed(1)}s)`);

  const tf2 = Date.now();
  db.exec(`
    CREATE VIRTUAL TABLE fantasia_fts USING fts5(
      nome_fantasia,
      content='estabelecimentos',
      content_rowid='rowid',
      tokenize='unicode61 remove_diacritics 2'
    );
    INSERT INTO fantasia_fts(fantasia_fts) VALUES('rebuild');
  `);
  console.log(`  [fts5] fantasia_fts concluído (${((Date.now() - tf2) / 1000).toFixed(1)}s)`);

  const tf3 = Date.now();
  db.exec(`
    CREATE VIRTUAL TABLE socios_fts USING fts5(
      nome_socio,
      content='socios',
      content_rowid='id',
      tokenize='unicode61 remove_diacritics 2'
    );
    INSERT INTO socios_fts(socios_fts) VALUES('rebuild');
  `);
  console.log(`  [fts5] socios_fts concluído (${((Date.now() - tf3) / 1000).toFixed(1)}s)`);

  const tf4 = Date.now();
  db.exec(`
    CREATE VIRTUAL TABLE email_fts USING fts5(
      correio_eletronico,
      content='estabelecimentos',
      content_rowid='rowid',
      tokenize='unicode61 remove_diacritics 2'
    );
    INSERT INTO email_fts(email_fts) VALUES('rebuild');
  `);
  console.log(`  [fts5] email_fts concluído (${((Date.now() - tf4) / 1000).toFixed(1)}s)`);

  // Triggers para manter FTS5 sincronizado após a carga em lote
  db.exec(`
    CREATE TRIGGER empresas_fts_ai AFTER INSERT ON empresas BEGIN
      INSERT INTO empresas_fts(rowid, razao_social) VALUES (new.rowid, new.razao_social);
    END;
    CREATE TRIGGER empresas_fts_ad AFTER DELETE ON empresas BEGIN
      INSERT INTO empresas_fts(empresas_fts, rowid, razao_social) VALUES ('delete', old.rowid, old.razao_social);
    END;
    CREATE TRIGGER empresas_fts_au AFTER UPDATE OF razao_social ON empresas BEGIN
      INSERT INTO empresas_fts(empresas_fts, rowid, razao_social) VALUES ('delete', old.rowid, old.razao_social);
      INSERT INTO empresas_fts(rowid, razao_social) VALUES (new.rowid, new.razao_social);
    END;

    CREATE TRIGGER fantasia_fts_ai AFTER INSERT ON estabelecimentos BEGIN
      INSERT INTO fantasia_fts(rowid, nome_fantasia) VALUES (new.rowid, new.nome_fantasia);
    END;
    CREATE TRIGGER fantasia_fts_ad AFTER DELETE ON estabelecimentos BEGIN
      INSERT INTO fantasia_fts(fantasia_fts, rowid, nome_fantasia) VALUES ('delete', old.rowid, old.nome_fantasia);
    END;
    CREATE TRIGGER fantasia_fts_au AFTER UPDATE OF nome_fantasia ON estabelecimentos BEGIN
      INSERT INTO fantasia_fts(fantasia_fts, rowid, nome_fantasia) VALUES ('delete', old.rowid, old.nome_fantasia);
      INSERT INTO fantasia_fts(rowid, nome_fantasia) VALUES (new.rowid, new.nome_fantasia);
    END;

    CREATE TRIGGER socios_fts_ai AFTER INSERT ON socios BEGIN
      INSERT INTO socios_fts(rowid, nome_socio) VALUES (new.id, new.nome_socio);
    END;
    CREATE TRIGGER socios_fts_ad AFTER DELETE ON socios BEGIN
      INSERT INTO socios_fts(socios_fts, rowid, nome_socio) VALUES ('delete', old.id, old.nome_socio);
    END;
    CREATE TRIGGER socios_fts_au AFTER UPDATE OF nome_socio ON socios BEGIN
      INSERT INTO socios_fts(socios_fts, rowid, nome_socio) VALUES ('delete', old.id, old.nome_socio);
      INSERT INTO socios_fts(rowid, nome_socio) VALUES (new.id, new.nome_socio);
    END;

    CREATE TRIGGER email_fts_ai AFTER INSERT ON estabelecimentos BEGIN
      INSERT INTO email_fts(rowid, correio_eletronico) VALUES (new.rowid, new.correio_eletronico);
    END;
    CREATE TRIGGER email_fts_ad AFTER DELETE ON estabelecimentos BEGIN
      INSERT INTO email_fts(email_fts, rowid, correio_eletronico) VALUES ('delete', old.rowid, old.correio_eletronico);
    END;
    CREATE TRIGGER email_fts_au AFTER UPDATE OF correio_eletronico ON estabelecimentos BEGIN
      INSERT INTO email_fts(email_fts, rowid, correio_eletronico) VALUES ('delete', old.rowid, old.correio_eletronico);
      INSERT INTO email_fts(rowid, correio_eletronico) VALUES (new.rowid, new.correio_eletronico);
    END;
  `);
}

function buildPrecomputedFacets(db) {
  console.log('[7/7] Pré-computando facetas de filtros (UF, Top CNAEs, Municípios)...');
  const t = Date.now();
  db.exec(`
    DELETE FROM rfb_facet_states;
    INSERT INTO rfb_facet_states (uf, count)
    SELECT uf, COUNT(*) FROM estabelecimentos WHERE uf <> '' GROUP BY uf;

    DELETE FROM rfb_facet_cnaes;
    INSERT INTO rfb_facet_cnaes (codigo, descricao, count)
    SELECT e.cnae_fiscal_principal, COALESCE(c.descricao, e.cnae_fiscal_principal), COUNT(*) AS qty
    FROM estabelecimentos e
    LEFT JOIN rfb_cnaes c ON c.codigo = e.cnae_fiscal_principal
    WHERE e.cnae_fiscal_principal <> ''
    GROUP BY e.cnae_fiscal_principal
    ORDER BY qty DESC
    LIMIT 100;

    DELETE FROM rfb_facet_municipios;
    INSERT INTO rfb_facet_municipios (uf, codigo, descricao, count)
    SELECT e.uf, e.municipio_codigo, COALESCE(m.descricao, e.municipio_codigo), COUNT(*)
    FROM estabelecimentos e
    LEFT JOIN rfb_municipios m ON m.codigo = e.municipio_codigo
    WHERE e.uf <> '' AND e.municipio_codigo <> ''
    GROUP BY e.uf, e.municipio_codigo;
  `);
  console.log(`  [facets] Pré-computadas em ${((Date.now() - t) / 1000).toFixed(1)}s`);
}

function preserveExistingUserEnrichments(newDb, oldDbPath) {
  if (!fs.existsSync(oldDbPath)) return { accountants: 0, links: 0, calls: 0 };
  console.log('[preserve] Migrando contadores e histórico de ligações existentes...');
  const oldDb = new DatabaseSync(oldDbPath, { readOnly: true });
  let accountantsCopied = 0;
  let linksCopied = 0;
  let callsCopied = 0;
  try {
    const oldAccs = oldDb.prepare(`SELECT * FROM accountants`).all();
    const oldLinks = oldDb.prepare(`SELECT * FROM cnpj_accountants`).all();
    const oldCalls = oldDb.prepare(`SELECT * FROM call_logs`).all();
    const oldStatuses = oldDb
      .prepare(`SELECT cnpj, call_status, last_called_at, next_callback_at FROM estabelecimentos WHERE call_status <> 'nao_contatado'`)
      .all();

    const insAcc = newDb.prepare(`
      INSERT OR IGNORE INTO accountants (
        id, nome, escritorio, crc, cnpj_escritorio, telefone, whatsapp, email,
        uf, municipio, origem, confianca, observacoes, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insLink = newDb.prepare(`
      INSERT OR IGNORE INTO cnpj_accountants (
        cnpj, accountant_id, is_primary, relationship_source, confidence, notes, linked_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    const insCall = newDb.prepare(`
      INSERT INTO call_logs (
        cnpj, accountant_id, outcome, contacted_person, phone_used,
        notes, next_callback_at, created_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const updSt = newDb.prepare(`
      UPDATE estabelecimentos
      SET call_status = ?, last_called_at = ?, next_callback_at = ?
      WHERE cnpj = ?
    `);
    const existsCnpj = newDb.prepare(`SELECT 1 FROM estabelecimentos WHERE cnpj = ?`);

    newDb.exec('BEGIN');
    for (const a of oldAccs) {
      insAcc.run(
        a.id, a.nome, a.escritorio, a.crc, a.cnpj_escritorio, a.telefone, a.whatsapp, a.email,
        a.uf, a.municipio, a.origem, a.confianca, a.observacoes, a.created_at, a.updated_at,
      );
      accountantsCopied += 1;
    }
    for (const l of oldLinks) {
      if (existsCnpj.get(l.cnpj)) {
        insLink.run(l.cnpj, l.accountant_id, l.is_primary, l.relationship_source, l.confidence, l.notes, l.linked_at);
        linksCopied += 1;
      }
    }
    for (const c of oldCalls) {
      if (existsCnpj.get(c.cnpj)) {
        insCall.run(c.cnpj, c.accountant_id, c.outcome, c.contacted_person, c.phone_used, c.notes, c.next_callback_at, c.created_by, c.created_at);
        callsCopied += 1;
      }
    }
    for (const s of oldStatuses) {
      updSt.run(s.call_status, s.last_called_at, s.next_callback_at, s.cnpj);
    }
    newDb.exec('COMMIT');
  } finally {
    oldDb.close();
  }
  console.log(`  [preserve] Contadores: ${accountantsCopied} | Vínculos: ${linksCopied} | Ligações: ${callsCopied}`);
  return { accountants: accountantsCopied, links: linksCopied, calls: callsCopied };
}

async function main() {
  const opts = parseArgs(process.argv);
  const startedAt = Date.now();
  const stagingPath = `${opts.dbPath}.national.tmp`;

  if (opts.incremental && !fs.existsSync(opts.dbPath)) {
    throw new Error(`O banco ${opts.dbPath} ainda não existe. Faça a carga inicial sem --incremental.`);
  }

  fs.mkdirSync(path.dirname(opts.dbPath), { recursive: true });
  if (!opts.incremental) {
    for (const suffix of ['', '-wal', '-shm']) {
      if (fs.existsSync(stagingPath + suffix)) fs.unlinkSync(stagingPath + suffix);
    }
  }

  const db = new DatabaseSync(opts.incremental ? opts.dbPath : stagingPath);
  db.exec(opts.incremental
    ? 'PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA temp_store = MEMORY; PRAGMA cache_size = -65536; PRAGMA foreign_keys = ON;'
    : 'PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF; PRAGMA temp_store = MEMORY; PRAGMA cache_size = -262144; PRAGMA locking_mode = EXCLUSIVE; PRAGMA foreign_keys = OFF;');
  if (opts.incremental) db.exec('PRAGMA busy_timeout = 8000;');

  if (opts.incremental) {
    const requiredTables = [
      'rfb_cnaes', 'rfb_municipios', 'rfb_motivos', 'rfb_naturezas', 'rfb_paises', 'rfb_qualificacoes',
      'empresas', 'simples', 'estabelecimentos', 'socios', 'ingestion_runs',
      'rfb_facet_states', 'rfb_facet_cnaes', 'rfb_facet_municipios',
      'empresas_fts', 'fantasia_fts', 'socios_fts', 'email_fts',
    ];
    const existingTables = new Set(db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all().map((row) => row.name));
    const missingTables = requiredTables.filter((name) => !existingTables.has(name));
    if (missingTables.length) {
      db.close();
      throw new Error(`Banco sem estrutura de carga nacional (${missingTables.join(', ')}).`);
    }
  } else {
    createCoreTablesWithoutIndexes(db);
  }

  const filesProcessed = [];

  // 0. Tabelas Auxiliares (6/6)
  console.log('[0/7] Carregando 6 tabelas auxiliares RFB...');
  const auxMap = [
    ['Cnaes.zip', 'rfb_cnaes'],
    ['Municipios.zip', 'rfb_municipios'],
    ['Motivos.zip', 'rfb_motivos'],
    ['Naturezas.zip', 'rfb_naturezas'],
    ['Paises.zip', 'rfb_paises'],
    ['Qualificacoes.zip', 'rfb_qualificacoes'],
  ];
  if (opts.incremental) {
    const requiredFiles = [
      ...auxMap.map(([file]) => file),
      'Simples.zip',
      ...Array.from({ length: 10 }, (_, i) => `Empresas${i}.zip`),
      ...Array.from({ length: 10 }, (_, i) => `Estabelecimentos${i}.zip`),
      ...Array.from({ length: 10 }, (_, i) => `Socios${i}.zip`),
    ];
    const missingFiles = requiredFiles.filter((file) => !fs.existsSync(path.join(opts.rawDir, file)));
    if (missingFiles.length) {
      db.close();
      throw new Error(`Atualização incremental requer o snapshot completo da Receita. Arquivos ausentes: ${missingFiles.join(', ')}`);
    }
  }
  for (const [fileName, table] of auxMap) {
    const fp = path.join(opts.rawDir, fileName);
    if (!fs.existsSync(fp)) continue;
    filesProcessed.push(fileName);
    const stmt = db.prepare(`INSERT OR REPLACE INTO ${table} (codigo, descricao) VALUES (?, ?)`);
    db.exec('BEGIN');
    if (opts.incremental) db.exec(`DELETE FROM ${table}`);
    await streamZipLines(fp, (line) => {
      const [codigo, descricao] = parseRfbCsvLine(line);
      if (codigo) stmt.run(codigo, descricao || '');
    });
    db.exec('COMMIT');
  }

  // Bitset de 12,5 MB para todas as 100.000.000 raízes CNPJ possíveis (00000000..99999999)
  const activeRoots = new Uint8Array(12_500_000);
  const setRoot = (num) => {
    if (num >= 0 && num < 100_000_000) activeRoots[num >>> 3] |= 1 << (num & 7);
  };
  const hasRoot = (num) => {
    if (num < 0 || num >= 100_000_000) return false;
    return (activeRoots[num >>> 3] & (1 << (num & 7))) !== 0;
  };

  // 1. Estabelecimentos0..9.zip (100% dos CNPJs Ativos do Brasil)
  const estabFiles = fs
    .readdirSync(opts.rawDir)
    .filter((f) => /^Estabelecimentos\d+\.zip$/i.test(f))
    .sort();
  console.log(`[1/7] Processando ${estabFiles.length} shards de Estabelecimentos (${opts.includeInactive ? 'TODOS' : '100% ATIVOS'})...`);

  const insEstab = db.prepare(`
    INSERT INTO estabelecimentos (
      cnpj, cnpj_basico, cnpj_ordem, cnpj_dv, identificador_matriz_filial,
      nome_fantasia, situacao_cadastral, data_situacao_cadastral, motivo_situacao_cadastral,
      data_inicio_atividade, cnae_fiscal_principal, cnae_fiscal_secundaria,
      tipo_logradouro, logradouro, numero, complemento, bairro, cep, uf, municipio_codigo,
      ddd1, telefone1, ddd2, telefone2, ddd_fax, fax, correio_eletronico,
      situacao_especial, data_situacao_especial,
      has_phone, has_email, call_priority_score
    ) VALUES (
      ?, ?, ?, ?, ?,
      ?, ?, ?, ?,
      ?, ?, ?,
      ?, ?, ?, ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?, ?, ?,
      ?, ?,
      ?, ?, ?
    )
    ON CONFLICT(cnpj) DO UPDATE SET
      cnpj_basico=excluded.cnpj_basico, cnpj_ordem=excluded.cnpj_ordem, cnpj_dv=excluded.cnpj_dv,
      identificador_matriz_filial=excluded.identificador_matriz_filial,
      nome_fantasia=excluded.nome_fantasia, situacao_cadastral=excluded.situacao_cadastral,
      data_situacao_cadastral=excluded.data_situacao_cadastral, motivo_situacao_cadastral=excluded.motivo_situacao_cadastral,
      data_inicio_atividade=excluded.data_inicio_atividade, cnae_fiscal_principal=excluded.cnae_fiscal_principal,
      cnae_fiscal_secundaria=excluded.cnae_fiscal_secundaria, tipo_logradouro=excluded.tipo_logradouro,
      logradouro=excluded.logradouro, numero=excluded.numero, complemento=excluded.complemento,
      bairro=excluded.bairro, cep=excluded.cep, uf=excluded.uf, municipio_codigo=excluded.municipio_codigo,
      ddd1=excluded.ddd1, telefone1=excluded.telefone1, ddd2=excluded.ddd2, telefone2=excluded.telefone2,
      ddd_fax=excluded.ddd_fax, fax=excluded.fax, correio_eletronico=excluded.correio_eletronico,
      situacao_especial=excluded.situacao_especial, data_situacao_especial=excluded.data_situacao_especial,
      has_phone=excluded.has_phone, has_email=excluded.has_email,
      call_priority_score=excluded.call_priority_score, updated_at=datetime('now')
  `);
  const markInactiveEstab = db.prepare(`
    UPDATE estabelecimentos SET situacao_cadastral=?, data_situacao_cadastral=?,
      motivo_situacao_cadastral=?, situacao_especial=?, data_situacao_especial=?, updated_at=datetime('now')
    WHERE cnpj=?
  `);

  let totalEstab = 0;
  for (const fileName of estabFiles) {
    const fp = path.join(opts.rawDir, fileName);
    filesProcessed.push(fileName);
    const tShard = Date.now();
    let shardInserted = 0;
    let inTx = 0;
    db.exec('BEGIN');
    await streamZipLines(fp, (line) => {
      const f = parseRfbCsvLine(line, 30);
      const sit = f[5] || '';
      const basico = f[0] || '';
      const ordem = f[1] || '';
      const dv = f[2] || '';
      if (basico.length !== 8) return;
      const cnpj = basico + ordem + dv;
      if (!opts.includeInactive && sit !== '02') {
        if (opts.incremental) markInactiveEstab.run(sit, f[6] || '', f[7] || '', f[28] || '', f[29] || '', cnpj);
        return;
      }
      const ddd1 = f[21] || '';
      const tel1 = f[22] || '';
      const ddd2 = f[23] || '';
      const tel2 = f[24] || '';
      const email = (f[27] || '').toLowerCase();
      const hasPhone = tel1.length >= 7 || tel2.length >= 7 ? 1 : 0;
      const hasEmail = email.includes('@') ? 1 : 0;
      let score = sit === '02' ? 35 : 0;
      if (hasPhone) score += 25;
      if (hasEmail) score += 10;
      if (f[3] === '1') score += 5;
      if ((f[10] || '') >= '20200101') score += 3;

      insEstab.run(
        cnpj, basico, ordem, dv, f[3] || '',
        f[4] || '', sit, f[6] || '', f[7] || '',
        f[10] || '', f[11] || '', f[12] || '',
        f[13] || '', f[14] || '', f[15] || '', f[16] || '', f[17] || '', f[18] || '', f[19] || '', f[20] || '',
        ddd1, tel1, ddd2, tel2, f[25] || '', f[26] || '', email,
        f[28] || '', f[29] || '',
        hasPhone, hasEmail, score,
      );
      setRoot(Number(basico));
      shardInserted += 1;
      totalEstab += 1;
      inTx += 1;
      if (inTx >= 100_000) {
        db.exec('COMMIT');
        db.exec('BEGIN');
        inTx = 0;
      }
    });
    db.exec('COMMIT');
    console.log(`  [${fileName}] +${shardInserted.toLocaleString('pt-BR')} estabelecimentos (acumulado: ${totalEstab.toLocaleString('pt-BR')} | ${((Date.now() - tShard) / 1000).toFixed(1)}s)`);
    if (opts.cleanupRaw) {
      fs.unlinkSync(fp);
      console.log(`  [cleanup] Removido ${fileName} após ingestão.`);
    }
  }

  // 2. Empresas0..9.zip
  const empFiles = fs
    .readdirSync(opts.rawDir)
    .filter((f) => /^Empresas\d+\.zip$/i.test(f))
    .sort();
  console.log(`[2/7] Processando ${empFiles.length} shards de Empresas...`);
  const insEmp = db.prepare(`
    INSERT INTO empresas (
      cnpj_basico, razao_social, natureza_juridica, qualificacao_responsavel,
      capital_social, porte_empresa, ente_federativo
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(cnpj_basico) DO UPDATE SET
      razao_social=excluded.razao_social, natureza_juridica=excluded.natureza_juridica,
      qualificacao_responsavel=excluded.qualificacao_responsavel, capital_social=excluded.capital_social,
      porte_empresa=excluded.porte_empresa, ente_federativo=excluded.ente_federativo
  `);
  let totalEmp = 0;
  for (const fileName of empFiles) {
    const fp = path.join(opts.rawDir, fileName);
    filesProcessed.push(fileName);
    const tShard = Date.now();
    let shardInserted = 0;
    let inTx = 0;
    db.exec('BEGIN');
    await streamZipLines(fp, (line) => {
      const f = parseRfbCsvLine(line, 7);
      const basico = f[0] || '';
      if (basico.length !== 8 || !hasRoot(Number(basico))) return;
      insEmp.run(
        basico,
        f[1] || '',
        f[2] || '',
        f[3] || '',
        parseBrazilianFloat(f[4]),
        f[5] || '',
        f[6] || '',
      );
      shardInserted += 1;
      totalEmp += 1;
      inTx += 1;
      if (inTx >= 100_000) {
        db.exec('COMMIT');
        db.exec('BEGIN');
        inTx = 0;
      }
    });
    db.exec('COMMIT');
    console.log(`  [${fileName}] +${shardInserted.toLocaleString('pt-BR')} empresas (acumulado: ${totalEmp.toLocaleString('pt-BR')} | ${((Date.now() - tShard) / 1000).toFixed(1)}s)`);
    if (opts.cleanupRaw) {
      fs.unlinkSync(fp);
      console.log(`  [cleanup] Removido ${fileName} após ingestão.`);
    }
  }

  // 3. Simples.zip
  const simplesPath = path.join(opts.rawDir, 'Simples.zip');
  let totalSimples = 0;
  if (fs.existsSync(simplesPath)) {
    console.log('[3/7] Processando Simples.zip...');
    filesProcessed.push('Simples.zip');
    const tShard = Date.now();
    const insSimples = db.prepare(`
      INSERT INTO simples (
        cnpj_basico, opcao_simples, data_opcao_simples, data_exclusao_simples,
        opcao_mei, data_opcao_mei, data_exclusao_mei
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(cnpj_basico) DO UPDATE SET
        opcao_simples=excluded.opcao_simples, data_opcao_simples=excluded.data_opcao_simples,
        data_exclusao_simples=excluded.data_exclusao_simples, opcao_mei=excluded.opcao_mei,
        data_opcao_mei=excluded.data_opcao_mei, data_exclusao_mei=excluded.data_exclusao_mei
    `);
    let inTx = 0;
    db.exec('BEGIN');
    if (opts.incremental) db.exec('DELETE FROM simples');
    await streamZipLines(simplesPath, (line) => {
      const f = parseRfbCsvLine(line, 7);
      const basico = f[0] || '';
      if (basico.length !== 8 || !hasRoot(Number(basico))) return;
      insSimples.run(basico, f[1] || '', f[2] || '', f[3] || '', f[4] || '', f[5] || '', f[6] || '');
      totalSimples += 1;
      inTx += 1;
      if (inTx >= 100_000) {
        db.exec('COMMIT');
        db.exec('BEGIN');
        inTx = 0;
      }
    });
    db.exec('COMMIT');
    console.log(`  [Simples.zip] ${totalSimples.toLocaleString('pt-BR')} registros (${((Date.now() - tShard) / 1000).toFixed(1)}s)`);
    if (opts.cleanupRaw) {
      fs.unlinkSync(simplesPath);
    }
  }

  // 4. Socios0..9.zip (100% do QSA nacional)
  const sociosFiles = fs
    .readdirSync(opts.rawDir)
    .filter((f) => /^Socios\d+\.zip$/i.test(f))
    .sort();
  console.log(`[4/7] Processando ${sociosFiles.length} shards de Sócios (QSA)...`);
  if (opts.incremental && sociosFiles.length !== 10) {
    db.close();
    throw new Error(`Atualização incremental do QSA requer os 10 arquivos Socios0..9.zip; encontrados: ${sociosFiles.length}.`);
  }
  const insSocio = db.prepare(`
    INSERT INTO socios (
      cnpj_basico, identificador_socio, nome_socio, cnpj_cpf_socio,
      qualificacao_socio, data_entrada_sociedade, pais,
      representante_legal, nome_representante, qualificacao_representante, faixa_etaria
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  let totalSocios = 0;
  for (const fileName of sociosFiles) {
    const fp = path.join(opts.rawDir, fileName);
    filesProcessed.push(fileName);
    const tShard = Date.now();
    let shardInserted = 0;
    let inTx = 0;
    db.exec('BEGIN');
    if (opts.incremental && fileName === sociosFiles[0]) db.exec('DELETE FROM socios');
    await streamZipLines(fp, (line) => {
      const f = parseRfbCsvLine(line, 11);
      const basico = f[0] || '';
      if (basico.length !== 8 || !hasRoot(Number(basico))) return;
      insSocio.run(
        basico, f[1] || '', f[2] || '', f[3] || '',
        f[4] || '', f[5] || '', f[6] || '',
        f[7] || '', f[8] || '', f[9] || '', f[10] || '',
      );
      shardInserted += 1;
      totalSocios += 1;
      inTx += 1;
      if (inTx >= 100_000) {
        db.exec('COMMIT');
        db.exec('BEGIN');
        inTx = 0;
      }
    });
    db.exec('COMMIT');
    console.log(`  [${fileName}] +${shardInserted.toLocaleString('pt-BR')} sócios (acumulado: ${totalSocios.toLocaleString('pt-BR')} | ${((Date.now() - tShard) / 1000).toFixed(1)}s)`);
    if (opts.cleanupRaw) {
      fs.unlinkSync(fp);
    }
  }

  // Preservar contadores e call_logs existentes
  const preserved = opts.incremental
    ? { accountants: 0, links: 0, calls: 0 }
    : preserveExistingUserEnrichments(db, opts.dbPath);

  // Índices B-tree + FTS5 + Facetas
  if (!opts.incremental) createIndexesAndFts(db);
  buildPrecomputedFacets(db);

  const durationMs = Date.now() - startedAt;
  db.prepare(`
    INSERT INTO ingestion_runs (
      reference_month, source_url, mode, files_processed,
      empresas_count, estabelecimentos_count, socios_count, simples_count,
      accountants_detected, duration_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    opts.referenceMonth,
    `https://arquivos.receitafederal.gov.br/index.php/s/YggdBLfdninEJX9?dir=/${opts.referenceMonth}`,
    opts.incremental
      ? (opts.includeInactive ? 'national_all_incremental' : 'national_active_incremental')
      : (opts.includeInactive ? 'national_all' : 'national_active'),
    JSON.stringify(filesProcessed),
    totalEmp,
    totalEstab,
    totalSocios,
    totalSimples,
    preserved.accountants,
    durationMs,
  );

  db.exec(`
    PRAGMA locking_mode = NORMAL;
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
  `);
  db.close();

  if (!opts.incremental) {
    // Swap atômico
    const prevBackup = `${opts.dbPath}.prev`;
    for (const suffix of ['-wal', '-shm']) {
      if (fs.existsSync(opts.dbPath + suffix)) fs.unlinkSync(opts.dbPath + suffix);
    }
    if (fs.existsSync(opts.dbPath)) {
      fs.renameSync(opts.dbPath, prevBackup);
    }
    fs.renameSync(stagingPath, opts.dbPath);
    if (fs.existsSync(prevBackup)) {
      fs.unlinkSync(prevBackup);
    }
  }

  const finalSizeGb = (fs.statSync(opts.dbPath).size / (1024 ** 3)).toFixed(2);
  console.log('\n==============================================================');
  console.log(`[populate-national-db] ${opts.incremental ? 'ATUALIZAÇÃO INCREMENTAL' : 'CARGA NACIONAL'} CONCLUÍDA COM SUCESSO!`);
  console.log(`  Estabelecimentos ativos : ${totalEstab.toLocaleString('pt-BR')}`);
  console.log(`  Empresas                : ${totalEmp.toLocaleString('pt-BR')}`);
  console.log(`  Simples / MEI           : ${totalSimples.toLocaleString('pt-BR')}`);
  console.log(`  Sócios (QSA)            : ${totalSocios.toLocaleString('pt-BR')}`);
  console.log(`  Tamanho final SQLite    : ${finalSizeGb} GB`);
  console.log(`  Tempo total             : ${(durationMs / 1000 / 60).toFixed(1)} min`);
  console.log('==============================================================');
}

main().catch((err) => {
  console.error('[populate-national-db] ERRO:', err);
  process.exit(1);
});
