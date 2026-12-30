import { BadRequestException, Inject, Injectable, OnModuleInit } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DATABASE_ADAPTER } from '../../../domain/ports/tokens';
import { DatabaseAdapterPort } from '../../../domain/ports/database.port';

@Injectable()
export class DeveloperWorkspaceService implements OnModuleInit {
  constructor(@Inject(DATABASE_ADAPTER) private readonly db: DatabaseAdapterPort) {}

  async onModuleInit() {
    await this.db.execute('CREATE TABLE IF NOT EXISTS developer_presence_selection (cnpj TEXT PRIMARY KEY, selected_at TEXT NOT NULL)');
    await this.db.execute('CREATE TABLE IF NOT EXISTS developer_workspace (id TEXT PRIMARY KEY, value TEXT NOT NULL)');
    await this.db.execute('CREATE TABLE IF NOT EXISTS developer_tracking (cnpj TEXT PRIMARY KEY, stage TEXT NOT NULL, notes TEXT NOT NULL, updated_at TEXT NOT NULL)');
    await this.db.execute('CREATE TABLE IF NOT EXISTS developer_contacts (id TEXT PRIMARY KEY, cnpj TEXT NOT NULL, channel TEXT NOT NULL, note TEXT NOT NULL, created_at TEXT NOT NULL)');
  }

  async getWorkspace() {
    const profile = await this.db.queryOne<{ value: string }>('SELECT value FROM developer_workspace WHERE id = ?', ['profile']);
    const rows = await this.db.query<{ cnpj: string; stage: string; notes: string; updated_at: string; company_name: string | null; uf: string | null; cnae: string | null; data_inicio_atividade: string | null }>(`
      SELECT t.cnpj, t.stage, t.notes, t.updated_at,
        COALESCE(NULLIF(e.nome_fantasia, ''), emp.razao_social) AS company_name,
        e.uf, e.cnae_fiscal_principal AS cnae, e.data_inicio_atividade
      FROM developer_tracking t
      LEFT JOIN estabelecimentos e ON e.cnpj = t.cnpj
      LEFT JOIN empresas emp ON emp.cnpj_basico = e.cnpj_basico`);
    const contacts = await this.db.query<{ id: string; cnpj: string; channel: string; note: string; created_at: string }>('SELECT id, cnpj, channel, note, created_at FROM developer_contacts ORDER BY created_at DESC');
    return {
      profile: profile ? JSON.parse(profile.value) : { name: '', services: '', portfolio: '' },
      records: Object.fromEntries(rows.map(row => [row.cnpj, { stage: row.stage, notes: row.notes, updatedAt: row.updated_at, companyName: row.company_name, uf: row.uf, cnaePrincipal: row.cnae, dataInicioAtividade: row.data_inicio_atividade }])),
      contacts: contacts.map(row => ({ id: row.id, cnpj: row.cnpj, channel: row.channel, note: row.note, createdAt: row.created_at })),
    };
  }

  async saveProfile(input: { name?: unknown; services?: unknown; portfolio?: unknown }) {
    const profile = {
      name: typeof input?.name === 'string' ? input.name.slice(0, 100).trim() : '',
      services: typeof input?.services === 'string' ? input.services.slice(0, 500).trim() : '',
      portfolio: typeof input?.portfolio === 'string' ? input.portfolio.slice(0, 300).trim() : '',
    };
    await this.db.execute('INSERT INTO developer_workspace (id, value) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET value = excluded.value', ['profile', JSON.stringify(profile)]);
    return profile;
  }

  async saveTracking(cnpj: string, input: { stage?: unknown; notes?: unknown }) {
    if (!/^\d{14}$/.test(cnpj) || !['NEW', 'CONTACTED', 'CONTACT_UNAVAILABLE', 'REPLIED', 'PROPOSAL', 'WON', 'LOST'].includes(String(input?.stage))) {
      throw new BadRequestException('CNPJ ou etapa inválida.');
    }
    const entry = { stage: String(input.stage), notes: typeof input.notes === 'string' ? input.notes.slice(0, 2000) : '', updatedAt: new Date().toISOString() };
    await this.db.execute('INSERT INTO developer_tracking (cnpj, stage, notes, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(cnpj) DO UPDATE SET stage = excluded.stage, notes = excluded.notes, updated_at = excluded.updated_at', [cnpj, entry.stage, entry.notes, entry.updatedAt]);
    if (entry.stage !== 'NEW') await this.db.execute('DELETE FROM developer_presence_selection WHERE cnpj = ?', [cnpj]);
    return entry;
  }

  async deleteTracking(cnpj: string) {
    if (!/^\d{14}$/.test(cnpj)) throw new BadRequestException('CNPJ inválido.');
    await this.db.execute('DELETE FROM developer_contacts WHERE cnpj = ?', [cnpj]);
    await this.db.execute('DELETE FROM developer_tracking WHERE cnpj = ?', [cnpj]);
    return { deleted: true };
  }

  async logContact(cnpj: string, input: { channel?: unknown; note?: unknown }) {
    const channel = String(input?.channel || '');
    if (!/^\d{14}$/.test(cnpj) || !['PHONE', 'EMAIL', 'WHATSAPP', 'OTHER'].includes(channel)) {
      throw new BadRequestException('CNPJ ou canal inválido.');
    }
    const contact = { id: randomUUID(), cnpj, channel, note: typeof input.note === 'string' ? input.note.slice(0, 2000) : '', createdAt: new Date().toISOString() };
    await this.db.execute('INSERT INTO developer_contacts (id, cnpj, channel, note, created_at) VALUES (?, ?, ?, ?, ?)', [contact.id, cnpj, channel, contact.note, contact.createdAt]);
    await this.db.execute("INSERT INTO developer_tracking (cnpj, stage, notes, updated_at) VALUES (?, 'CONTACTED', '', ?) ON CONFLICT(cnpj) DO UPDATE SET stage = CASE WHEN developer_tracking.stage = 'NEW' THEN 'CONTACTED' ELSE developer_tracking.stage END, updated_at = excluded.updated_at", [cnpj, contact.createdAt]);
    await this.db.execute('DELETE FROM developer_presence_selection WHERE cnpj = ?', [cnpj]);
    return contact;
  }
}

