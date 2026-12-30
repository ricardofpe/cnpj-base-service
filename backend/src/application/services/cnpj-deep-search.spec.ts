import { CnpjProspectingService } from './cnpj-prospecting.service';
import { SqliteDatabaseAdapter } from '../../infrastructure/database/sqlite/sqlite-database.adapter';
import {
  SqlCnpjRepository,
  buildFtsPrefixQuery,
} from '../../infrastructure/database/repositories/sql-cnpj.repository';

describe('Busca Profunda FTS5 (Sócio/QSA, Razão Social, Fantasia) e Facetas Pré-Computadas', () => {
  let adapter: SqliteDatabaseAdapter;
  let repo: SqlCnpjRepository;
  let service: CnpjProspectingService;

  beforeEach(async () => {
    adapter = new SqliteDatabaseAdapter(':memory:');
    repo = new SqlCnpjRepository(adapter);
    service = new CnpjProspectingService(repo);

    await adapter.execute(
      `INSERT INTO rfb_cnaes (codigo, descricao) VALUES ('6319400', 'Portais e servicos de informacao na internet')`,
    );
    await adapter.execute(
      `INSERT INTO rfb_municipios (codigo, descricao) VALUES ('4123', 'BELO HORIZONTE'), ('7107', 'SAO PAULO')`,
    );
    await adapter.execute(
      `INSERT INTO rfb_naturezas (codigo, descricao) VALUES ('2062', 'Sociedade Empresaria Limitada')`,
    );
    await adapter.execute(
      `INSERT INTO rfb_qualificacoes (codigo, descricao) VALUES ('49', 'Socio-Administrador')`,
    );

    await adapter.execute(`
      INSERT INTO empresas (cnpj_basico, razao_social, natureza_juridica, capital_social, porte_empresa)
      VALUES
        ('19197157', 'BASE CNPJ TECNOLOGIA DA INFORMACAO LTDA', '2062', 30000, '03'),
        ('20555666', 'CERTMIDIA CERTIFICACAO DIGITAL E TECNOLOGIA LTDA', '2062', 150000, '03'),
        ('30999888', 'ALFA SERVICOS CONTABEIS LTDA', '2062', 50000, '01')
    `);

    await adapter.execute(`
      INSERT INTO estabelecimentos (
        cnpj, cnpj_basico, cnpj_ordem, cnpj_dv, identificador_matriz_filial,
        nome_fantasia, situacao_cadastral, data_inicio_atividade, cnae_fiscal_principal,
        uf, municipio_codigo, bairro, cep, ddd1, telefone1, correio_eletronico,
        has_phone, has_email, call_status, call_priority_score
      ) VALUES
        ('19197157000187', '19197157', '0001', '87', '1', 'BASE CNPJ', '02', '20131105', '6319400', 'MG', '4123', 'FUNCIONARIOS', '30110028', '31', '25104040', 'marcia@basecnpj.com.br', 1, 1, 'nao_contatado', 85),
        ('20555666000110', '20555666', '0001', '10', '1', 'CERTMIDIA AR DIGITAL', '02', '20190610', '6319400', 'SP', '7107', 'CENTRO', '01001000', '11', '32221111', 'contato@certmidia.com.br', 1, 1, 'nao_contatado', 80),
        ('30999888000155', '30999888', '0001', '55', '1', 'ALFA CONTABILIDADE', '02', '20210201', '6319400', 'SP', '7107', 'MOEMA', '04077000', '11', '39990000', 'atendimento@alfacont.com.br', 1, 1, 'nao_contatado', 75)
    `);

    await adapter.execute(`
      INSERT INTO socios (cnpj_basico, nome_socio, cnpj_cpf_socio, qualificacao_socio, data_entrada_sociedade)
      VALUES
        ('19197157', 'MARCIA APARECIDA QUEIROZ CAMPOS MARCELO CAVALCANTI', '***583846**', '49', '20131105'),
        ('20555666', 'ROBERTO CARLOS MENDES', '***111222**', '49', '20190610')
    `);
  });

  afterEach(async () => {
    await adapter.close();
  });

  it('pagina a vitrine sem contar toda a base e respeita os filtros', async () => {
    const first = await service.searchProspects({
      quickBrowse: true, situacao: '02', page: 1, pageSize: 2, sortBy: 'opened',
    });
    expect(first.items.map(item => item.cnpj)).toEqual(['30999888000155', '20555666000110']);
    expect(first.hasMore).toBe(true);
    expect(first.totalExact).toBe(false);
    const second = await service.searchProspects({
      quickBrowse: true, situacao: '02', page: 2, pageSize: 2, sortBy: 'opened',
    });
    expect(second.items.map(item => item.cnpj)).toEqual(['19197157000187']);
    expect(second.hasMore).toBe(false);
    const filtered = await service.searchProspects({
      quickBrowse: true, situacao: '02', uf: 'SP', cnae: '63', page: 1, pageSize: 10, sortBy: 'opened',
    });
    expect(filtered.items).toHaveLength(2);
    expect(filtered.totalExact).toBe(true);
  });

  it('pagina candidatos textuais na vitrine', async () => {
    const result = await service.searchProspects({
      quickBrowse: true, search: 'CERTMIDIA', situacao: '02', page: 1, pageSize: 12, sortBy: 'priority',
    });
    expect(result.items.map(item => item.cnpj)).toEqual(['20555666000110']);
    expect(result.hasMore).toBe(false);
  });

  it('filtra MEI e não MEI na vitrine', async () => {
    await adapter.execute("INSERT INTO simples (cnpj_basico, opcao_mei) VALUES ('19197157', 'S'), ('20555666', 'N')");
    const base = { quickBrowse: true, situacao: '02', page: 1, pageSize: 10, sortBy: 'opened' as const };
    const mei = await service.searchProspects({ ...base, mei: 'S' });
    const nonMei = await service.searchProspects({ ...base, mei: 'N' });
    expect(mei.items.map(item => item.cnpj)).toEqual(['19197157000187']);
    expect(nonMei.items.map(item => item.cnpj).sort()).toEqual(['20555666000110', '30999888000155']);
  });

  it('constrói expressão FTS5 segura com prefix matching e sem acentos', () => {
    expect(buildFtsPrefixQuery('Márcia Aparecida')).toBe('"marcia"* "aparecida"*');
    expect(buildFtsPrefixQuery('CERTMIDIA!')).toBe('"certmidia"*');
    expect(buildFtsPrefixQuery('   ')).toBe('');
  });

  it('encontra BASE CNPJ ao buscar pelo nome da sócia no QSA (MARCIA APARECIDA) e retorna matchedSocioName', async () => {
    const res = await service.searchProspects({
      search: 'MARCIA APARECIDA',
      page: 1,
      pageSize: 10,
    });

    expect(res.total).toBe(1);
    expect(res.items[0].cnpj).toBe('19197157000187');
    expect(res.items[0].razaoSocial).toContain('BASE CNPJ');
    expect(res.items[0].matchedSocioName).toBe(
      'MARCIA APARECIDA QUEIROZ CAMPOS MARCELO CAVALCANTI',
    );
  });

  it('encontra CERTMIDIA por Razão Social e Fantasia independente de acento ou caixa', async () => {
    const res = await service.searchProspects({
      search: 'certmídia',
      page: 1,
      pageSize: 10,
    });

    expect(res.total).toBe(1);
    expect(res.items[0].cnpj).toBe('20555666000110');
    expect(res.items[0].nomeFantasia).toBe('CERTMIDIA AR DIGITAL');
  });

  it('usa facetas pré-computadas (rfb_facet_states/cnaes/municipios) para responder filter-options em <1ms', async () => {
    await adapter.execute(
      `INSERT INTO rfb_facet_states (uf, count) VALUES ('MG', 2500000), ('SP', 7800000)`,
    );
    await adapter.execute(
      `INSERT INTO rfb_facet_cnaes (codigo, descricao, count) VALUES ('6319400', 'Portais', 95000)`,
    );
    await adapter.execute(
      `INSERT INTO rfb_facet_municipios (uf, codigo, descricao, count) VALUES ('MG', '4123', 'BELO HORIZONTE', 820000)`,
    );

    const opts = await service.getFilterOptions('MG');
    expect(opts.states).toEqual([
      { uf: 'MG', count: 2500000 },
      { uf: 'SP', count: 7800000 },
    ]);
    expect(opts.municipalities).toEqual([
      { codigo: '4123', descricao: 'BELO HORIZONTE', uf: 'MG', count: 820000 },
    ]);

    const unfiltered = await service.searchProspects({ page: 1, pageSize: 10 });
    expect(unfiltered.total).toBe(10300000);
  });
});
