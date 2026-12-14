import {
  ExternalCnpjProviderPort,
  ExternalCnpjSnapshot,
  ExternalSocioSnapshot,
} from '../../domain/ports/external-cnpj.port';

function cleanDate(raw?: string | null): string {
  if (!raw) return '';
  const digits = String(raw).replace(/\D/g, '');
  return digits.length === 8 ? digits : '';
}

function mapSituacaoLabelToCode(label: string): string {
  const upper = label.toUpperCase();
  if (upper.includes('ATIVA')) return '02';
  if (upper.includes('SUSPENSA')) return '03';
  if (upper.includes('INAPTA')) return '04';
  if (upper.includes('BAIXADA')) return '08';
  return '01';
}

/**
 * Provedor público CNPJ.ws (`https://publica.cnpj.ws/cnpj/:cnpj`).
 *
 * Implementação:
 * - Atua como 3º nível de failover na cadeia multi-provedor (Chain of Responsibility).
 * - Normaliza a estrutura aninhada (`estabelecimento`, `porte`, `natureza_juridica`, `socios`, `simples`).
 */
export class PublicaCnpjWsProvider implements ExternalCnpjProviderPort {
  readonly providerName = 'cnpj_ws';

  async fetchByCnpj(cnpj: string): Promise<ExternalCnpjSnapshot> {
    const clean = cnpj.replace(/\D/g, '');
    const res = await fetch(`https://publica.cnpj.ws/cnpj/${clean}`, {
      headers: { Accept: 'application/json', 'User-Agent': 'NotoriumCnpjIntelligence/1.0' },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      throw new Error(`CNPJ.ws retornou HTTP ${res.status} para ${clean}`);
    }
    const data = (await res.json()) as Record<string, any>;
    const est = data.estabelecimento || {};
    const principal = est.atividade_principal || {};
    const secList = Array.isArray(est.atividades_secundarias) ? est.atividades_secundarias : [];
    const sociosList = Array.isArray(data.socios) ? data.socios : [];

    const socios: ExternalSocioSnapshot[] = sociosList
      .map((s: Record<string, any>) => ({
        identificadorSocio: s.tipo === 'Pessoa Jurídica' ? '1' : '2',
        nomeSocio: String(s.nome || '').trim(),
        cnpjCpfSocio: String(s.cpf_cnpj_socio || '').trim(),
        qualificacaoCodigo: String(s.qualificacao_socio?.id ?? '').padStart(2, '0'),
        qualificacaoDescricao: String(s.qualificacao_socio?.descricao || '').trim(),
        dataEntradaSociedade: cleanDate(s.data_entrada),
        faixaEtaria: String(s.faixa_etaria || ''),
        representanteLegal: String(s.cpf_representante_legal || '').trim(),
        nomeRepresentante: String(s.nome_representante || '').trim(),
        qualificacaoRepresentante: String(s.qualificacao_representante?.descricao || '').trim(),
      }))
      .filter((s) => s.nomeSocio.length > 0);

    return {
      cnpj: clean,
      identificadorMatrizFilial: est.tipo === 'Filial' ? '2' : '1',
      razaoSocial: String(data.razao_social || '').trim(),
      nomeFantasia: String(est.nome_fantasia || '').trim(),
      porteCodigo: String(data.porte?.id || '05').padStart(2, '0'),
      capitalSocial: Number(String(data.capital_social || '0').replace(',', '.')) || 0,
      naturezaJuridicaCodigo: String(data.natureza_juridica?.id || '').replace(/\D/g, '').padStart(4, '0'),
      naturezaJuridicaDescricao: String(data.natureza_juridica?.descricao || '').trim(),
      enteFederativo: String(data.responsavel_federativo || '').trim(),
      situacaoCadastral: mapSituacaoLabelToCode(String(est.situacao_cadastral || 'Ativa')),
      dataSituacaoCadastral: cleanDate(est.data_situacao_cadastral),
      motivoSituacaoCodigo: String(est.motivo_situacao_cadastral?.id || '').padStart(2, '0'),
      motivoSituacaoDescricao: String(est.motivo_situacao_cadastral?.descricao || '').trim(),
      situacaoEspecial: String(est.situacao_especial || '').trim(),
      dataSituacaoEspecial: cleanDate(est.data_situacao_especial),
      dataInicioAtividade: cleanDate(est.data_inicio_atividade),
      cnaePrincipal: {
        codigo: String(principal.id || '').replace(/\D/g, '').padStart(7, '0'),
        descricao: String(principal.descricao || '').trim(),
      },
      cnaesSecundarios: secList
        .map((c: Record<string, any>) => ({
          codigo: String(c.id || '').replace(/\D/g, '').padStart(7, '0'),
          descricao: String(c.descricao || '').trim(),
        }))
        .filter((c: { codigo: string; descricao: string }) => c.codigo && c.codigo !== '0000000'),
      tipoLogradouro: String(est.tipo_logradouro || '').trim(),
      logradouro: String(est.logradouro || '').trim(),
      numero: String(est.numero || '').trim(),
      complemento: String(est.complemento || '').trim(),
      bairro: String(est.bairro || '').trim(),
      cep: String(est.cep || '').replace(/\D/g, ''),
      uf: String(est.estado?.sigla || '').trim().toUpperCase(),
      municipioCodigo: String(est.cidade?.id || '').replace(/\D/g, ''),
      municipioNome: String(est.cidade?.nome || '').trim(),
      ddd1: String(est.ddd1 || '').replace(/\D/g, ''),
      telefone1: String(est.telefone1 || '').replace(/\D/g, ''),
      ddd2: String(est.ddd2 || '').replace(/\D/g, ''),
      telefone2: String(est.telefone2 || '').replace(/\D/g, ''),
      email: String(est.email || '').trim().toLowerCase(),
      opcaoSimples: data.simples?.simples === 'Sim' ? 'S' : 'N',
      dataOpcaoSimples: cleanDate(data.simples?.data_opcao_simples),
      dataExclusaoSimples: cleanDate(data.simples?.data_exclusao_simples),
      opcaoMei: data.simples?.mei === 'Sim' ? 'S' : 'N',
      socios,
    };
  }
}
