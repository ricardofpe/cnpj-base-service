import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { latestRfbMonth, nextRfbCheckDelay } from './rfb-auto-update.service';
import { recoverRfbSwap } from '../../infrastructure/database/sqlite/rfb-update-files';

describe('Atualização da Receita', () => {
  it('mantém o intervalo diário mesmo após reiniciar a API', () => {
    const attempt = '2026-12-29T12:00:00.000Z';
    expect(nextRfbCheckDelay(attempt, Date.parse(attempt) + 3600000)).toBe(23 * 3600000);
    expect(nextRfbCheckDelay(attempt, Date.parse(attempt) + 86400000)).toBe(0);
    expect(nextRfbCheckDelay(attempt, Date.parse(attempt) + 3 * 86400000)).toBe(0);
    expect(nextRfbCheckDelay(null)).toBe(30000);
  });
  it('escolhe a competência mais recente e rejeita listagem vazia', () => {
    expect(latestRfbMonth('/2026-11/ /2027-01/ /2026-12/')).toBe('2027-01');
    expect(() => latestRfbMonth('indisponível')).toThrow();
  });

  it('recupera o banco original se a troca foi interrompida', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cnpj-rfb-test-'));
    const db = path.join(dir, 'base.sqlite');
    const backup = db + '.rfb-backup-test';
    try {
      fs.writeFileSync(backup, 'original');
      fs.writeFileSync(db + '.rfb-swap.json', JSON.stringify({ backup }));
      recoverRfbSwap(db);
      expect(fs.readFileSync(db, 'utf8')).toBe('original');
      expect(fs.existsSync(db + '.rfb-swap.json')).toBe(false);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});
