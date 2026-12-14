#!/usr/bin/env node
/**
 * Adiciona o índice FTS5 external-content `email_fts` + triggers de sincronização
 * sobre `estabelecimentos.correio_eletronico` para busca instantânea (<10ms)
 * por domínio/sufixo e fuzzy (`email:@notorium.com.br`).
 */
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const dbPath = path.resolve(process.cwd(), process.argv[2] || 'data/db/notorium_cnpj.sqlite');
const t0 = Date.now();
console.log(`[add-email-fts] Abrindo ${dbPath}...`);

const db = new DatabaseSync(dbPath);
db.exec(`
  PRAGMA busy_timeout = 10000;
  PRAGMA temp_store = FILE;
  PRAGMA cache_size = -524288;
`);

const exists = db
  .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'email_fts'`)
  .get();

if (!exists) {
  console.log('[add-email-fts] Criando email_fts (external-content unicode61)...');
  db.exec(`
    CREATE VIRTUAL TABLE email_fts USING fts5(
      correio_eletronico,
      content='estabelecimentos',
      content_rowid='rowid',
      tokenize='unicode61 remove_diacritics 2'
    );
    INSERT INTO email_fts(email_fts) VALUES('rebuild');
  `);
} else {
  console.log('[add-email-fts] email_fts já existe — pulando rebuild.');
}

db.exec(`
  CREATE TRIGGER IF NOT EXISTS email_fts_ai AFTER INSERT ON estabelecimentos BEGIN
    INSERT INTO email_fts(rowid, correio_eletronico) VALUES (new.rowid, new.correio_eletronico);
  END;
  CREATE TRIGGER IF NOT EXISTS email_fts_ad AFTER DELETE ON estabelecimentos BEGIN
    INSERT INTO email_fts(email_fts, rowid, correio_eletronico) VALUES ('delete', old.rowid, old.correio_eletronico);
  END;
  CREATE TRIGGER IF NOT EXISTS email_fts_au AFTER UPDATE OF correio_eletronico ON estabelecimentos BEGIN
    INSERT INTO email_fts(email_fts, rowid, correio_eletronico) VALUES ('delete', old.rowid, old.correio_eletronico);
    INSERT INTO email_fts(rowid, correio_eletronico) VALUES (new.rowid, new.correio_eletronico);
  END;
`);

const sample = db
  .prepare(`
    SELECT e.cnpj, e.correio_eletronico
    FROM email_fts f
    CROSS JOIN estabelecimentos e ON e.rowid = f.rowid
    WHERE email_fts MATCH '"notorium"* "com"* "br"*'
    LIMIT 5
  `)
  .all();

db.close();
console.log(`[add-email-fts] Concluído em ${((Date.now() - t0) / 1000).toFixed(1)}s!`);
console.log('[add-email-fts] Teste @notorium.com.br:', sample);
