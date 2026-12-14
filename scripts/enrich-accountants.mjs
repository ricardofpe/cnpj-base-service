#!/usr/bin/env node
/**
 * Notorium CNPJ Intelligence — Enriquecimento de Contadores / Escritórios Contábeis
 *
 * Como a base aberta da Receita Federal não possui uma coluna explícita "contador",
 * este script aplica 3 estratégias complementares sobre os dados reais da RFB:
 *   1) Identificação direta de escritórios de contabilidade (CNAE 6920601 / 6920602)
 *   2) Detecção por e-mail contábil ou compartilhado (domínio/e-mail com palavras-chave
 *      contábeis ou mesmo e-mail corporativo vinculado a >= 2 empresas distintas)
 *   3) Detecção por telefone compartilhado (>= 3 CNPJs distintos usando o mesmo telefone)
 *
 * Também suporta importação em lote via CSV externo de contadores:
 *   node scripts/enrich-accountants.mjs --import-csv caminho/contadores.csv
 *   Colunas CSV (;): cnpj;nome;escritorio;crc;telefone;whatsapp;email;observacoes
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const ROOT_DIR = fileURLToPath(new URL('..', import.meta.url));

const FREE_EMAIL_DOMAINS = new Set([
  'gmail.com',
  'hotmail.com',
  'outlook.com',
  'yahoo.com',
  'yahoo.com.br',
  'uol.com.br',
  'bol.com.br',
  'terra.com.br',
  'ig.com.br',
  'live.com',
  'icloud.com',
  'globo.com',
  'msn.com',
]);

const ACCOUNTING_KEYWORDS =
  /(contab|contador|contabil|escritorio|assessoria|fiscal|tribut|auditor|dp\.|dep\.pessoal|gestaocont)/i;

function parseArgs(argv) {
  const opts = {
    dbPath: path.join(ROOT_DIR, 'data/db/notorium_cnpj.sqlite'),
    importCsv: null,
    resetHeuristics: true,
  };
  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--db' && argv[i + 1]) opts.dbPath = path.resolve(argv[++i]);
    else if (arg === '--import-csv' && argv[i + 1]) opts.importCsv = path.resolve(argv[++i]);
    else if (arg === '--keep-heuristics') opts.resetHeuristics = false;
  }
  return opts;
}

function formatPhone(ddd, tel) {
  const cleanDdd = (ddd || '').replace(/\D/g, '');
  const cleanTel = (tel || '').replace(/\D/g, '');
  if (!cleanTel) return '';
  return cleanDdd ? `(${cleanDdd}) ${cleanTel}` : cleanTel;
}

function inferOfficeNameFromEmail(email) {
  const [user, domain] = email.split('@');
  if (!domain) return email;
  if (!FREE_EMAIL_DOMAINS.has(domain.toLowerCase())) {
    const root = domain.split('.')[0].replace(/[-_]/g, ' ');
    return `Escritório ${root.charAt(0).toUpperCase() + root.slice(1)}`;
  }
  const cleanUser = user.replace(/[._-]+/g, ' ').trim();
  return `Contador (${cleanUser})`;
}

function runHeuristicEnrichment(db, resetHeuristics) {
  if (resetHeuristics) {
    db.exec(`
      DELETE FROM cnpj_accountants WHERE relationship_source LIKE 'rfb_%';
      DELETE FROM accountants WHERE origem LIKE 'rfb_%';
    `);
  }

  const insertAccountant = db.prepare(`
    INSERT INTO accountants (
      nome, escritorio, crc, cnpj_escritorio, telefone, whatsapp, email,
      uf, municipio, origem, confianca, observacoes
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const linkAccountant = db.prepare(`
    INSERT OR IGNORE INTO cnpj_accountants (
      cnpj, accountant_id, is_primary, relationship_source, confidence, notes
    ) VALUES (?, ?, 1, ?, ?, ?)
  `);

  let totalAccountants = 0;
  let totalLinks = 0;

  db.exec('BEGIN');
  try {
    // Estratégia 1: Escritórios de Contabilidade reais (CNAE 6920601 / 6920602)
    const accountingFirms = db
      .prepare(`
        SELECT e.cnpj, emp.razao_social, e.nome_fantasia, e.ddd1, e.telefone1,
               e.correio_eletronico, e.uf, m.descricao AS municipio
        FROM estabelecimentos e
        JOIN empresas emp ON emp.cnpj_basico = e.cnpj_basico
        LEFT JOIN rfb_municipios m ON m.codigo = e.municipio_codigo
        WHERE e.cnae_fiscal_principal IN ('6920601', '6920602')
          AND e.situacao_cadastral = '02'
      `)
      .all();

    const accountantByEmail = new Map();
    const accountantByPhone = new Map();

    for (const firm of accountingFirms) {
      const phone = formatPhone(firm.ddd1, firm.telefone1);
      const nome = firm.nome_fantasia || firm.razao_social;
      const res = insertAccountant.run(
        nome,
        firm.razao_social,
        '',
        firm.cnpj,
        phone,
        phone,
        firm.correio_eletronico || '',
        firm.uf || '',
        firm.municipio || '',
        'rfb_cnae_contabil',
        95,
        'Escritório de contabilidade identificado diretamente pelo CNAE 6920-6/01 ou 6920-6/02 na Receita Federal.',
      );
      const accId = Number(res.lastInsertRowid);
      totalAccountants += 1;

      if (firm.correio_eletronico) accountantByEmail.set(firm.correio_eletronico.toLowerCase(), accId);
      if (phone) accountantByPhone.set(phone, accId);

      linkAccountant.run(
        firm.cnpj,
        accId,
        'rfb_cnae_contabil',
        95,
        'Próprio escritório contábil (CNAE 6920-6)',
      );
      totalLinks += 1;
    }

    // Estratégia 2: Cluster de e-mails compartilhados ou palavras-chave contábeis
    const emailClusters = db
      .prepare(`
        SELECT lower(trim(correio_eletronico)) AS email,
               COUNT(DISTINCT cnpj_basico) AS empresas_qty,
               MIN(uf) AS uf,
               MIN(ddd1) AS ddd1,
               MIN(telefone1) AS tel1
        FROM estabelecimentos
        WHERE correio_eletronico LIKE '%@%'
        GROUP BY lower(trim(correio_eletronico))
        HAVING empresas_qty >= 2 OR lower(trim(correio_eletronico)) LIKE '%contab%'
            OR lower(trim(correio_eletronico)) LIKE '%contador%'
            OR lower(trim(correio_eletronico)) LIKE '%escritorio%'
            OR lower(trim(correio_eletronico)) LIKE '%assessoria%'
            OR lower(trim(correio_eletronico)) LIKE '%fiscal%'
      `)
      .all();

    const findCnpjsByEmail = db.prepare(`
      SELECT cnpj FROM estabelecimentos WHERE lower(trim(correio_eletronico)) = ?
    `);

    for (const cluster of emailClusters) {
      const email = cluster.email;
      const domain = email.split('@')[1] || '';
      const isKeyword = ACCOUNTING_KEYWORDS.test(email);
      const isCorporateShared = !FREE_EMAIL_DOMAINS.has(domain) && cluster.empresas_qty >= 2;
      const isFreeMultiClient = FREE_EMAIL_DOMAINS.has(domain) && cluster.empresas_qty >= 3;

      if (!isKeyword && !isCorporateShared && !isFreeMultiClient) continue;

      let accId = accountantByEmail.get(email);
      const confidence = isKeyword && cluster.empresas_qty >= 2 ? 90 : isKeyword ? 80 : 75;
      const source = isKeyword ? 'rfb_email_contabil' : 'rfb_email_cluster';

      if (!accId) {
        const phone = formatPhone(cluster.ddd1, cluster.tel1);
        const officeName = inferOfficeNameFromEmail(email);
        const res = insertAccountant.run(
          officeName,
          officeName,
          '',
          '',
          phone,
          phone,
          email,
          cluster.uf || '',
          '',
          source,
          confidence,
          `Identificado automaticamente via e-mail ${email} (${cluster.empresas_qty} empresas associadas na RFB).`,
        );
        accId = Number(res.lastInsertRowid);
        accountantByEmail.set(email, accId);
        totalAccountants += 1;
      }

      const rows = findCnpjsByEmail.all(email);
      for (const row of rows) {
        const r = linkAccountant.run(
          row.cnpj,
          accId,
          source,
          confidence,
          `E-mail de contato RFB: ${email}`,
        );
        if (r.changes > 0) totalLinks += 1;
      }
    }

    // Estratégia 3: Telefone compartilhado por >= 3 empresas distintas (forte indício de escritório contábil)
    const phoneClusters = db
      .prepare(`
        SELECT ddd1, telefone1,
               COUNT(DISTINCT cnpj_basico) AS empresas_qty,
               MIN(uf) AS uf,
               MIN(correio_eletronico) AS email
        FROM estabelecimentos
        WHERE length(trim(telefone1)) >= 8
          AND telefone1 NOT IN ('00000000', '99999999', '11111111', '12345678')
        GROUP BY ddd1, telefone1
        HAVING empresas_qty >= 3
      `)
      .all();

    const findCnpjsByPhone = db.prepare(`
      SELECT cnpj FROM estabelecimentos WHERE ddd1 = ? AND telefone1 = ?
    `);

    for (const cluster of phoneClusters) {
      const phone = formatPhone(cluster.ddd1, cluster.telefone1);
      let accId = accountantByPhone.get(phone);
      if (!accId) {
        const res = insertAccountant.run(
          `Escritório Contábil ${phone}`,
          `Carteira compartilhada (${cluster.empresas_qty} CNPJs)`,
          '',
          '',
          phone,
          phone,
          cluster.email || '',
          cluster.uf || '',
          '',
          'rfb_phone_cluster',
          72,
          `Telefone compartilhado por ${cluster.empresas_qty} empresas distintas na base RFB.`,
        );
        accId = Number(res.lastInsertRowid);
        accountantByPhone.set(phone, accId);
        totalAccountants += 1;
      }

      const rows = findCnpjsByPhone.all(cluster.ddd1, cluster.telefone1);
      for (const row of rows) {
        const r = linkAccountant.run(
          row.cnpj,
          accId,
          'rfb_phone_cluster',
          72,
          `Telefone compartilhado na RFB (${cluster.empresas_qty} CNPJs)`,
        );
        if (r.changes > 0) totalLinks += 1;
      }
    }

    // Recalcular boost de prioridade (+10) para CNPJs que agora possuem contador identificado
    db.exec(`
      UPDATE estabelecimentos
      SET call_priority_score = MIN(100, call_priority_score + 10)
      WHERE cnpj IN (SELECT DISTINCT cnpj FROM cnpj_accountants)
        AND call_priority_score <= 90;
    `);

    // Atualizar último ingestion_run com a contagem de contadores
    db.prepare(`
      UPDATE ingestion_runs
      SET accountants_detected = ?
      WHERE id = (SELECT MAX(id) FROM ingestion_runs)
    `).run(totalAccountants);

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return { totalAccountants, totalLinks };
}

function importAccountantsCsv(db, csvPath) {
  const content = fs.readFileSync(csvPath, 'utf8');
  const lines = content.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) return 0;

  const insertAcc = db.prepare(`
    INSERT INTO accountants (nome, escritorio, crc, telefone, whatsapp, email, origem, confianca, observacoes)
    VALUES (?, ?, ?, ?, ?, ?, 'csv_import', 100, ?)
  `);
  const linkAcc = db.prepare(`
    INSERT OR REPLACE INTO cnpj_accountants (cnpj, accountant_id, is_primary, relationship_source, confidence, notes)
    VALUES (?, ?, 1, 'csv_import', 100, ?)
  `);

  let imported = 0;
  db.exec('BEGIN');
  try {
    for (let i = 1; i < lines.length; i += 1) {
      const cols = lines[i].split(';').map((c) => c.trim().replace(/^"|"$/g, ''));
      const [rawCnpj, nome, escritorio, crc, telefone, whatsapp, email, observacoes] = cols;
      const cnpj = (rawCnpj || '').replace(/\D/g, '');
      if (cnpj.length !== 14 || !nome) continue;

      const res = insertAcc.run(
        nome,
        escritorio || '',
        crc || '',
        telefone || '',
        whatsapp || telefone || '',
        email || '',
        observacoes || '',
      );
      linkAcc.run(cnpj, Number(res.lastInsertRowid), observacoes || 'Importado via CSV');
      imported += 1;
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return imported;
}

function main() {
  const opts = parseArgs(process.argv);
  const db = new DatabaseSync(opts.dbPath);

  if (opts.importCsv) {
    const count = importAccountantsCsv(db, opts.importCsv);
    console.log(`[enrich-accountants] Importados ${count} vínculos de contadores via CSV.`);
  } else {
    const { totalAccountants, totalLinks } = runHeuristicEnrichment(db, opts.resetHeuristics);
    console.log(
      `[enrich-accountants] Contadores detectados: ${totalAccountants.toLocaleString('pt-BR')} | Vínculos CNPJ<->Contador criados: ${totalLinks.toLocaleString('pt-BR')}`,
    );
  }

  db.close();
}

main();
