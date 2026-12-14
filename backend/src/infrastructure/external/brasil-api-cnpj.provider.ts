import {
  ExternalCnpjProviderPort,
  ExternalCnpjSnapshot,
  ExternalSocioSnapshot,
} from '../../domain/ports/external-cnpj.port';

function cleanDateToRfb(raw?: string | null): string {
  if (!raw) return '';
  const digits = String(raw).replace(/\D/g, '');
  if (digits.length === 8) return digits;
  return '';
}

function splitDddPhone(raw?: string | null): { ddd: string; tel: string } {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length >= 10) {
    return { ddd: digits.slice(0, 2), tel: digits.slice(2) };
  }
  return { ddd: '', tel: digits };
}

function padCode(val: unknown, length: number): string {
  const digits = String(val ?? '').replace(/\D/g, '');
  if (!digits) return '';
  return digits.padStart(length, '0').slice(0, length);
}

/**
 * Normaliza o payload padrão BrasilAPI / MinhaReceita (ambos seguem o mesmo schema RFB)
 * para `ExternalCnpjSnapshot` completo com Cartão CNPJ, CNAEs secundários e QSA.
 */
export function normalizeBrasilApiPayload(
  raw: Record<string, unknown>,
  fallbackCnpj: string,
): ExternalCnpjSnapshot {
  const cnpj = String(raw.cnpj || fallbackCnpj).replace(/\D/g, '').padStart(14, '0');
  const p1 = splitDddPhone(raw.ddd_telefone_1 as string | undefined);
  const p2 = splitDddPhone(raw.ddd_telefone_2 as string | undefined);

  const rawSec = Array.isArray(raw.cnaes_secundarios) ? raw.cnaes_secundarios : [];
  const cnaesSecundarios = rawSec
    .map((item: Record<string, unknown>) => ({
      codigo: padCode(item.codigo, 7),
      descricao: String(item.descricao || '').trim(),
    }))
    .filter((c) => c.codigo && c.codigo !== '0000000');

  const rawQsa = Array.isArray(raw.qsa) ? raw.qsa : [];
  const socios: ExternalSocioSnapshot[] = rawQsa
    .map((s: Record<string, unknown>) => ({
      identificadorSocio: String(s.identificador_de_socio ?? '2'),
      nomeSocio: String(s.nome_socio || '').trim(),
      cnpjCpfSocio: String(s.cnpj_cpf_do_socio || '').trim(),
      qualificacaoCodigo: padCode(s.codigo_qualificacao_socio, 2),
      qualificacaoDescricao: String(s.qualificacao_socio || '').trim(),
      dataEntradaSociedade: cleanDateToRfb(s.data_entrada_sociedade as string | undefined),
      faixaEtaria: String(s.codigo_faixa_etaria ?? s.faixa_etaria ?? ''),
      representanteLegal: String(s.cpf_representante_legal || '').trim(),
      nomeRepresentante: String(s.nome_representante_legal || '').trim(),
      qualificacaoRepresentante: String(s.qualificacao_representante_legal || '').trim(),
    }))
    .filter((s) => s.nomeSocio.length > 0);

  const situacaoCode = padCode(raw.situacao_cadastral, 2) || '02';
  const porteCode = padCode(raw.codigo_porte, 2) || (String(raw.porte || '').includes('PEQUENO') ? '03' : String(raw.porte || '').includes('MICRO') ? '01' : '05');

  return {
    cnpj,
    identificadorMatrizFilial: String(raw.identificador_matriz_filial ?? '1'),
    razaoSocial: String(raw.razao_social || '').trim(),
    nomeFantasia: String(raw.nome_fantasia || '').trim(),
    porteCodigo: porteCode,
    capitalSocial: Number(raw.capital_social ?? 0) || 0,
    naturezaJuridicaCodigo: padCode(raw.codigo_natureza_juridica, 4),
    naturezaJuridicaDescricao: String(raw.natureza_juridica || '').trim(),
    enteFederativo: String(raw.ente_federativo_responsavel || '').trim(),
    situacaoCadastral: situacaoCode,
    dataSituacaoCadastral: cleanDateToRfb(raw.data_situacao_cadastral as string | undefined),
    motivoSituacaoCodigo: padCode(raw.motivo_situacao_cadastral, 2),
    motivoSituacaoDescricao: String(raw.descricao_motivo_situacao_cadastral || '').trim(),
    situacaoEspecial: String(raw.situacao_especial || '').trim(),
    dataSituacaoEspecial: cleanDateToRfb(raw.data_situacao_especial as string | undefined),
    dataInicioAtividade: cleanDateToRfb(raw.data_inicio_atividade as string | undefined),
    cnaePrincipal: {
      codigo: padCode(raw.cnae_fiscal, 7),
      descricao: String(raw.cnae_fiscal_descricao || '').trim(),
    },
    cnaesSecundarios,
    tipoLogradouro: String(raw.descricao_tipo_de_logradouro || '').trim(),
    logradouro: String(raw.logradouro || '').trim(),
    numero: String(raw.numero || '').trim(),
    complemento: String(raw.complemento || '').trim(),
    bairro: String(raw.bairro || '').trim(),
    cep: String(raw.cep || '').replace(/\D/g, ''),
    uf: String(raw.uf || '').trim().toUpperCase(),
    municipioCodigo: padCode(raw.codigo_municipio, 4),
    municipioNome: String(raw.municipio || '').trim(),
    ddd1: p1.ddd,
    telefone1: p1.tel,
    ddd2: p2.ddd,
    telefone2: p2.tel,
    email: String(raw.email || '').trim().toLowerCase(),
    opcaoSimples: raw.opcao_pelo_simples === true ? 'S' : 'N',
    dataOpcaoSimples: cleanDateToRfb(raw.data_opcao_pelo_simples as string | undefined),
    dataExclusaoSimples: cleanDateToRfb(raw.data_exclusao_do_simples as string | undefined),
    opcaoMei: raw.opcao_pelo_mei === true ? 'S' : 'N',
    socios,
  };
}

/**
 * Provedor público BrasilAPI (`https://brasilapi.com.br/api/cnpj/v1/:cnpj`).
 *
 * Implementação:
 * - Usa `fetch` nativo do Node.js com `AbortSignal.timeout(10000)` sem necessidade de CAPTCHA ou API key.
 * - Retorna Cartão CNPJ completo, atividades secundárias e QSA oficial da RFB.
 * - Falha lançando Error em status HTTP != 200 (ex: 404 ou 429) para ativar failover automático.
 */
export class BrasilApiCnpjProvider implements ExternalCnpjProviderPort {
  readonly providerName = 'brasilapi';

  async fetchByCnpj(cnpj: string): Promise<ExternalCnpjSnapshot> {
    const clean = cnpj.replace(/\D/g, '');
    const res = await fetch(`https://brasilapi.com.br/api/cnpj/v1/${clean}`, {
      headers: { Accept: 'application/json', 'User-Agent': 'NotoriumCnpjIntelligence/1.0' },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      throw new Error(`BrasilAPI retornou HTTP ${res.status} para ${clean}`);
    }
    const payload = (await res.json()) as Record<string, unknown>;
    return normalizeBrasilApiPayload(payload, clean);
  }
}
