import { DatabaseSync } from 'node:sqlite';
import { performance } from 'node:perf_hooks';

const dbPath = process.argv[2];
if (!dbPath) throw new Error('Informe o caminho do SQLite como primeiro argumento.');
const db = new DatabaseSync(dbPath, { readOnly: true });
try {
  console.log('search indexes', db.prepare(`SELECT name, type FROM sqlite_master
    WHERE name IN ('empresas_fts', 'fantasia_fts', 'socios_fts', 'email_fts',
      'idx_empresas_razao', 'idx_estab_cnae', 'idx_estab_inicio')`).all());
  if (process.argv.includes('--inspect')) process.exit(0);
  const queries = [
    ['selection', `SELECT e.cnpj FROM estabelecimentos e INDEXED BY idx_estab_inicio
      WHERE e.situacao_cadastral = '02'
      ORDER BY e.data_inicio_atividade DESC, e.cnpj DESC LIMIT 13 OFFSET 0`],
    ['page', `WITH selected AS (SELECT e.cnpj FROM estabelecimentos e INDEXED BY idx_estab_inicio
      WHERE e.situacao_cadastral = '02' ORDER BY e.data_inicio_atividade DESC, e.cnpj DESC LIMIT 13 OFFSET 0)
      SELECT e.cnpj, emp.razao_social, cnae.descricao, mun.descricao, s.opcao_simples
      FROM selected JOIN estabelecimentos e ON e.cnpj = selected.cnpj
      JOIN empresas emp ON emp.cnpj_basico = e.cnpj_basico
      LEFT JOIN simples s ON s.cnpj_basico = e.cnpj_basico
      LEFT JOIN rfb_cnaes cnae ON cnae.codigo = e.cnae_fiscal_principal
      LEFT JOIN rfb_municipios mun ON mun.codigo = e.municipio_codigo
      ORDER BY e.data_inicio_atividade DESC, e.cnpj DESC`],
  ];
  for (const [label, sql] of queries) {
    console.log(label, db.prepare('EXPLAIN QUERY PLAN ' + sql).all());
    const start = performance.now();
    const rows = db.prepare(sql).all();
    console.log(label, { rows: rows.length, milliseconds: Math.round(performance.now() - start) });
  }
} finally {
  db.close();
}
