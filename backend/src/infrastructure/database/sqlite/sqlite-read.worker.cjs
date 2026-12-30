'use strict';

const { DatabaseSync } = require('node:sqlite');
const { workerData } = require('node:worker_threads');

let db = null;

function getReadOnlyDb(dbPath) {
  if (!db) {
    db = new DatabaseSync(dbPath, { readOnly: true });
    db.exec(`
      PRAGMA busy_timeout = 8000;
      PRAGMA cache_size = -65536;
      PRAGMA temp_store = MEMORY;
    `);
  }
  return db;
}





module.exports = function executeReadTask(task) {
  const targetPath = task.dbPath || (workerData && workerData.dbPath);
  const conn = getReadOnlyDb(targetPath);
  const stmt = conn.prepare(task.sql);
  const params = Array.isArray(task.params) ? task.params : [];

  if (task.kind === 'queryOne') {
    const row = stmt.get(...params);
    return row ? { ...row } : null;
  }

  const rows = stmt.all(...params);
  return rows.map((row) => ({ ...row }));
};
