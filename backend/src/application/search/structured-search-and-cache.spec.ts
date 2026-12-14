import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildEmailFtsQuery,
  parseStructuredSearch,
} from './structured-search.parser';
import { CnpjProspectingService } from '../services/cnpj-prospecting.service';
import { QueryCacheService } from '../../infrastructure/cache/query-cache.service';
import { SqliteDatabaseAdapter } from '../../infrastructure/database/sqlite/sqlite-database.adapter';
import { SqlCnpjRepository } from '../../infrastructure/database/repositories/sql-cnpj.repository';

describe('Busca Estruturada/Fuzzy (search-query-parser + Fuse.js), Cache LRU e Worker Pool (Piscina)', () => {
  let adapter: SqliteDatabaseAdapter;
  let repo: SqlCnpjRepository;
  let cache: QueryCacheService;
  let service: CnpjProspectingService;

  beforeEach(async () => {
    adapter = new SqliteDatabaseAdapter(':memory:');
    repo = new SqlCnpjRepository(adapter);
    cache = new QueryCacheService();
    service = new CnpjProspectingService(repo, cache);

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
        ('19197157', 'NOTORIUM CERTIFICADORA E TECNOLOGIA DE INFORMACAO LTDA', '2062', 30000, '03'),
        ('09155925', 'DINAMICA SERVICOS ESPECIALIZADOS E CORRETORA DE SEGUROS LTDA', '2062', 50000, '05')
    `);

    await adapter.execute(`
      INSERT INTO estabelecimentos (
        cnpj, cnpj_basico, cnpj_ordem, cnpj_dv, identificador_matriz_filial,
        nome_fantasia, situacao_cadastral, data_inicio_atividade, cnae_fiscal_principal,
        uf, municipio_codigo, bairro, cep, ddd1, telefone1, correio_eletronico,
        has_phone, has_email, call_status, call_priority_score
      ) VALUES
        ('19197157000187', '19197157', '0001', '87', '1', 'NOTORIUM CERTIFICADORA', '02', '20131105', '6319400', 'MG', '4123', 'FUNCIONARIOS', '30110028', '31', '25104040', 'marcia@notorium.com.br', 1, 1, 'nao_contatado', 85),
        ('09155925000186', '09155925', '0001', '86', '1', 'CERTMIDIA', '02', '20071024', '6319400', 'MG', '4123', 'SANTA EFIGENIA', '30150322', '31', '32749340', 'contato@certmidia.com.br', 1, 1, 'nao_contatado', 80)
    `);

    await adapter.execute(`
      INSERT INTO socios (cnpj_basico, nome_socio, cnpj_cpf_socio, qualificacao_socio, data_entrada_sociedade)
      VALUES
        ('19197157', 'MARCIA APARECIDA QUEIROZ CAMPOS MARCELO CAVALCANTI', '***583846**', '49', '20131105'),
        ('09155925', 'CARLOS EDUARDO MOURAO', '***999111**', '49', '20071024')
    `);
  });

  afterEach(async () => {
    await adapter.close();
  });

  it('interpreta operadores especiais combinados via search-query-parser com e sem aspas', () => {
    const parsed = parseStructuredSearch(
      'socio:marcia aparecida email:@notorium.com.br uf:mg',
    );
    expect(parsed.hasSpecialOperators).toBe(true);
    expect(parsed.socios).toEqual(['marcia aparecida']);
    expect(parsed.emails).toEqual(['@notorium.com.br']);
    expect(parsed.ufs).toEqual(['MG']);
    expect(buildEmailFtsQuery('@notorium.com.br')).toBe('"notorium"*');
  });

  it('combina socio: e email:@notorium.com.br em interseção exata retornando matchedSocioName e matchedEmail', async () => {
    const res = await service.searchProspects({
      search: 'socio:marcia email:@notorium.com.br',
      page: 1,
      pageSize: 10,
    });

    expect(res.total).toBe(1);
    expect(res.items[0].cnpj).toBe('19197157000187');
    expect(res.items[0].matchedSocioName).toBe(
      'MARCIA APARECIDA QUEIROZ CAMPOS MARCELO CAVALCANTI',
    );
    expect(res.items[0].matchedEmail).toBe('marcia@notorium.com.br');
  });

  it('tolera erros de digitação (fuzzy Fuse.js) tanto no sufixo de e-mail quanto no nome do sócio', async () => {
    const fuzzyEmail = await service.searchProspects({
      search: 'email:@notoriun.com.br',
      page: 1,
      pageSize: 10,
    });
    expect(fuzzyEmail.total).toBe(1);
    expect(fuzzyEmail.items[0].cnpj).toBe('19197157000187');

    const fuzzyCombined = await service.searchProspects({
      search: 'socio:marcia aparecdia email:@notorium.com.br',
      page: 1,
      pageSize: 10,
    });
    expect(fuzzyCombined.total).toBe(1);
    expect(fuzzyCombined.items[0].cnpj).toBe('19197157000187');
  });

  it('cacheia consultas no QueryCacheService (lru-cache), deduplica in-flight e invalida após mutação', async () => {
    const spy = jest.spyOn(repo, 'searchCnpjs');

    const [first, second] = await Promise.all([
      service.searchProspects({ search: 'email:@notorium.com.br', page: 1, pageSize: 10 }),
      service.searchProspects({ search: 'email:@notorium.com.br', page: 1, pageSize: 10 }),
    ]);
    expect(first.total).toBe(1);
    expect(second.total).toBe(1);
    expect(spy).toHaveBeenCalledTimes(1);

    await service.searchProspects({ search: 'email:@notorium.com.br', page: 1, pageSize: 10 });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(cache.getStats().hits).toBeGreaterThanOrEqual(2);

    // Mutação invalida o cache de busca/detalhe automaticamente
    await service.logCall({
      cnpj: '19197157000187',
      outcome: 'interessado',
      contactedPerson: 'Marcia',
      notes: 'Teste invalidação cache',
    });

    const refreshed = await service.searchProspects({
      search: 'email:@notorium.com.br',
      page: 1,
      pageSize: 10,
    });
    expect(spy).toHaveBeenCalledTimes(2);
    expect(refreshed.items[0].callStatus).toBe('interessado');
  });

  it('executa leituras paralelas sem bloquear o event loop no Worker Thread Pool (Piscina)', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'notorium-pool-'));
    const dbFile = path.join(tmpDir, 'worker-test.sqlite');
    const fileAdapter = new SqliteDatabaseAdapter(dbFile);
    try {
      await fileAdapter.execute(
        `INSERT INTO rfb_cnaes (codigo, descricao) VALUES ('6319400', 'Portais')`,
      );
      expect(fileAdapter.getWorkerPoolStats().enabled).toBe(true);

      const results = await Promise.all([
        fileAdapter.queryOne<{ descricao: string }>(
          `SELECT descricao FROM rfb_cnaes WHERE codigo = ?`,
          ['6319400'],
        ),
        fileAdapter.queryOne<{ descricao: string }>(
          `SELECT descricao FROM rfb_cnaes WHERE codigo = ?`,
          ['6319400'],
        ),
        fileAdapter.ping(),
        fileAdapter.ping(),
      ]);

      expect(results[0]?.descricao).toBe('Portais');
      expect(results[1]?.descricao).toBe('Portais');
      expect(results[2]).toBe(true);
      expect(results[3]).toBe(true);
    } finally {
      await fileAdapter.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
