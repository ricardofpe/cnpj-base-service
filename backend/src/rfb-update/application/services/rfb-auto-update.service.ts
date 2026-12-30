import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { promises as files } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { APP_CONFIG, DATABASE_ADAPTER } from '../../../domain/ports/tokens';
import { DatabaseAdapterPort } from '../../../domain/ports/database.port';
import { AppConfig } from '../../../infrastructure/config/app-config';
import { SqliteDatabaseAdapter } from '../../../infrastructure/database/sqlite/sqlite-database.adapter';
import { recoverRfbSwap } from '../../infrastructure/rfb-update-files';
import { QueryCacheService } from '../../../infrastructure/cache/query-cache.service';
import { DigitalPresenceService } from '../../../digital-presence/application/services/digital-presence.service';

const RFB_DAV = 'https://arquivos.receitafederal.gov.br/public.php/dav/files/YggdBLfdninEJX9/';
const MONTH = /^20\d{2}-(0[1-9]|1[0-2])$/;
const CHECK_INTERVAL = 24 * 60 * 60 * 1000;

export function nextRfbCheckDelay(lastAttempt: string | null, now = Date.now()): number {
  const timestamp = lastAttempt ? Date.parse(lastAttempt) : NaN;
  if (!Number.isFinite(timestamp)) return 30_000;
  return Math.max(0, Math.min(CHECK_INTERVAL, timestamp + CHECK_INTERVAL - now));
}

export function latestRfbMonth(xml: string): string {
  const months = [...xml.matchAll(/(20\d{2}-(?:0[1-9]|1[0-2]))/g)].map(match => match[1]).sort();
  if (!months.length) throw new Error('Nenhuma competência encontrada na Receita.');
  return months[months.length - 1];
}

@Injectable()
export class RfbAutoUpdateService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RfbAutoUpdateService.name);
  private timer?: NodeJS.Timeout;
  private active = false;
  private maintenance = false;
  private phase = 'idle';
  private currentMonth: string | null = null;
  private availableMonth: string | null = null;
  private checkedAt: string | null = null;
  private lastAttemptAt: string | null = null;
  private nextCheckAt: string | null = null;
  private stopped = false;
  private error: string | null = null;
  private readonly enabled: boolean;

  constructor(
    @Inject(DATABASE_ADAPTER) private readonly db: DatabaseAdapterPort,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly cache: QueryCacheService,
    private readonly presence: DigitalPresenceService,
  ) {
    this.enabled = config.databaseDriver === 'sqlite' && process.env.RFB_AUTO_UPDATE !== 'false' && process.env.NODE_ENV !== 'test';
  }

  status() {
    return { enabled: this.enabled, phase: this.phase, maintenance: this.maintenance, currentMonth: this.currentMonth,
      availableMonth: this.availableMonth, checkedAt: this.checkedAt, nextCheckAt: this.nextCheckAt, error: this.error };
  }

  async onModuleInit() {
    if (!this.enabled) return;
    await this.db.execute(`CREATE TABLE IF NOT EXISTS rfb_update_state (
      id TEXT PRIMARY KEY, last_attempt_at TEXT, checked_at TEXT, available_month TEXT, error TEXT)`);
    await this.db.execute("INSERT INTO rfb_update_state (id) VALUES ('daily') ON CONFLICT(id) DO NOTHING");
    const state = await this.db.queryOne<{ last_attempt_at: string | null; checked_at: string | null; available_month: string | null; error: string | null }>(
      "SELECT * FROM rfb_update_state WHERE id = 'daily'");
    this.lastAttemptAt = state?.last_attempt_at || null;
    this.checkedAt = state?.checked_at || null;
    this.availableMonth = state?.available_month || null;
    this.error = state?.error || null;
    this.phase = this.error ? 'error' : 'idle';
    const row = await this.db.queryOne<{ month: string | null }>(
      "SELECT MAX(reference_month) AS month FROM ingestion_runs WHERE mode LIKE 'national_%'");
    this.currentMonth = row?.month || null;
    this.schedule();
  }

  private schedule() {
    if (this.stopped || !this.enabled) return;
    const delay = nextRfbCheckDelay(this.lastAttemptAt);
    this.nextCheckAt = new Date(Date.now() + delay).toISOString();
    this.timer = setTimeout(() => void this.tick(), delay);
    this.timer.unref();
  }

  onModuleDestroy() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
  }

  private async tick() {
    let claimed = false;
    try {
       
      const now = new Date().toISOString();
      const cutoff = new Date(Date.now() - CHECK_INTERVAL).toISOString();
      const claim = await this.db.execute(`UPDATE rfb_update_state SET last_attempt_at = ?
        WHERE id = 'daily' AND (last_attempt_at IS NULL OR last_attempt_at <= ?)`, [now, cutoff]);
      if (!claim.changes) {
        const state = await this.db.queryOne<{ last_attempt_at: string }>("SELECT last_attempt_at FROM rfb_update_state WHERE id = 'daily'");
        this.lastAttemptAt = state?.last_attempt_at || now;
        return;
      }
      claimed = true;
      this.lastAttemptAt = now;
      this.nextCheckAt = new Date(Date.parse(now) + CHECK_INTERVAL).toISOString();
      await this.checkAndUpdate();
    }
    catch (error) {
      this.error = error instanceof Error ? error.message : 'Falha na atualização.';
      this.phase = 'error';
      this.logger.error(this.error);
    } finally {
      if (claimed) await this.db.execute(`UPDATE rfb_update_state SET checked_at = ?, available_month = ?, error = ? WHERE id = 'daily'`,
        [this.checkedAt, this.availableMonth, this.error]).catch(error => this.logger.error(String(error)));
      this.schedule();
    }
  }

  private async checkAndUpdate() {
    if (this.active || !(this.db instanceof SqliteDatabaseAdapter)) return;
    this.active = true;
    try {
      this.phase = 'checking';
      this.error = null;
      const row = await this.db.queryOne<{ month: string | null }>(
        "SELECT MAX(reference_month) AS month FROM ingestion_runs WHERE mode LIKE 'national_%'");
      this.currentMonth = row?.month || null;
      if (!this.currentMonth || !MONTH.test(this.currentMonth)) throw new Error('Base nacional sem competência registrada. Faça a carga inicial antes da atualização automática.');
      const response = await fetch(RFB_DAV, { method: 'PROPFIND',
        headers: { Depth: '1', 'Content-Type': 'application/xml; charset=utf-8' },
        body: '<d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>',
        signal: AbortSignal.timeout(30_000) });
      if (!response.ok) throw new Error('Não foi possível consultar as competências da Receita.');
      this.availableMonth = latestRfbMonth(await response.text());
      this.checkedAt = new Date().toISOString();
      if (this.availableMonth <= this.currentMonth) { this.phase = 'idle'; return; }
      const month = this.availableMonth;
      const dbPath = this.db.getFilePath();
      const root = path.resolve(__dirname, '../../../../../');
      const rawRoot = path.resolve(process.env.RFB_RAW_DIR || path.join(path.dirname(dbPath), '..', 'raw'));
      this.phase = 'downloading';
      await this.runScript(path.join(root, 'scripts/download-rfb.mjs'), ['--month', month, '--preset', 'full', '--out', rawRoot]);
      const raw = path.join(rawRoot, month);
      const required = ['Cnaes.zip', 'Motivos.zip', 'Municipios.zip', 'Naturezas.zip', 'Paises.zip', 'Qualificacoes.zip', 'Simples.zip',
        ...['Empresas', 'Estabelecimentos', 'Socios'].flatMap(prefix => Array.from({ length: 10 }, (_, i) => prefix + i + '.zip'))];
      for (const name of required) {
        const handle = await files.open(path.join(raw, name), 'r');
        try {
          const header = Buffer.alloc(4);
          await handle.read(header, 0, 4, 0);
          if (header.toString('hex') !== '504b0304') throw new Error('Arquivo ZIP inválido: ' + name);
        } finally { await handle.close(); }
      }
      const stat = await files.stat(dbPath);
      const disk = await files.statfs(path.dirname(dbPath));
      if (Number(disk.bavail) * Number(disk.bsize) < stat.size * 2) {
        throw new Error('Espaço livre insuficiente para a cópia de atualização e seus arquivos temporários.');
      }
      const stage = dbPath + '.rfb-staging-' + randomUUID();
      const backup = dbPath + '.rfb-backup-' + month + '-' + Date.now();
      const journal = dbPath + '.rfb-swap.json';
      this.phase = 'updating';
      this.maintenance = true;
      try {
        await this.db.suspendForUpdate();
         
        await files.copyFile(dbPath, stage, fs.constants.COPYFILE_EXCL);
        await this.runScript(path.join(root, 'scripts/populate-national-db.mjs'),
          ['--raw-dir', raw, '--month', month, '--db', stage, '--incremental']);
        const check = new DatabaseSync(stage);
        try {
          const imported = check.prepare('SELECT MAX(reference_month) AS month FROM ingestion_runs').get();
          const integrity = check.prepare('PRAGMA quick_check(1)').get();
          const checkpoint = check.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
          if (imported?.month !== month || integrity?.quick_check !== 'ok' || Number(checkpoint?.busy || 0)) {
            throw new Error('A cópia atualizada não passou na validação.');
          }
        } finally { check.close(); }
        await files.writeFile(journal, JSON.stringify({ backup }), { flag: 'wx' });
        await files.rename(dbPath, backup);
        try { await files.rename(stage, dbPath); }
        catch (error) { await files.rename(backup, dbPath); throw error; }
        recoverRfbSwap(dbPath);
        this.currentMonth = month;
        this.cache.invalidateAll();
        this.phase = 'idle';
        this.logger.log('Base atualizada para ' + month + '. Backup anterior preservado em ' + backup);
      } finally {
        recoverRfbSwap(dbPath);
        this.db.reopen();
        this.maintenance = false;
        await this.presence.resumeAfterDatabaseUpdate();
        for (const suffix of ['', '-wal', '-shm']) await files.rm(stage + suffix, { force: true }).catch(() => undefined);
      }
    } finally { this.active = false; }
  }

  private runScript(script: string, args: string[]): Promise<void> {
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [script, ...args], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      let tail = '';
      const capture = (chunk: Buffer) => { tail = (tail + chunk.toString()).slice(-4000); };
      child.stdout.on('data', capture);
      child.stderr.on('data', capture);
      child.on('error', reject);
      child.on('close', code => code === 0 ? resolve() : reject(new Error('Falha no processo de atualização: ' + tail)));
    });
  }
}
