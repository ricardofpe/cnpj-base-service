import fs from 'node:fs';

 
export function recoverRfbSwap(dbPath: string): void {
  const journal = dbPath + '.rfb-swap.json';
  if (!fs.existsSync(journal)) return;
  const record = JSON.parse(fs.readFileSync(journal, 'utf8')) as { backup?: string };
  if (!record.backup?.startsWith(dbPath + '.rfb-backup-')) throw new Error('Diário de atualização inválido.');
  if (!fs.existsSync(dbPath)) {
    if (!fs.existsSync(record.backup)) throw new Error('Banco original e backup indisponíveis. Verifique o diário de atualização.');
    fs.renameSync(record.backup, dbPath);
  }
  fs.unlinkSync(journal);
}
