import { DatabaseSync } from 'node:sqlite';
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';
const require = createRequire(import.meta.url);
const { SqlCnpjRepository } = require('../backend/dist/infrastructure/database/repositories/sql-cnpj.repository.js');
const db = new DatabaseSync(process.argv[2], { readOnly: true });
const read = async (sql, params = [], one = false) => {
  const label = sql.replace(/\s+/g, ' ').trim().slice(0, 180);
  console.log('start', label);
  const start = performance.now();
  const stmt = db.prepare(sql);
  const result = one ? stmt.get(...params) ?? null : stmt.all(...params);
  console.log('done', Math.round(performance.now() - start), 'ms');
  return result;
};
try {
  const repo = new SqlCnpjRepository({
    driver: 'sqlite', query: (sql, params) => read(sql, params),
    queryOne: (sql, params) => read(sql, params, true),
  });
  const result = await repo.searchCnpjs({
    search: process.argv[3] || 'mercado', quickBrowse: true, situacao: '02', page: 1, pageSize: 12, sortBy: 'priority',
  });
  console.log('result', { items: result.items.length, total: result.total });
} finally { db.close(); }
