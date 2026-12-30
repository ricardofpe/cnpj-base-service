import { DatabaseSync } from 'node:sqlite';
import { DeveloperWorkspaceService } from './developer-workspace.service';
import { DatabaseAdapterPort } from '../../../domain/ports/database.port';

describe('DeveloperWorkspaceService', () => {
  let sqlite: DatabaseSync;
  let service: DeveloperWorkspaceService;
  beforeEach(async () => {
    sqlite = new DatabaseSync(':memory:');
    sqlite.exec('CREATE TABLE estabelecimentos (cnpj TEXT PRIMARY KEY, cnpj_basico TEXT, nome_fantasia TEXT, uf TEXT, cnae_fiscal_principal TEXT, data_inicio_atividade TEXT); CREATE TABLE empresas (cnpj_basico TEXT PRIMARY KEY, razao_social TEXT)');
    const db = {
      execute: async (sql: string, params: Array<string | number> = []) => { sqlite.prepare(sql).run(...params); return { changes: 1 }; },
      query: async (sql: string, params: Array<string | number> = []) => sqlite.prepare(sql).all(...params),
      queryOne: async (sql: string, params: Array<string | number> = []) => sqlite.prepare(sql).get(...params) ?? null,
    } as unknown as DatabaseAdapterPort;
    service = new DeveloperWorkspaceService(db);
    await service.onModuleInit();
  });
  afterEach(() => sqlite.close());

  it('persists profile and updates tracking by CNPJ', async () => {
    await service.saveProfile({ name: 'Ana', services: 'Sites', portfolio: '' });
    await service.saveTracking('12345678000190', { stage: 'CONTACTED', notes: 'Contato' });
    await service.saveTracking('12345678000190', { stage: 'PROPOSAL', notes: 'Enviar proposta' });
    const result = await service.getWorkspace();
    expect(result.profile.name).toBe('Ana');
    expect(result.records['12345678000190']).toMatchObject({ stage: 'PROPOSAL', notes: 'Enviar proposta' });
  });

  it('rejects invalid stages and CNPJs', async () => {
    await expect(service.saveTracking('abc', { stage: 'NEW' })).rejects.toThrow();
    await expect(service.saveTracking('12345678000190', { stage: 'INVALID' })).rejects.toThrow();
  });

  it('persists unavailable contacts and allows moving them back to the funnel', async () => {
    await service.saveTracking('12345678000190', { stage: 'CONTACT_UNAVAILABLE', notes: 'Telefone indisponível' });
    expect((await service.getWorkspace()).records['12345678000190']).toMatchObject({ stage: 'CONTACT_UNAVAILABLE', notes: 'Telefone indisponível' });
    await service.saveTracking('12345678000190', { stage: 'CONTACTED', notes: 'Novo telefone' });
    expect((await service.getWorkspace()).records['12345678000190']).toMatchObject({ stage: 'CONTACTED' });
  });

  it('remove apenas o acompanhamento e os contatos do CNPJ informado', async () => {
    await service.logContact('12345678000190', { channel: 'EMAIL', note: 'Contato' });
    await service.logContact('98765432000190', { channel: 'PHONE' });
    await service.deleteTracking('12345678000190');
    const workspace = await service.getWorkspace();
    expect(workspace.records['12345678000190']).toBeUndefined();
    expect(workspace.records['98765432000190']).toBeDefined();
    expect(workspace.contacts.map(contact => contact.cnpj)).toEqual(['98765432000190']);
    await expect(service.deleteTracking('abc')).rejects.toThrow();
  });

  it('registra contatos e mantém etapas avançadas e notas', async () => {
    await service.logContact('12345678000190', { channel: 'EMAIL', note: 'Apresentação' });
    let workspace = await service.getWorkspace();
    expect(workspace.records['12345678000190']).toMatchObject({ stage: 'CONTACTED' });
    expect(workspace.contacts[0]).toMatchObject({ channel: 'EMAIL', note: 'Apresentação' });
    await service.saveTracking('12345678000190', { stage: 'PROPOSAL', notes: 'Enviar proposta' });
    await service.logContact('12345678000190', { channel: 'PHONE' });
    workspace = await service.getWorkspace();
    expect(workspace.records['12345678000190']).toMatchObject({ stage: 'PROPOSAL', notes: 'Enviar proposta' });
    expect(workspace.contacts).toHaveLength(2);
    await expect(service.logContact('12345678000190', { channel: 'INVALID' })).rejects.toThrow();
  });
});

