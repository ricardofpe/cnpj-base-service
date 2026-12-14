import { BadRequestException, NotFoundException } from '@nestjs/common';
import { SqliteDatabaseAdapter } from '../../infrastructure/database/sqlite/sqlite-database.adapter';
import { SqlSocioRepository } from '../../infrastructure/database/repositories/sql-socio.repository';
import { SqlAccountantRepository } from '../../infrastructure/database/repositories/sql-accountant.repository';
import { QueryCacheService } from '../../infrastructure/cache/query-cache.service';
import { SocioInsightService } from './socio-insight.service';
import { AccountantEnrichmentService } from './accountant-enrichment.service';
import { SqlCnpjRepository } from '../../infrastructure/database/repositories/sql-cnpj.repository';

describe('SocioInsightService & Accountant Full-View Insights', () => {
  let db: SqliteDatabaseAdapter;
  let socioService: SocioInsightService;
  let accountantService: AccountantEnrichmentService;
  let cache: QueryCacheService;

  beforeEach(async () => {
    db = new SqliteDatabaseAdapter(':memory:');

    // Tabelas auxiliares
    await db.execute(`INSERT INTO rfb_cnaes (codigo, descricao) VALUES ('6319400', 'Portais e provedores de internet')`);
    await db.execute(`INSERT INTO rfb_cnaes (codigo, descricao) VALUES ('6920601', 'Atividades de contabilidade')`);
    await db.execute(`INSERT INTO rfb_municipios (codigo, descricao) VALUES ('4123', 'BELO HORIZONTE')`);
    await db.execute(`INSERT INTO rfb_qualificacoes (codigo, descricao) VALUES ('49', 'Sócio-Administrador')`);
    await db.execute(`INSERT INTO rfb_qualificacoes (codigo, descricao) VALUES ('22', 'Sócio')`);

    // Empresa 1: NOTORIUM (Matriz + Filial — mesmo cnpj_basico 19197157)
    await db.execute(
      `INSERT INTO empresas (cnpj_basico, razao_social, natureza_juridica, capital_social, porte_empresa)
       VALUES ('19197157', 'NOTORIUM CERTIFICADORA LTDA', '2062', 30000, '03')`,
    );
    await db.execute(
      `INSERT INTO estabelecimentos (
         cnpj, cnpj_basico, cnpj_ordem, cnpj_dv, identificador_matriz_filial, nome_fantasia,
         situacao_cadastral, data_inicio_atividade, cnae_fiscal_principal, uf, municipio_codigo,
         ddd1, telefone1, correio_eletronico, has_phone, has_email, call_status
       ) VALUES (
         '19197157000187', '19197157', '0001', '87', '1', 'NOTORIUM MATRIZ',
         '02', '20131105', '6319400', 'MG', '4123',
         '31', '25104040', 'marcia@notorium.com.br', 1, 1, 'nao_contatado'
       )`,
    );
    await db.execute(
      `INSERT INTO estabelecimentos (
         cnpj, cnpj_basico, cnpj_ordem, cnpj_dv, identificador_matriz_filial, nome_fantasia,
         situacao_cadastral, data_inicio_atividade, cnae_fiscal_principal, uf, municipio_codigo,
         ddd1, telefone1, correio_eletronico, has_phone, has_email, call_status
       ) VALUES (
         '19197157000268', '19197157', '0002', '68', '2', 'NOTORIUM FILIAL',
         '02', '20180903', '6319400', 'MG', '4123',
         '31', '25104040', 'filial@notorium.com.br', 1, 1, 'nao_contatado'
       )`,
    );
    await db.execute(`INSERT INTO simples (cnpj_basico, opcao_simples, opcao_mei) VALUES ('19197157', 'S', 'N')`);

    // Empresa 2: NOTORIUM HOLDING (outro cnpj_basico 22334455, com co-sócio)
    await db.execute(
      `INSERT INTO empresas (cnpj_basico, razao_social, natureza_juridica, capital_social, porte_empresa)
       VALUES ('22334455', 'NOTORIUM HOLDING DIGITAL LTDA', '2062', 120000, '05')`,
    );
    await db.execute(
      `INSERT INTO estabelecimentos (
         cnpj, cnpj_basico, cnpj_ordem, cnpj_dv, identificador_matriz_filial, nome_fantasia,
         situacao_cadastral, data_inicio_atividade, cnae_fiscal_principal, uf, municipio_codigo,
         ddd1, telefone1, correio_eletronico, has_phone, has_email, call_status
       ) VALUES (
         '22334455000110', '22334455', '0001', '10', '1', 'NOTORIUM GROUP',
         '02', '20260110', '6319400', 'MG', '4123',
         '31', '99998888', 'contato@notoriumgroup.com.br', 1, 1, 'nao_contatado'
       )`,
    );

    // Empresa 3: Escritório Contábil próprio (02955835000120)
    await db.execute(
      `INSERT INTO empresas (cnpj_basico, razao_social, natureza_juridica, capital_social, porte_empresa)
       VALUES ('02955835', 'CONTABILIDADE SAO SEBASTIAO LTDA', '2062', 50000, '01')`,
    );
    await db.execute(
      `INSERT INTO estabelecimentos (
         cnpj, cnpj_basico, cnpj_ordem, cnpj_dv, identificador_matriz_filial, nome_fantasia,
         situacao_cadastral, data_inicio_atividade, cnae_fiscal_principal, uf, municipio_codigo,
         ddd1, telefone1, correio_eletronico, has_phone, has_email, call_status
       ) VALUES (
         '02955835000120', '02955835', '0001', '20', '1', 'SAO SEBASTIAO CONTABIL',
         '02', '20000510', '6920601', 'MG', '4123',
         '31', '33334444', 'fiscal@saosebastiao.cnt.br', 1, 1, 'nao_contatado'
       )`,
    );

    // Sócios QSA
    await db.execute(
      `INSERT INTO socios (cnpj_basico, identificador_socio, nome_socio, cnpj_cpf_socio, qualificacao_socio, data_entrada_sociedade, faixa_etaria)
       VALUES ('19197157', '2', 'MARCIA APARECIDA QUEIROZ', '***583846**', '49', '20131105', '6')`,
    );
    await db.execute(
      `INSERT INTO socios (cnpj_basico, identificador_socio, nome_socio, cnpj_cpf_socio, qualificacao_socio, data_entrada_sociedade, faixa_etaria)
       VALUES ('22334455', '2', 'MARCIA APARECIDA QUEIROZ', '***583846**', '49', '20260110', '6')`,
    );
    await db.execute(
      `INSERT INTO socios (cnpj_basico, identificador_socio, nome_socio, cnpj_cpf_socio, qualificacao_socio, data_entrada_sociedade, faixa_etaria)
       VALUES ('22334455', '2', 'CARLOS EDUARDO MENDES', '***112233**', '22', '20260110', '5')`,
    );
    await db.execute(
      `INSERT INTO socios (cnpj_basico, identificador_socio, nome_socio, cnpj_cpf_socio, qualificacao_socio, data_entrada_sociedade, faixa_etaria)
       VALUES ('02955835', '2', 'JOAO CONTADOR PEREIRA', '***778899**', '49', '20000510', '7')`,
    );

    // Contador vinculado às empresas de Márcia
    await db.execute(
      `INSERT INTO accountants (id, nome, escritorio, crc, cnpj_escritorio, telefone, email, uf, municipio, origem, confianca)
       VALUES (10, 'CONTABILIDADE SAO SEBASTIAO', 'SAO SEBASTIAO CONTABIL', 'CRC-MG 012345', '02955835000120', '(31) 33334444', 'fiscal@saosebastiao.cnt.br', 'MG', 'BELO HORIZONTE', 'manual', 100)`,
    );
    await db.execute(
      `INSERT INTO cnpj_accountants (cnpj, accountant_id, is_primary, relationship_source, confidence)
       VALUES ('19197157000187', 10, 1, 'manual', 100)`,
    );
    await db.execute(
      `INSERT INTO cnpj_accountants (cnpj, accountant_id, is_primary, relationship_source, confidence)
       VALUES ('22334455000110', 10, 1, 'manual', 100)`,
    );

    cache = new QueryCacheService();
    const socioRepo = new SqlSocioRepository(db);
    const accRepo = new SqlAccountantRepository(db);
    const cnpjRepo = new SqlCnpjRepository(db);

    socioService = new SocioInsightService(socioRepo, cache);
    accountantService = new AccountantEnrichmentService(accRepo, cnpjRepo, cache);
  });

  afterEach(async () => {
    await db.close();
  });

  it('monta dossiê completo de pessoa/QSA sem duplicar capital de filial, com co-sócios, contadores e arestas do grafo', async () => {
    const profile = await socioService.getSocioProfile('MARCIA APARECIDA QUEIROZ', '***583846**');

    expect(profile.nomeSocio).toBe('MARCIA APARECIDA QUEIROZ');
    expect(profile.faixaEtariaLabel).toBe('51 a 60 anos');
    expect(profile.insights.totalCompanies).toBe(2);
    expect(profile.insights.totalEstablishments).toBe(3); // Matriz + Filial + Holding
    // Capital social NÃO pode duplicar Matriz + Filial (30.000 + 120.000 = 150.000)
    expect(profile.insights.totalCapitalSocial).toBe(150000);
    expect(profile.insights.contactPhones).toEqual(
      expect.arrayContaining(['(31) 25104040', '(31) 99998888']),
    );
    expect(profile.insights.contactEmails).toEqual(
      expect.arrayContaining(['marcia@notorium.com.br', 'contato@notoriumgroup.com.br']),
    );

    // Co-sócio com aresta exata (sharedCnpjBasicos) para o grafo interativo
    expect(profile.coSocios).toHaveLength(1);
    expect(profile.coSocios[0].nomeSocio).toBe('CARLOS EDUARDO MENDES');
    expect(profile.coSocios[0].sharedCnpjBasicos).toEqual(['22334455']);

    // Contador vinculado com arestas exatas (sharedCnpjs)
    expect(profile.linkedAccountants).toHaveLength(1);
    expect(profile.linkedAccountants[0].id).toBe(10);
    expect(profile.linkedAccountants[0].sharedCnpjs).toEqual(
      expect.arrayContaining(['19197157000187', '22334455000110']),
    );
    expect(profile.insights.commercialSignals.length).toBeGreaterThanOrEqual(2);
  });

  it('busca sócios via socios_fts e recupera typos com ranking fuzzy (Fuse.js)', async () => {
    const exact = await socioService.searchSocios({ search: 'MARCIA QUEIROZ' });
    expect(exact.total).toBe(1);
    expect(exact.items[0].nomeSocio).toBe('MARCIA APARECIDA QUEIROZ');
    expect(exact.items[0].companyCount).toBe(2);

    const fuzzy = await socioService.searchSocios({ search: 'MARCIA APARECDIA' });
    expect(fuzzy.items.some((i) => i.nomeSocio === 'MARCIA APARECIDA QUEIROZ')).toBe(true);
  });

  it('enriquece AccountantDetail com sócios do próprio escritório, sócios da carteira e mapa companySocios', async () => {
    const detail = await accountantService.getAccountantDetail(10);

    expect(detail.officeSocios).toHaveLength(1);
    expect(detail.officeSocios[0].nomeSocio).toBe('JOAO CONTADOR PEREIRA');

    expect(detail.portfolioSocios.length).toBe(2);
    expect(detail.portfolioSocios[0].nomeSocio).toBe('MARCIA APARECIDA QUEIROZ');
    expect(detail.portfolioSocios[0].companiesInPortfolio).toBe(2);
    expect(detail.portfolioSocios[0].totalCapitalInPortfolio).toBe(150000);

    expect(detail.companySocios['22334455']).toHaveLength(2);
    expect(detail.insights.totalUniqueSocios).toBe(2);
    expect(detail.insights.commercialSignals.length).toBeGreaterThan(0);
  });

  it('rejeita consulta de sócio inválida (400) ou inexistente (404)', async () => {
    await expect(socioService.getSocioProfile('A')).rejects.toBeInstanceOf(BadRequestException);
    await expect(socioService.getSocioProfile('PESSOA INEXISTENTE XYZ')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
