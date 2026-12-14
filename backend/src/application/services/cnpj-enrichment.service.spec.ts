import { BadGatewayException, BadRequestException } from '@nestjs/common';
import { CnpjEnrichmentService } from './cnpj-enrichment.service';
import {
  ExternalCnpjProviderPort,
  ExternalCnpjSnapshot,
} from '../../domain/ports/external-cnpj.port';
import { SqliteDatabaseAdapter } from '../../infrastructure/database/sqlite/sqlite-database.adapter';
import { SqlCnpjRepository } from '../../infrastructure/database/repositories/sql-cnpj.repository';
import { normalizeBrasilApiPayload } from '../../infrastructure/external/brasil-api-cnpj.provider';

const NOTORIUM_BRASIL_API_FIXTURE: Record<string, unknown> = {
  cnpj: '19197157000187',
  identificador_matriz_filial: 1,
  razao_social: 'NOTORIUM CERTIFICADORA E TECNOLOGIA DE INFORMACAO LTDA',
  nome_fantasia: 'NOTORIUM CERTIFICADORA',
  situacao_cadastral: 2,
  data_situacao_cadastral: '2013-11-05',
  motivo_situacao_cadastral: 0,
  descricao_motivo_situacao_cadastral: 'SEM MOTIVO',
  situacao_especial: '',
  data_situacao_especial: null,
  data_inicio_atividade: '2013-11-05',
  cnae_fiscal: 6319400,
  cnae_fiscal_descricao:
    'Portais, provedores de conteúdo e outros serviços de informação na internet',
  cnaes_secundarios: [
    {
      codigo: 6209100,
      descricao:
        'Suporte técnico, manutenção e outros serviços em tecnologia da informação',
    },
    {
      codigo: 6311900,
      descricao:
        'Tratamento de dados, provedores de serviços de aplicação e serviços de hospedagem na internet',
    },
    {
      codigo: 8219999,
      descricao:
        'Preparação de documentos e serviços especializados de apoio administrativo não especificados anteriormente',
    },
  ],
  codigo_natureza_juridica: 2062,
  natureza_juridica: 'Sociedade Empresária Limitada',
  codigo_porte: 3,
  porte: 'EMPRESA DE PEQUENO PORTE',
  capital_social: 30000,
  ente_federativo_responsavel: '',
  descricao_tipo_de_logradouro: 'AVENIDA',
  logradouro: 'DO CONTORNO',
  numero: '4480',
  complemento: 'SALA 1201 E 1202',
  bairro: 'FUNCIONARIOS',
  cep: '30110028',
  uf: 'MG',
  codigo_municipio: 4123,
  municipio: 'BELO HORIZONTE',
  ddd_telefone_1: '3125104040',
  ddd_telefone_2: '',
  email: null,
  opcao_pelo_simples: true,
  data_opcao_pelo_simples: '2014-01-01',
  data_exclusao_do_simples: null,
  opcao_pelo_mei: false,
  qsa: [
    {
      identificador_de_socio: 2,
      nome_socio: 'MARCIA APARECIDA QUEIROZ CAMPOS MARCELO CAVALCANTI',
      cnpj_cpf_do_socio: '***583846**',
      codigo_qualificacao_socio: 49,
      qualificacao_socio: 'Sócio-Administrador',
      data_entrada_sociedade: '2013-11-05',
      codigo_faixa_etaria: 6,
      cpf_representante_legal: '***000000**',
      nome_representante_legal: '',
      qualificacao_representante_legal: 'Não informada',
    },
  ],
};

describe('CnpjEnrichmentService', () => {
  let adapter: SqliteDatabaseAdapter;
  let repo: SqlCnpjRepository;

  beforeEach(() => {
    adapter = new SqliteDatabaseAdapter(':memory:');
    repo = new SqlCnpjRepository(adapter);
  });

  afterEach(async () => {
    await adapter.close();
  });

  it('normaliza payload BrasilAPI/MinhaReceita preservando Cartão CNPJ completo, 3 CNAEs secundários e QSA', () => {
    const snap = normalizeBrasilApiPayload(NOTORIUM_BRASIL_API_FIXTURE, '19197157000187');
    expect(snap.cnpj).toBe('19197157000187');
    expect(snap.razaoSocial).toBe('NOTORIUM CERTIFICADORA E TECNOLOGIA DE INFORMACAO LTDA');
    expect(snap.porteCodigo).toBe('03');
    expect(snap.naturezaJuridicaCodigo).toBe('2062');
    expect(snap.cnaePrincipal.codigo).toBe('6319400');
    expect(snap.cnaesSecundarios).toHaveLength(3);
    expect(snap.cnaesSecundarios.map((c) => c.codigo)).toEqual([
      '6209100',
      '6311900',
      '8219999',
    ]);
    expect(snap.ddd1).toBe('31');
    expect(snap.telefone1).toBe('25104040');
    expect(snap.socios).toHaveLength(1);
    expect(snap.socios[0].nomeSocio).toBe(
      'MARCIA APARECIDA QUEIROZ CAMPOS MARCELO CAVALCANTI',
    );
    expect(snap.socios[0].qualificacaoCodigo).toBe('49');
  });

  it('executa failover automático quando provedor primário falha e persiste Cartão CNPJ + CNAEs secundários + QSA', async () => {
    const baseSnap = normalizeBrasilApiPayload(NOTORIUM_BRASIL_API_FIXTURE, '19197157000187');
    const completeSnap: ExternalCnpjSnapshot = {
      ...baseSnap,
      email: 'marcia@notorium.com.br',
      situacaoEspecial: 'NORMAL',
      dataSituacaoEspecial: '20261101',
      enteFederativo: 'UNIAO',
    };

    const failingProvider: ExternalCnpjProviderPort = {
      providerName: 'brasilapi',
      fetchByCnpj: jest.fn().mockRejectedValue(new Error('HTTP 429 rate limit')),
    };
    const fallbackProvider: ExternalCnpjProviderPort = {
      providerName: 'minhareceita',
      fetchByCnpj: jest.fn().mockResolvedValue(completeSnap),
    };

    const service = new CnpjEnrichmentService(repo, [failingProvider, fallbackProvider]);
    const result = await service.enrichOrImportCnpj('19.197.157/0001-87');

    expect(result.provider).toBe('minhareceita');
    expect(result.detail.matrizFilialLabel).toBe('MATRIZ');
    expect(result.detail.naturezaJuridicaFormatada).toBe('206-2');
    expect(result.detail.cnaePrincipalFormatado).toBe('63.19-4-00');
    expect(result.detail.cnaesSecundarios).toHaveLength(3);
    expect(result.detail.cnaesSecundarios[0].codigoFormatado).toBe('62.09-1-00');
    expect(result.detail.cnaesSecundarios[0].descricao).toContain('Suporte técnico');
    expect(result.detail.email).toBe('marcia@notorium.com.br');
    expect(result.detail.situacaoEspecial).toBe('NORMAL');
    expect(result.detail.dataSituacaoEspecial).toBe('20261101');
    expect(result.detail.enteFederativo).toBe('UNIAO');
    expect(result.detail.externalEnrichedSource).toBe('minhareceita');
    expect(result.detail.socios).toHaveLength(1);
    expect(result.detail.socios[0].qualificacaoDescricao).toBe('Sócio-Administrador');
  });

  it('complementa automaticamente e-mail omitido pelo provedor primário usando o próximo provedor da cadeia', async () => {
    const primarySnap = normalizeBrasilApiPayload(NOTORIUM_BRASIL_API_FIXTURE, '19197157000187');
    expect(primarySnap.email).toBe('');

    const complementSnap: ExternalCnpjSnapshot = {
      ...primarySnap,
      email: 'marcia@notorium.com.br',
    };

    const provider1: ExternalCnpjProviderPort = {
      providerName: 'brasilapi',
      fetchByCnpj: jest.fn().mockResolvedValue(primarySnap),
    };
    const provider2: ExternalCnpjProviderPort = {
      providerName: 'cnpj_ws',
      fetchByCnpj: jest.fn().mockResolvedValue(complementSnap),
    };

    const service = new CnpjEnrichmentService(repo, [provider1, provider2]);
    const result = await service.enrichOrImportCnpj('19197157000187');

    expect(result.provider).toBe('brasilapi+cnpj_ws');
    expect(result.detail.email).toBe('marcia@notorium.com.br');
    expect(result.detail.hasEmail).toBe(true);
    expect(result.detail.cnaesSecundarios).toHaveLength(3);
    expect(result.detail.socios).toHaveLength(1);
  });

  it('rejeita CNPJ inválido com BadRequestException e lança BadGatewayException se todos os provedores falharem', async () => {
    const failing1: ExternalCnpjProviderPort = {
      providerName: 'brasilapi',
      fetchByCnpj: jest.fn().mockRejectedValue(new Error('timeout')),
    };
    const failing2: ExternalCnpjProviderPort = {
      providerName: 'cnpj_ws',
      fetchByCnpj: jest.fn().mockRejectedValue(new Error('HTTP 503')),
    };

    const service = new CnpjEnrichmentService(repo, [failing1, failing2]);

    await expect(service.enrichOrImportCnpj('12345')).rejects.toThrow(BadRequestException);
    await expect(service.enrichOrImportCnpj('19197157000187')).rejects.toThrow(
      BadGatewayException,
    );
  });
});
