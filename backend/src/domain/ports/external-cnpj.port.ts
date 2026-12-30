export interface ExternalSocioSnapshot {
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

export interface ExternalCnaeItem {
  codigo: string;
  descricao: string;
}





export interface ExternalCnpjSnapshot {
  cnpj: string;
  identificadorMatrizFilial: string;
  razaoSocial: string;
  nomeFantasia: string;
  porteCodigo: string;
  capitalSocial: number;
  naturezaJuridicaCodigo: string;
  naturezaJuridicaDescricao: string;
  enteFederativo: string;
  situacaoCadastral: string;
  dataSituacaoCadastral: string;
  motivoSituacaoCodigo: string;
  motivoSituacaoDescricao: string;
  situacaoEspecial: string;
  dataSituacaoEspecial: string;
  dataInicioAtividade: string;
  cnaePrincipal: ExternalCnaeItem;
  cnaesSecundarios: ExternalCnaeItem[];
  tipoLogradouro: string;
  logradouro: string;
  numero: string;
  complemento: string;
  bairro: string;
  cep: string;
  uf: string;
  municipioCodigo: string;
  municipioNome: string;
  ddd1: string;
  telefone1: string;
  ddd2: string;
  telefone2: string;
  email: string;
  opcaoSimples: string;
  dataOpcaoSimples: string;
  dataExclusaoSimples: string;
  opcaoMei: string;
  socios: ExternalSocioSnapshot[];
}





export interface ExternalCnpjProviderPort {
  readonly providerName: string;
  fetchByCnpj(cnpj: string): Promise<ExternalCnpjSnapshot>;
}
