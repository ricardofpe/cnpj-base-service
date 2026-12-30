import { BadRequestException, NotFoundException } from '@nestjs/common';
import { CnpjProspectingService } from './cnpj-prospecting.service';
import { SqliteDatabaseAdapter } from '../../infrastructure/database/sqlite/sqlite-database.adapter';
import { SqlCnpjRepository } from '../../infrastructure/database/repositories/sql-cnpj.repository';
import { SqlAccountantRepository } from '../../infrastructure/database/repositories/sql-accountant.repository';

function daysAgoYyyymmdd(days: number): string {
  const d = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}${m}${day}`;
}

describe('CnpjProspectingService', () => {
  let adapter: SqliteDatabaseAdapter;
  let cnpjRepo: SqlCnpjRepository;
  let accRepo: SqlAccountantRepository;
  let service: CnpjProspectingService;

  beforeEach(async () => {
    adapter = new SqliteDatabaseAdapter(':memory:');
    cnpjRepo = new SqlCnpjRepository(adapter);
    accRepo = new SqlAccountantRepository(adapter);
    service = new CnpjProspectingService(cnpjRepo);

    await adapter.execute(`INSERT INTO rfb_cnaes (codigo, descricao) VALUES ('6201501', 'Desenvolvimento de software')`);
    await adapter.execute(`INSERT INTO rfb_municipios (codigo, descricao) VALUES ('7107', 'SAO PAULO')`);
    await adapter.execute(`INSERT INTO rfb_naturezas (codigo, descricao) VALUES ('2062', 'Sociedade Empresaria Limitada')`);
    await adapter.execute(`INSERT INTO rfb_qualificacoes (codigo, descricao) VALUES ('49', 'Socio-Administrador')`);

    await adapter.execute(`
      INSERT INTO empresas (cnpj_basico, razao_social, natureza_juridica, capital_social, porte_empresa)
      VALUES
        ('11111111', 'TECH ALPHA LTDA', '2062', 250000, '03'),
        ('22222222', 'COMERCIO BETA ME', '2062', 15000, '01'),
        ('33333333', 'INDUSTRIA GAMA INATIVA SA', '2062', 800000, '05'),
        ('44444444', 'STARTUP NOVA LTDA', '2062', 60000, '01')
    `);

    await adapter.execute(`
      INSERT INTO simples (cnpj_basico, opcao_simples, opcao_mei)
      VALUES ('11111111', 'N', 'N'), ('22222222', 'S', 'S'), ('44444444', 'S', 'N')
    `);

    const dtNearing1y = daysAgoYyyymmdd(320);  
    const dtBrandNew = daysAgoYyyymmdd(30);  

    await adapter.execute(
      `
      INSERT INTO estabelecimentos (
        cnpj, cnpj_basico, cnpj_ordem, cnpj_dv, identificador_matriz_filial,
        nome_fantasia, situacao_cadastral, data_inicio_atividade, cnae_fiscal_principal,
        uf, municipio_codigo, bairro, cep, ddd1, telefone1, correio_eletronico,
        has_phone, has_email, call_status, call_priority_score
      ) VALUES
        ('11111111000101', '11111111', '0001', '01', '1', 'ALPHA CLOUD', '02', ?, '6201501', 'SP', '7107', 'BELA VISTA', '01310300', '11', '988887777', 'fiscal@contabilalpha.com.br', 1, 1, 'nao_contatado', 85),
        ('22222222000102', '22222222', '0001', '02', '1', 'BETA LOJA', '02', '20180115', '6201501', 'RJ', '7107', 'CENTRO', '20040002', '', '', '', 0, 0, 'callback', 45),
        ('33333333000103', '33333333', '0001', '03', '1', 'GAMA OLD', '08', '20100301', '6201501', 'SP', '7107', 'MOEMA', '04077000', '11', '33334444', 'contato@gama.com.br', 1, 1, 'nao_contatado', 20),
        ('44444444000104', '44444444', '0001', '04', '1', 'NOVA TECH', '02', ?, '6201501', 'MG', '7107', 'SAVASSI', '30112000', '31', '999990000', 'contato@novatech.com.br', 1, 1, 'nao_contatado', 78)
      `,
      [dtNearing1y, dtBrandNew],
    );

    await adapter.execute(`
      INSERT INTO socios (cnpj_basico, nome_socio, cnpj_cpf_socio, qualificacao_socio, data_entrada_sociedade)
      VALUES ('11111111', 'MARIA SILVA', '***123456**', '49', ?)
    `, [dtNearing1y]);

    await accRepo.upsertAndLinkToCnpj('11111111000101', {
      nome: 'Carlos Contador',
      escritorio: 'Alpha Contabilidade',
      crc: 'CRC-SP 123456',
      telefone: '(11) 3000-1000',
      email: 'fiscal@contabilalpha.com.br',
      origem: 'manual',
    });
  });

  afterEach(async () => {
    await adapter.close();
  });

  it('filtra preset ready_to_call retornando apenas empresas ativas com telefone pendentes', async () => {
    const result = await service.searchProspects({ preset: 'ready_to_call', page: 1, pageSize: 10 });
    expect(result.total).toBe(2);
    expect(result.items[0].cnpj).toBe('11111111000101');
    expect(result.items[0].accountant?.nome).toBe('Carlos Contador');
  });

  it('separa MEI, não MEI e empresas sem informação nas buscas paginadas', async () => {
    for (const quickBrowse of [false, true]) {
      const mei = await service.searchProspects({ mei: 'S', quickBrowse, pageSize: 10 });
      const nonMei = await service.searchProspects({ mei: 'N', quickBrowse, pageSize: 10 });
      expect(mei.items.map(item => item.cnpj)).toEqual(['22222222000102']);
      expect(nonMei.items.map(item => item.cnpj).sort()).toEqual(['11111111000101', '44444444000104']);
      expect(nonMei.items.every(item => item.opcaoMei === 'N')).toBe(true);
    }
    const all = await service.searchProspects({ quickBrowse: true, pageSize: 10 });
    expect(all.items.find(item => item.cnpj === '33333333000103')?.opcaoMei).toBe('');
  });

  it('filtra presença digital antes da paginação', async () => {
    await adapter.execute('CREATE TABLE developer_presence (cnpj TEXT PRIMARY KEY, status TEXT NOT NULL)');
    await adapter.execute("INSERT INTO developer_presence (cnpj, status) VALUES ('11111111000101', 'SITE'), ('22222222000102', 'NOT_FOUND')");
    const sites = await service.searchProspects({ presence: 'SITE', quickBrowse: true, pageSize: 10 });
    const missing = await service.searchProspects({ presence: 'NOT_FOUND', quickBrowse: true, pageSize: 10 });
    const unverified = await service.searchProspects({ presence: 'UNVERIFIED', quickBrowse: true, pageSize: 10 });
    expect(sites.items.map(item => item.cnpj)).toEqual(['11111111000101']);
    expect(missing.items.map(item => item.cnpj)).toEqual(['22222222000102']);
    expect(unverified.items.map(item => item.cnpj)).not.toContain('11111111000101');
  });

  it('identifica corretamente empresas prestes a completar 1 ano (nearing_1y), menos de 1 ano (under_1y) e recém-abertas (<90d)', async () => {
    const nearing = await service.searchProspects({ preset: 'nearing_1y' });
    expect(nearing.items.map((i) => i.cnpj)).toEqual(['11111111000101']);
    expect(nearing.items[0].lifecycleStage).toBe('nearing_1y');
    expect(nearing.items[0].salesTriggerLabel).toContain('Renovação A1');

    const brandNew = await service.searchProspects({ preset: 'brand_new_90d' });
    expect(brandNew.items.map((i) => i.cnpj)).toEqual(['44444444000104']);
    expect(brandNew.items[0].lifecycleStage).toBe('brand_new_90d');

    const under1y = await service.searchProspects({ preset: 'under_1y' });
    expect(under1y.total).toBe(2);

    const nonMei = await service.searchProspects({ preset: 'non_mei_active' });
    expect(nonMei.items.map((i) => i.cnpj)).not.toContain('22222222000102');
  });

  it('filtra por localização granular (UF, bairro, prefixo de CEP) e status explícito de enriquecimento', async () => {
    const byBairro = await service.searchProspects({ uf: 'SP', bairro: 'Bela Vista' });
    expect(byBairro.items.map((i) => i.cnpj)).toEqual(['11111111000101']);

    const byCep = await service.searchProspects({ cepPrefix: '30112' });
    expect(byCep.items.map((i) => i.cnpj)).toEqual(['44444444000104']);

    const enrichedOnly = await service.searchProspects({ enrichmentStatus: 'enriquecido_manual' });
    expect(enrichedOnly.items.map((i) => i.cnpj)).toEqual(['11111111000101']);
  });

  it('filtra por Simples Nacional e por preset high_capital corretamente', async () => {
    const simplesOnly = await service.searchProspects({ preset: 'simples_nacional' });
    expect(simplesOnly.items.map((i) => i.cnpj).sort()).toEqual(['22222222000102', '44444444000104']);

    const highCap = await service.searchProspects({ preset: 'high_capital' });
    expect(highCap.items.map((i) => i.cnpj)).toEqual(['11111111000101']);
  });

  it('retorna dossiê completo com sócios e contadores vinculados para CNPJ formatado', async () => {
    const detail = await service.getCnpjDetail('11.111.111/0001-01');
    expect(detail.razaoSocial).toBe('TECH ALPHA LTDA');
    expect(detail.socios).toHaveLength(1);
    expect(detail.socios[0].nomeSocio).toBe('MARIA SILVA');
    expect(detail.accountants).toHaveLength(1);
    expect(detail.accountants[0].crc).toBe('CRC-SP 123456');
  });

  it('rejeita CNPJ inválido com BadRequestException e inexistente com NotFoundException', async () => {
    await expect(service.getCnpjDetail('1234')).rejects.toThrow(BadRequestException);
    await expect(service.getCnpjDetail('99999999000199')).rejects.toThrow(NotFoundException);
  });

  it('registra ligação e atualiza automaticamente o call_status, coortes e próximo lead recomendado', async () => {
    const statsBefore = await service.getStats();
    expect(statsBefore.nearing1Year).toBe(1);
    expect(statsBefore.brandNew90d).toBe(1);
    expect(statsBefore.under1Year).toBe(2);
    expect(statsBefore.nextRecommended?.cnpj).toBe('11111111000101');

    const log = await service.logCall({
      cnpj: '11.111.111/0001-01',
      outcome: 'contato_contador',
      contactedPerson: 'Carlos Contador',
      phoneUsed: '(11) 3000-1000',
      notes: 'Pediu proposta por WhatsApp',
    });

    expect(log.outcome).toBe('contato_contador');
    const detail = await service.getCnpjDetail('11111111000101');
    expect(detail.callStatus).toBe('contato_contador');
    expect(detail.callLogs).toHaveLength(1);

    const statsAfter = await service.getStats();
    expect(statsAfter.totalCnpjs).toBe(4);
    expect(statsAfter.activeCnpjs).toBe(3);
    expect(statsAfter.withAccountant).toBe(1);
  });
});
