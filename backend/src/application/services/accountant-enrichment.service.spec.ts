import { BadRequestException, NotFoundException } from '@nestjs/common';
import { AccountantEnrichmentService } from './accountant-enrichment.service';
import { SqliteDatabaseAdapter } from '../../infrastructure/database/sqlite/sqlite-database.adapter';
import { SqlAccountantRepository } from '../../infrastructure/database/repositories/sql-accountant.repository';
import { SqlCnpjRepository } from '../../infrastructure/database/repositories/sql-cnpj.repository';

describe('AccountantEnrichmentService', () => {
  let adapter: SqliteDatabaseAdapter;
  let cnpjRepo: SqlCnpjRepository;
  let accRepo: SqlAccountantRepository;
  let service: AccountantEnrichmentService;

  beforeEach(async () => {
    adapter = new SqliteDatabaseAdapter(':memory:');
    cnpjRepo = new SqlCnpjRepository(adapter);
    accRepo = new SqlAccountantRepository(adapter);
    service = new AccountantEnrichmentService(accRepo, cnpjRepo);

    await adapter.execute(`INSERT INTO rfb_cnaes (codigo, descricao) VALUES ('6201501', 'Desenvolvimento de software')`);
    await adapter.execute(`INSERT INTO rfb_municipios (codigo, descricao) VALUES ('4123', 'BELO HORIZONTE')`);

    await adapter.execute(`
      INSERT INTO empresas (cnpj_basico, razao_social, capital_social, porte_empresa)
      VALUES
        ('44444444', 'LOGISTICA DELTA LTDA', 120000, '03'),
        ('55555555', 'SERVICOS EPSILON LTDA', 80000, '01')
    `);
    await adapter.execute(`
      INSERT INTO estabelecimentos (
        cnpj, cnpj_basico, cnpj_ordem, cnpj_dv, situacao_cadastral,
        data_inicio_atividade, cnae_fiscal_principal, municipio_codigo, bairro, cep,
        uf, has_phone, has_email, call_status, call_priority_score
      ) VALUES
        ('44444444000144', '44444444', '0001', '44', '02', '20260110', '6201501', '4123', 'SAVASSI', '30112000', 'MG', 1, 1, 'nao_contatado', 70),
        ('55555555000155', '55555555', '0001', '55', '02', '20251215', '6201501', '4123', 'FUNCIONARIOS', '30130000', 'MG', 1, 1, 'contato_contador', 65)
    `);
  });

  afterEach(async () => {
    await adapter.close();
  });

  it('enriquece explicitamente o CNPJ com contador mantendo metadados claros e sem alterar score arbitrariamente', async () => {
    const saved = await service.upsertAccountantForCnpj('44.444.444/0001-44', {
      nome: 'Fernanda Oliveira',
      escritorio: 'Oliveira & Associados Contabilidade',
      crc: 'CRC-MG 098765/O',
      telefone: '(31) 3222-9000',
      whatsapp: '(31) 99999-0001',
      email: 'fernanda@oliveiracontabil.com.br',
      uf: 'MG',
    });

    expect(saved.id).toBeGreaterThan(0);
    expect(saved.origem).toBe('manual');
    expect(saved.linkedCnpjCount).toBe(1);

    const detail = await cnpjRepo.findCnpjDetail('44444444000144');
    expect(detail?.enrichmentStatus).toBe('enriquecido_manual');
    expect(detail?.callPriorityScore).toBe(70); // Nenhuma mutação implícita de prioridade
    expect(detail?.accountant?.nome).toBe('Fernanda Oliveira');
  });

  it('retorna visão relacional completa do contador com insights da carteira e CNPJs vinculados', async () => {
    const saved = await service.upsertAccountantForCnpj('44444444000144', {
      nome: 'Fernanda Oliveira',
      escritorio: 'Oliveira Contabilidade',
      telefone: '(31) 3222-9000',
      uf: 'MG',
    });
    await service.upsertAccountantForCnpj('55555555000155', {
      accountantId: saved.id,
      nome: 'Fernanda Oliveira',
      escritorio: 'Oliveira Contabilidade',
      telefone: '(31) 3222-9000',
      uf: 'MG',
    });

    const rel = await service.getAccountantDetail(saved.id);
    expect(rel.insights.totalLinkedCnpjs).toBe(2);
    expect(rel.insights.activeCnpjs).toBe(2);
    expect(rel.insights.calledCnpjsCount).toBe(1);
    expect(rel.insights.totalCapitalSocial).toBe(200000);
    expect(rel.insights.statesBreakdown).toEqual([{ uf: 'MG', count: 2 }]);
    expect(rel.linkedCnpjs.map((c) => c.cnpj).sort()).toEqual([
      '44444444000144',
      '55555555000155',
    ]);

    const filteredByAcc = await cnpjRepo.searchCnpjs({
      accountantId: saved.id,
      page: 1,
      pageSize: 10,
    });
    expect(filteredByAcc.total).toBe(2);
  });

  it('importa contadores em lote via CSV ignorando CNPJs inexistentes ou inválidos', async () => {
    const csv = [
      'cnpj;nome;escritorio;crc;telefone;whatsapp;email;observacoes',
      '44.444.444/0001-44;Ricardo Mendes;Mendes Contabil;CRC-MG 554433;(31) 3010-2020;(31) 98888-1111;ricardo@mendes.cnt.br;Cliente VIP',
      '99.999.999/0001-99;Inexistente;Nao existe;CRC-00;(11) 0000-0000;;x@x.com;',
      '123;Curto;Errado;;;;;',
    ].join('\n');

    const res = await service.importCsv(csv);
    expect(res).toEqual({ imported: 1, skipped: 2 });

    const list = await service.listAccountants({ search: 'Mendes' });
    expect(list.total).toBe(1);
    expect(list.items[0].crc).toBe('CRC-MG 554433');
  });

  it('remove vínculo entre CNPJ e contador e valida entradas inválidas', async () => {
    const saved = await service.upsertAccountantForCnpj('44444444000144', {
      nome: 'João Silva',
    });
    const unlinked = await service.unlinkAccountantFromCnpj('44444444000144', saved.id);
    expect(unlinked.removed).toBe(true);

    await expect(
      service.upsertAccountantForCnpj('44444444000144', { nome: '' }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.upsertAccountantForCnpj('88888888000188', { nome: 'Valido' }),
    ).rejects.toThrow(NotFoundException);
    await expect(service.getAccountantDetail(999999)).rejects.toThrow(NotFoundException);
  });
});
