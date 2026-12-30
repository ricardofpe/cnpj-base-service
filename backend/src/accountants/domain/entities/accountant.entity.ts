import { CnpjListItem } from '../../../cnpjs/domain/entities/cnpj.entity';
import { CommercialInsightSignal } from '../../../socios/domain/entities/socio.entity';

export interface AccountantRecord {
  id: number;
  nome: string;
  escritorio: string;
  crc: string;
  cnpjEscritorio: string;
  telefone: string;
  whatsapp: string;
  email: string;
  uf: string;
  municipio: string;
  origem: string;
  confianca: number;
  observacoes: string;
  linkedCnpjCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface AccountantSocioInsight {
  nomeSocio: string;
  cnpjCpfSocio: string;
  identificadorSocio: string;
  faixaEtaria: string;
  faixaEtariaLabel: string;
  qualificacoes: string[];
  companiesInPortfolio: number;
  totalCapitalInPortfolio: number;
  sampleCompanyNames: string[];
}

export interface AccountantCompanySocioPreview {
  nomeSocio: string;
  cnpjCpfSocio: string;
  qualificacaoDescricao: string;
}

export interface AccountantPortfolioInsights {
  totalLinkedCnpjs: number;
  activeCnpjs: number;
  nearing1YearCount: number;
  under1YearCount: number;
  anniversary45dCount: number;
  calledCnpjsCount: number;
  totalCapitalSocial: number;
  totalUniqueSocios: number;
  simplesCount: number;
  meiCount: number;
  presumidoRealCount: number;
  statesBreakdown: Array<{ uf: string; count: number }>;
  topCnaes: Array<{ codigo: string; descricao: string; count: number }>;
  callStatusBreakdown: Array<{ status: string; count: number }>;
  porteBreakdown: Array<{ porte: string; count: number }>;
  commercialSignals: CommercialInsightSignal[];
}

export interface AccountantDetail extends AccountantRecord {
  insights: AccountantPortfolioInsights;
  officeSocios: AccountantSocioInsight[];
  portfolioSocios: AccountantSocioInsight[];
  companySocios: Record<string, AccountantCompanySocioPreview[]>;
  linkedCnpjs: CnpjListItem[];
}

export interface UpsertCnpjAccountantInput {
  accountantId?: number;
  nome: string;
  escritorio?: string;
  crc?: string;
  cnpjEscritorio?: string;
  telefone?: string;
  whatsapp?: string;
  email?: string;
  uf?: string;
  municipio?: string;
  origem?: string;
  confianca?: number;
  observacoes?: string;
}

export interface CreateCallLogInput {
  cnpj: string;
  accountantId?: number | null;
  outcome:
    | 'nao_atendeu'
    | 'caixa_postal'
    | 'contato_contador'
    | 'contato_socio'
    | 'interessado'
    | 'callback'
    | 'descartado'
    | 'convertido';
  contactedPerson?: string;
  phoneUsed?: string;
  notes?: string;
  nextCallbackAt?: string | null;
  createdBy?: string;
}
