import { classifyPresence, DigitalPresenceService, siteFromCompanyEmail } from './digital-presence.service';
import { DatabaseAdapterPort } from '../../../domain/ports/database.port';
import { DatabaseSync } from 'node:sqlite';

const company = { cnpj: '12345678000190', razao_social: 'Loja Aurora Ltda', nome_fantasia: 'Loja Aurora', uf: 'SP', cidade: 'Campinas' };

describe('DigitalPresenceService', () => {
  it('consulta somente empresas selecionadas e pula as desmarcadas', async () => {
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec('CREATE TABLE estabelecimentos (cnpj TEXT, cnpj_basico TEXT, nome_fantasia TEXT); CREATE TABLE empresas (cnpj_basico TEXT, razao_social TEXT)');
    const db = {
      query: async (sql: string, params: string[] = []) => sqlite.prepare(sql).all(...params),
      queryOne: async (sql: string, params: string[] = []) => sqlite.prepare(sql).get(...params) || null,
      execute: async (sql: string, params: Array<string | number> = []) => ({ changes: Number(sqlite.prepare(sql).run(...params).changes) }),
    } as unknown as DatabaseAdapterPort;
    const service = new DigitalPresenceService(db);
    const verify = jest.spyOn(service, 'verify').mockImplementation(async ids => ({
      results: [{ cnpj: (ids as string[])[0], status: 'NOT_FOUND', url: null, checkedAt: new Date().toISOString(), source: 'TEST' }], errors: [],
    }));
    try {
      await service.onModuleInit();
      const ids = Array.from({ length: 25 }, (_, index) => String(10000000000000 + index));
      await service.selectManyForContact(ids, true);
      expect((await service.getSelection()).unverified).toBe(25);
      const job = await service.createSelectedJob(false);
      await service.selectForContact(ids[0], false);
      await service.startJob(job.id);
      await (service as unknown as { runJobs(): Promise<void> }).runJobs();
      expect(await service.getJob(job.id)).toMatchObject({ status: 'completed', total: 25, done: 24, skipped: 1 });
      expect(verify).toHaveBeenCalledTimes(24);
      expect(verify).not.toHaveBeenCalledWith([ids[0]]);
      await expect(service.verifySelected([ids[0]])).rejects.toThrow();
    } finally { verify.mockRestore(); sqlite.close(); }
  });
  it('expõe os provedores e os lotes em segundo plano', () => {
    const previous = process.env.SEARXNG_URL;
    const previousKey = process.env.FIRECRAWL_API_KEY;
    try {
      process.env.SEARXNG_URL = 'http://127.0.0.1:8888';
      process.env.FIRECRAWL_API_KEY = 'test-key';
      const service = new DigitalPresenceService({} as DatabaseAdapterPort);
      expect(service.configuration()).toMatchObject({ provider: 'SEARXNG+FIRECRAWL', batchJobs: true });
      delete process.env.SEARXNG_URL;
      expect(service.configuration()).toMatchObject({ provider: 'FIRECRAWL', batchJobs: true });
    } finally {
      if (previous === undefined) delete process.env.SEARXNG_URL; else process.env.SEARXNG_URL = previous;
      if (previousKey === undefined) delete process.env.FIRECRAWL_API_KEY; else process.env.FIRECRAWL_API_KEY = previousKey;
    }
  });
  it('sugere o domínio do e-mail cadastral quando corresponde à marca', async () => {
    const anjoscont = { cnpj: '70597201000101', nome_fantasia: null, razao_social: 'ANJOSCONT ESCRITORIO INTELIGENTE LTDA', uf: 'PR', cidade: 'Curitiba', correio_eletronico: 'contato@anjoscont.com.br' };
    expect(siteFromCompanyEmail(anjoscont)).toBe('https://anjoscont.com.br/');
    expect(siteFromCompanyEmail({ ...anjoscont, correio_eletronico: 'contato@gmail.com' })).toBeNull();
    expect(siteFromCompanyEmail({ ...anjoscont, correio_eletronico: 'contato@aquicnpj.com' })).toBeNull();
    const execute = jest.fn().mockResolvedValue({ changes: 1 });
    const db = { execute, query: jest.fn().mockResolvedValue([]), queryOne: jest.fn().mockResolvedValue(anjoscont) } as unknown as DatabaseAdapterPort;
    const fetchMock = jest.spyOn(global, 'fetch').mockImplementation(async () => new Response(JSON.stringify({ success: true, data: { web: [] } })));
    try {
      const result = await new DigitalPresenceService(db).verify([anjoscont.cnpj]);
      expect(result.results[0]).toMatchObject({ status: 'SITE', url: 'https://anjoscont.com.br/', source: 'CADASTRAL_EMAIL', channels: { SITE: 'https://anjoscont.com.br/' } });
    } finally { fetchMock.mockRestore(); }
  });
  it('classifica resultados compatíveis e ignora diretórios e homônimos', () => {
    expect(classifyPresence(company, [
      { title: 'Loja Aurora Campinas', url: 'https://cnpj.biz/12345678000190' },
      { title: 'Loja Aurora Santos', url: 'https://aurora.example' },
    ]).status).toBe('NOT_FOUND');
    expect(classifyPresence(company, [
      { title: 'Loja Aurora Campinas', url: 'https://instagram.com/lojaaurora' },
      { title: 'Loja Aurora Campinas', url: 'https://lojaaurora.example' },
    ])).toEqual({ status: 'SITE', url: 'https://lojaaurora.example/' });
    expect(classifyPresence(company, [{ title: 'Loja Aurora Campinas', url: 'https://instagram.com/lojaaurora' }]).status).toBe('SOCIAL');
    expect(classifyPresence(company, [{ title: 'Loja Aurora Campinas', url: 'https://maps.google.com/maps/loja' }]).status).toBe('MAPS');
  });

  it('ignora páginas do AquiCNPJ mesmo quando o nome e o CNPJ correspondem', () => {
    expect(classifyPresence(company, [
      { title: 'Loja Aurora Campinas 12345678000190', url: 'https://aquicnpj.com/empresa/loja-aurora-12345678000190' },
      { title: 'Loja Aurora Campinas', url: 'https://www.aquicnpj.com/empresa/loja-aurora' },
    ])).toEqual({ status: 'NOT_FOUND', url: null });
    expect(classifyPresence(company, [
      { title: 'Loja Aurora Campinas', url: 'https://aquicnpj.com/empresa/loja-aurora' },
      { title: 'Loja Aurora Campinas', url: 'https://lojaaurora.example' },
    ]).status).toBe('SITE');
  });

  it('descarta diretórios conhecidos e páginas de cadastro de domínios novos', () => {
    expect(classifyPresence(company, [
      { title: 'Loja Aurora Campinas', url: 'https://b2bleads.com.br/empresa/loja-aurora-12345678000190' },
      { title: 'Loja Aurora Campinas', url: 'https://outroportal.example/empresa/loja-aurora-12345678000190' },
      { title: 'Dados cadastrais Loja Aurora Campinas', url: 'https://cadastros.example/ficha/12345678000190' },
    ])).toEqual({ status: 'NOT_FOUND', url: null });
    expect(classifyPresence(company, [
      { title: 'Loja Aurora Campinas', url: 'https://outroportal.example/empresa/loja-aurora-12345678000190' },
      { title: 'Loja Aurora Campinas', url: 'https://lojaaurora.example/contato' },
    ])).toEqual({ status: 'SITE', url: 'https://lojaaurora.example/contato' });
  });

  it('descarta qualquer URL com CNPJ, inclusive fora de diretórios conhecidos', () => {
    expect(classifyPresence(company, [
      { title: 'Loja Aurora Campinas', url: 'https://empresaqui.com.br/detalhes-de-empresas/12345678000190-LOJA-AURORA' },
      { title: 'Loja Aurora Campinas', url: 'https://portal.example/?cnpj=12.345.678%2F0001-90' },
      { title: 'Loja Aurora Campinas', url: 'https://portal.example/12345678000190' },
    ])).toEqual({ status: 'NOT_FOUND', url: null });
    expect(classifyPresence(company, [
      { title: 'Loja Aurora Campinas', url: 'https://portal.example/12345678000190' },
      { title: 'Loja Aurora Campinas', url: 'https://lojaaurora.example/' },
    ])).toEqual({ status: 'SITE', url: 'https://lojaaurora.example/' });
  });

  it('descarta listas de empresas sem CNPJ na URL', () => {
    expect(classifyPresence(company, [
      { title: 'Loja Aurora Campinas', url: 'https://captario.com.br/novas-empresas/sp' },
      { title: 'Loja Aurora Campinas', url: 'https://outroportal.example/novas-empresas/sp' },
      { title: 'Loja Aurora Campinas', url: 'https://outroportal.example/lista-de-empresas/sp' },
      { title: 'Loja Aurora Campinas', url: 'https://pesquisaempresas.com.br/listas-de-empresas/setor/construcao' },
      { title: 'Loja Aurora Campinas', url: 'https://outroportal.example/listas-de-empresas/setor/construcao' },
    ])).toEqual({ status: 'NOT_FOUND', url: null });
  });

  it('exige correspondência no domínio principal para aceitar um site', () => {
    expect(classifyPresence(company, [
      { title: 'Loja Aurora Campinas', url: 'https://portal.example/loja-aurora' },
      { title: 'Loja Aurora Campinas', url: 'https://lojaaurora.portal.example/' },
    ])).toEqual({ status: 'NOT_FOUND', url: null });
    expect(classifyPresence(company, [
      { title: 'Loja Aurora Campinas', url: 'https://portal.example/loja-aurora' },
      { title: 'Loja Aurora Campinas', url: 'https://www.loja-aurora.com.br/contato' },
    ])).toEqual({ status: 'SITE', url: 'https://www.loja-aurora.com.br/contato' });
  });

  it('aceita a marca no domínio mesmo quando a razão social é maior', () => {
    const anjoscont = { cnpj: '70597201000101', nome_fantasia: null, razao_social: 'ANJOSCONT ESCRITORIO INTELIGENTE LTDA', uf: 'PR', cidade: 'Curitiba' };
    expect(classifyPresence(anjoscont, [
      { title: 'Anjoscont Escritório Inteligente', url: 'https://pesquisaempresas.com.br/listas-de-empresas/' },
      { title: 'Anjoscont | Escritório Contábil', url: 'https://anjoscont.com.br/' },
    ])).toEqual({ status: 'SITE', url: 'https://anjoscont.com.br/' });
    expect(classifyPresence(anjoscont, [
      { title: 'Anjoscont', url: 'https://portal.example/anjoscont' },
      { title: 'Anjoscont', url: 'https://anjoscont.com.br/empresa/70597201000101' },
    ]).status).toBe('NOT_FOUND');
  });

  it('mantém site, Instagram e Maps independentes', () => {
    const { classifyChannels } = require('./digital-presence.service') as typeof import('./digital-presence.service');
    expect(classifyChannels(company, [
      { title: 'Loja Aurora Campinas', url: 'https://lojaaurora.example/' },
      { title: 'Loja Aurora', url: 'https://instagram.com/lojaaurora' },
      { title: 'Loja Aurora Campinas', url: 'https://www.google.com.br/maps/place/loja-aurora' },
    ])).toEqual({ SITE: 'https://lojaaurora.example/', INSTAGRAM: 'https://instagram.com/lojaaurora', MAPS: 'https://www.google.com.br/maps/place/loja-aurora' });
  });

  it('reabre verificações automáticas antigas de diretórios sem apagar registros manuais', async () => {
    const execute = jest.fn().mockResolvedValue({ changes: 1 });
    const query = jest.fn().mockResolvedValue([
      { cnpj: company.cnpj, url: 'https://outroportal.example/empresa/loja-aurora-12345678000190', nome_fantasia: 'Loja Aurora', razao_social: 'Loja Aurora Ltda' },
      { cnpj: '98765432000100', url: 'https://lojaaurora.example/', nome_fantasia: 'Loja Aurora', razao_social: 'Loja Aurora Ltda' },
    ]);
    await new DigitalPresenceService({ execute, query } as unknown as DatabaseAdapterPort).onModuleInit();
      expect(execute).toHaveBeenCalledWith(expect.stringContaining("source IN ('FIRECRAWL', 'FIRECRAWL_V2', 'FIRECRAWL_V3', 'FIRECRAWL_V4', 'SEARXNG', 'CADASTRAL_EMAIL')"), [company.cnpj]);
  });

  it('valida a edição manual e permite limpar o registro', async () => {
    const execute = jest.fn().mockResolvedValue({ changes: 1 });
    const service = new DigitalPresenceService({ execute } as unknown as DatabaseAdapterPort);
    await expect(service.setManual('abc', { status: 'SITE' })).rejects.toThrow();
    await expect(service.setManual(company.cnpj, { status: 'SITE', url: 'file:///tmp/a' })).rejects.toThrow();
    await expect(service.setManual(company.cnpj, { status: 'SITE', url: 'https://example.com' }))
      .resolves.toMatchObject({ status: 'SITE', source: 'MANUAL' });
    await expect(service.setManual(company.cnpj, { status: 'UNVERIFIED' })).resolves.toBeNull();
    expect(execute).toHaveBeenCalledTimes(4);
  });

  it('salva vários canais manuais sem substituir um pelo outro', async () => {
    const execute = jest.fn().mockResolvedValue({ changes: 1 });
    const service = new DigitalPresenceService({ execute } as unknown as DatabaseAdapterPort);
    const result = await service.setManual(company.cnpj, { channels: {
      SITE: 'https://lojaaurora.example/', INSTAGRAM: 'https://instagram.com/lojaaurora', MAPS: 'https://maps.google.com/maps/loja',
    } });
    expect(result).toMatchObject({ status: 'SITE', channels: { SITE: 'https://lojaaurora.example/', INSTAGRAM: 'https://instagram.com/lojaaurora', MAPS: 'https://maps.google.com/maps/loja' } });
    expect(execute).toHaveBeenCalledTimes(5);
  });

  it('usa Firecrawl como fallback quando SearXNG não está configurado', async () => {
    const previousLocal = process.env.SEARXNG_URL;
    const previousKey = process.env.FIRECRAWL_API_KEY;
    delete process.env.SEARXNG_URL;
    process.env.FIRECRAWL_API_KEY = 'test-key';
    const execute = jest.fn().mockResolvedValue({ changes: 1 });
    const db = { execute, query: jest.fn().mockResolvedValue([]), queryOne: jest.fn().mockResolvedValue(company) } as unknown as DatabaseAdapterPort;
    const fetchMock = jest.spyOn(global, 'fetch').mockImplementation(async url => String(url).includes('credit-usage')
      ? new Response(JSON.stringify({ success: true, data: { remainingCredits: 20 } }))
      : new Response(JSON.stringify({
      success: true, data: { web: [{ title: 'Loja Aurora Campinas', url: 'https://lojaaurora.example' }] },
    }), { status: 200 }));
    try {
      const result = await new DigitalPresenceService(db).verify([company.cnpj]);
      expect(result.results[0]).toMatchObject({ status: 'SITE', source: 'FIRECRAWL_V4' });
      expect(result.errors).toHaveLength(0);
      expect(fetchMock).toHaveBeenCalledWith('https://api.firecrawl.dev/v2/search', expect.objectContaining({ method: 'POST' }));
      expect(execute).toHaveBeenCalledTimes(2);
    } finally {
      fetchMock.mockRestore();
      if (previousLocal === undefined) delete process.env.SEARXNG_URL; else process.env.SEARXNG_URL = previousLocal;
      if (previousKey === undefined) delete process.env.FIRECRAWL_API_KEY; else process.env.FIRECRAWL_API_KEY = previousKey;
    }
  });

  it('consulta o SearXNG local sem usar créditos da Firecrawl', async () => {
    const previous = process.env.SEARXNG_URL;
    const previousKey = process.env.FIRECRAWL_API_KEY;
    process.env.SEARXNG_URL = 'http://127.0.0.1:8888';
    process.env.FIRECRAWL_API_KEY = 'test-key';
    const execute = jest.fn().mockResolvedValue({ changes: 1 });
    const db = { execute, query: jest.fn().mockResolvedValue([]), queryOne: jest.fn().mockResolvedValue(company) } as unknown as DatabaseAdapterPort;
    const fetchMock = jest.spyOn(global, 'fetch').mockImplementation(async () => new Response(JSON.stringify({
      results: [{ title: 'Loja Aurora Campinas', url: 'https://lojaaurora.example/', content: '' }],
    })));
    try {
      const result = await new DigitalPresenceService(db).verify([company.cnpj]);
      expect(result.results[0]).toMatchObject({ status: 'SITE', source: 'SEARXNG' });
      expect(fetchMock).toHaveBeenCalledTimes(4);
      expect(result.errors).toHaveLength(0);
      expect(fetchMock.mock.calls.every(([url]) => String(url).includes('127.0.0.1'))).toBe(true);
      expect(fetchMock).toHaveBeenCalledWith('http://127.0.0.1:8888/search', expect.objectContaining({ method: 'POST' }));
    } finally {
      fetchMock.mockRestore();
      if (previous === undefined) delete process.env.SEARXNG_URL; else process.env.SEARXNG_URL = previous;
      if (previousKey === undefined) delete process.env.FIRECRAWL_API_KEY; else process.env.FIRECRAWL_API_KEY = previousKey;
    }
  });

  it('usa Firecrawl apenas quando não há correspondência local', async () => {
    const previousLocal = process.env.SEARXNG_URL;
    const previousKey = process.env.FIRECRAWL_API_KEY;
    process.env.SEARXNG_URL = 'http://127.0.0.1:8888';
    process.env.FIRECRAWL_API_KEY = 'test-key';
    const db = { execute: jest.fn().mockResolvedValue({ changes: 1 }), query: jest.fn().mockResolvedValue([]), queryOne: jest.fn().mockResolvedValue(company) } as unknown as DatabaseAdapterPort;
    const fetchMock = jest.spyOn(global, 'fetch').mockImplementation(async (url, options) => {
      const address = String(url);
      if (address.includes('credit-usage')) return new Response(JSON.stringify({ success: true, data: { remainingCredits: 20 } }));
      if (address.includes('127.0.0.1')) return new Response(JSON.stringify({ results: [] }));
      const web = [{ title: 'Loja Aurora Campinas', url: 'https://lojaaurora.example/' },
        { title: 'Loja Aurora', url: 'https://instagram.com/lojaaurora' },
        { title: 'Loja Aurora Campinas', url: 'https://google.com/maps/place/loja-aurora' }];
      return new Response(JSON.stringify({ success: true, data: { web } }));
    });
    try {
      const result = await new DigitalPresenceService(db).verify([company.cnpj]);
      expect(result.results[0].channels).toEqual({ SITE: 'https://lojaaurora.example/', INSTAGRAM: 'https://instagram.com/lojaaurora', MAPS: 'https://google.com/maps/place/loja-aurora' });
      expect(result.errors).toHaveLength(0);
      expect(fetchMock.mock.calls.some(([url]) => String(url).includes('credit-usage'))).toBe(true);
    } finally {
      fetchMock.mockRestore();
      if (previousLocal === undefined) delete process.env.SEARXNG_URL; else process.env.SEARXNG_URL = previousLocal;
      if (previousKey === undefined) delete process.env.FIRECRAWL_API_KEY; else process.env.FIRECRAWL_API_KEY = previousKey;
    }
  });

  it('não grava ausência de site quando a busca sem chave é bloqueada', async () => {
    const execute = jest.fn();
    const db = { execute, query: jest.fn().mockResolvedValue([]), queryOne: jest.fn().mockResolvedValue(company) } as unknown as DatabaseAdapterPort;
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      success: false, error: 'IP looks like a VPN or proxy, sign up for an API key',
    }), { status: 200 }));
    try {
      const result = await new DigitalPresenceService(db).verify([company.cnpj]);
      expect(result.results).toHaveLength(0);
      expect(result.errors[0].message).toContain('indisponível');
      expect(execute).not.toHaveBeenCalled();
    } finally { fetchMock.mockRestore(); }
  });

  it('reconhece domínio curto com cidade compatível e rejeita homônimo de outra cidade', () => {
    const company = { cnpj: '70597201000101', razao_social: 'ANJOSCONT ESCRITORIO INTELIGENTE LTDA',
      nome_fantasia: null, uf: 'PR', cidade: 'Curitiba' };
    expect(classifyPresence(company, [{ title: 'Anjoscont Curitiba', url: 'https://anjoscont.com.br/' }]).status).toBe('SITE');
    expect(classifyPresence({ ...company, razao_social: 'LOJA AURORA LTDA' },
      [{ title: 'Aurora Santos', url: 'https://aurora.example/' }]).status).toBe('NOT_FOUND');
  });

  it('não associa domínio genérico à empresa Software Alchemist', () => {
    const company = { cnpj: '12345678000190', razao_social: 'SOFTWARE ALCHEMIST LTDA',
      nome_fantasia: 'SOFTWARE ALCHEMIST', uf: 'SP', cidade: 'Campinas',
      correio_eletronico: 'contato@software.com.br' };
    expect(siteFromCompanyEmail(company)).toBeNull();
    expect(classifyPresence(company, [
      { title: 'Software Alchemist Campinas', url: 'https://software.com.br/' },
    ]).status).toBe('NOT_FOUND');
    expect(classifyPresence(company, [
      { title: 'Software Alchemist', url: 'https://alchemist.com.br/' },
    ]).status).toBe('SITE');
  });

  it('retorna a rede social sem esperar o fallback do site', async () => {
    const local = process.env.SEARXNG_URL;
    const key = process.env.FIRECRAWL_API_KEY;
    process.env.SEARXNG_URL = 'http://127.0.0.1:8888';
    process.env.FIRECRAWL_API_KEY = 'test-key';
    let release!: () => void;
    const wait = new Promise<void>(resolve => { release = resolve; });
    const db = { execute: jest.fn().mockResolvedValue({ changes: 1 }), query: jest.fn().mockResolvedValue([]),
      queryOne: jest.fn().mockResolvedValue(company) } as unknown as DatabaseAdapterPort;
    const fetchMock = jest.spyOn(global, 'fetch').mockImplementation(async url => {
      if (String(url).includes('127.0.0.1')) return new Response(JSON.stringify({
        results: [{ title: 'Loja Aurora Campinas', url: 'https://instagram.com/lojaaurora' }],
      }));
      if (String(url).includes('credit-usage')) return new Response(JSON.stringify({ success: true, data: { remainingCredits: 20 } }));
      await wait;
      return new Response(JSON.stringify({ success: true, data: { web: [
        { title: 'Loja Aurora Campinas', url: 'https://lojaaurora.example/' },
      ] } }));
    });
    try {
      const service = new DigitalPresenceService(db);
      const result = await service.verify([company.cnpj], 'fast');
      expect(result.results[0].status).toBe('SOCIAL');
      const pending = await service.get([company.cnpj]);
      expect(pending.pendingCnpjs).toEqual([company.cnpj]);
      release();
      for (let i = 0; i < 10 && (await service.get([company.cnpj])).pendingCnpjs.length; i++) {
        await new Promise(resolve => setImmediate(resolve));
      }
      expect((await service.get([company.cnpj])).pendingCnpjs).toEqual([]);
    } finally {
      release();
      fetchMock.mockRestore();
      if (local === undefined) delete process.env.SEARXNG_URL; else process.env.SEARXNG_URL = local;
      if (key === undefined) delete process.env.FIRECRAWL_API_KEY; else process.env.FIRECRAWL_API_KEY = key;
    }
  });
});
