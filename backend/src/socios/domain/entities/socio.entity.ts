import { CallLogRecord, CnpjListItem } from '../../../cnpjs/domain/entities/cnpj.entity';

export interface SocioSearchItem {
  nomeSocio: string;
  cnpjCpfSocio: string;
  identificadorSocio: string;
  identificadorLabel: string;
  faixaEtaria: string;
  faixaEtariaLabel: string;
  qualificacoes: string[];
  companyCount: number;
  sampleCompanyName: string;
  sampleCnpj: string;
  sampleUf: string;
}

export interface SocioCompanyLink extends CnpjListItem {
  identificadorMatrizFilial: string;
  matrizFilialLabel: string;
  qualificacaoCodigo: string;
  qualificacaoDescricao: string;
  dataEntradaSociedade: string;
  coSocioCount: number;
}

export interface CoSocioNetworkNode {
  nomeSocio: string;
  cnpjCpfSocio: string;
  identificadorSocio: string;
  faixaEtaria: string;
  faixaEtariaLabel: string;
  qualificacoes: string[];
  sharedCompaniesCount: number;
  sharedCompanyNames: string[];
  sharedCnpjBasicos: string[];
}

export interface SocioLinkedAccountant {
  id: number;
  nome: string;
  escritorio: string;
  telefone: string;
  email: string;
  origem: string;
  confianca: number;
  sharedCompaniesCount: number;
  sharedCnpjs: string[];
}

export interface CommercialInsightSignal {
  kind: 'opportunity' | 'network' | 'profile';
  title: string;
  detail: string;
}

export interface SocioProfileInsights {
  totalCompanies: number;
  totalEstablishments: number;
  activeEstablishments: number;
  totalCapitalSocial: number;
  nearing1YearCount: number;
  under1YearCount: number;
  anniversary45dCount: number;
  calledCnpjsCount: number;
  simplesCount: number;
  meiCount: number;
  presumidoRealCount: number;
  earliestEntryDate: string | null;
  coSociosCount: number;
  linkedAccountantsCount: number;
  statesBreakdown: Array<{ uf: string; count: number }>;
  topCnaes: Array<{ codigo: string; descricao: string; count: number }>;
  rolesBreakdown: Array<{ qualificacao: string; count: number }>;
  contactPhones: string[];
  contactEmails: string[];
  commercialSignals: CommercialInsightSignal[];
}

export interface SocioProfileDetail {
  nomeSocio: string;
  cnpjCpfSocio: string;
  identificadorSocio: string;
  identificadorLabel: string;
  faixaEtaria: string;
  faixaEtariaLabel: string;
  representanteLegal: string;
  nomeRepresentante: string;
  qualificacaoRepresentante: string;
  insights: SocioProfileInsights;
  companies: SocioCompanyLink[];
  coSocios: CoSocioNetworkNode[];
  linkedAccountants: SocioLinkedAccountant[];
  recentCallLogs: CallLogRecord[];
}
