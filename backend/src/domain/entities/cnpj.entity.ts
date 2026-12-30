export type CallStatus =
  | 'nao_contatado'
  | 'tentativa'
  | 'contato_contador'
  | 'interessado'
  | 'callback'
  | 'descartado'
  | 'convertido';

export type CallOutcome =
  | 'nao_atendeu'
  | 'caixa_postal'
  | 'contato_contador'
  | 'contato_socio'
  | 'interessado'
  | 'callback'
  | 'descartado'
  | 'convertido';

export type ProspectPreset =
  | 'ready_to_call'
  | 'nearing_1y'
  | 'under_1y'
  | 'brand_new_90d'
  | 'anniversary_window'
  | 'with_accountant'
  | 'non_mei_active'
  | 'high_capital'
  | 'simples_nacional'
  | 'non_simples'
  | 'recent_openings'
  | 'callbacks';

export type LifecycleStage =
  | 'brand_new_90d'
  | 'nearing_1y'
  | 'under_1y'
  | 'anniversary_window'
  | 'mature';

export type EnrichmentStatus =
  | 'enriquecido_manual'
  | 'detectado_rfb'
  | 'nao_enriquecido';

export interface SecondaryCnae {
  codigo: string;
  codigoFormatado: string;
  descricao: string;
}

export interface AccountantSummary {
  id: number;
  nome: string;
  escritorio: string;
  crc: string;
  telefone: string;
  whatsapp: string;
  email: string;
  origem: string;
  confianca: number;
  observacoes: string;
}

export interface CnpjListItem {
  cnpj: string;
  cnpjBasico: string;
  razaoSocial: string;
  nomeFantasia: string;
  situacaoCadastral: string;
  situacaoLabel: string;
  dataInicioAtividade: string;
  ageMonths: number | null;
  lifecycleStage: LifecycleStage;
  salesTriggerLabel: string;
  cnaePrincipal: string;
  cnaeDescricao: string;
  uf: string;
  municipio: string;
  bairro: string;
  cep: string;
  capitalSocial: number;
  porteEmpresa: string;
  porteLabel: string;
  opcaoSimples: string;
  opcaoMei: string;
  telefonePrincipal: string;
  telefoneSecundario: string;
  email: string;
  hasPhone: boolean;
  hasEmail: boolean;
  callStatus: CallStatus;
  callPriorityScore: number;
  enrichmentStatus: EnrichmentStatus;
  lastCalledAt: string | null;
  nextCallbackAt: string | null;
  accountant: AccountantSummary | null;
  matchedSocioName?: string | null;
  matchedEmail?: string | null;
}

export interface SocioRecord {
  id: number;
  identificadorSocio: string;
  nomeSocio: string;
  cnpjCpfSocio: string;
  qualificacaoCodigo: string;
  qualificacaoDescricao: string;
  dataEntradaSociedade: string;
  faixaEtaria: string;
  representanteLegal: string;
  nomeRepresentante: string;
  qualificacaoRepresentante: string;
}

export interface CallLogRecord {
  id: number;
  cnpj: string;
  accountantId: number | null;
  outcome: CallOutcome;
  contactedPerson: string;
  phoneUsed: string;
  notes: string;
  nextCallbackAt: string | null;
  createdBy: string;
  createdAt: string;
}

export interface CnpjDetail extends CnpjListItem {
  identificadorMatrizFilial: string;
  matrizFilialLabel: string;
  dataSituacaoCadastral: string;
  enteFederativo: string;
  situacaoEspecial: string;
  dataSituacaoEspecial: string;
  naturezaJuridicaCodigo: string;
  naturezaJuridicaFormatada: string;
  naturezaJuridicaDescricao: string;
  motivoSituacaoDescricao: string;
  cnaePrincipalFormatado: string;
  cnaeSecundaria: string;
  cnaesSecundarios: SecondaryCnae[];
  externalEnrichedAt: string | null;
  externalEnrichedSource: string | null;
  endereco: {
    tipoLogradouro: string;
    logradouro: string;
    numero: string;
    complemento: string;
    bairro: string;
    cep: string;
    municipio: string;
    uf: string;
  };
  socios: SocioRecord[];
  accountants: AccountantSummary[];
  callLogs: CallLogRecord[];
}

export interface CnpjSearchFilter {
  presence?: 'SITE' | 'SOCIAL' | 'MAPS' | 'NOT_FOUND' | 'UNVERIFIED';
  quickBrowse?: boolean;
  search?: string;
  preset?: ProspectPreset;
  uf?: string;
  municipioCodigo?: string;
  bairro?: string;
  cepPrefix?: string;
  cnae?: string;
  situacao?: string;
  porte?: string;
  simples?: 'S' | 'N';
  mei?: 'S' | 'N';
  excludeMei?: boolean;
  matrizOnly?: boolean;
  minCapital?: number;
  maxCapital?: number;
  hasPhone?: boolean;
  hasEmail?: boolean;
  hasAccountant?: boolean;
  accountantId?: number;
  enrichmentStatus?: EnrichmentStatus;
  callStatus?: CallStatus;
  openedAfter?: string;
  openedBefore?: string;
  sortBy?: 'priority' | 'capital' | 'opened' | 'razao';
  sortDir?: 'asc' | 'desc';
  page: number;
  pageSize: number;
}

export interface PaginatedResult<T> {
  totalExact?: boolean;
  hasMore?: boolean;
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface ProspectCohortItem {
  id: ProspectPreset;
  label: string;
  count: number;
  hint: string;
}

export interface ProspectStats {
  totalCnpjs: number;
  activeCnpjs: number;
  withPhone: number;
  withAccountant: number;
  readyToCall: number;
  callbacksPending: number;
  interestedCount: number;
  convertedCount: number;
  totalAccountants: number;
  under1Year: number;
  nearing1Year: number;
  brandNew90d: number;
  anniversaryWindow45d: number;
  nonMeiActive: number;
  cohorts: ProspectCohortItem[];
  topStates: Array<{ uf: string; count: number; renewalCount: number }>;
  nextRecommended: CnpjListItem | null;
}

export interface FilterOptions {
  states: Array<{ uf: string; count: number }>;
  topCnaes: Array<{ codigo: string; descricao: string; count: number }>;
  municipalities: Array<{ codigo: string; descricao: string; uf: string; count: number }>;
  callStatuses: CallStatus[];
}
