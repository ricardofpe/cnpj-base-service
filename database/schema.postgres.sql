-- ============================================================================
-- Notorium CNPJ Intelligence — Schema PostgreSQL (espelho 1:1 do schema SQLite)
-- Pronto para migração de máquina local para servidor dedicado / Cloud RDS
-- ============================================================================

-- 1. Tabelas Auxiliares (Domínios RFB)
CREATE TABLE IF NOT EXISTS rfb_cnaes (
  codigo VARCHAR(10) PRIMARY KEY,
  descricao TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS rfb_municipios (
  codigo VARCHAR(10) PRIMARY KEY,
  descricao TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS rfb_motivos (
  codigo VARCHAR(10) PRIMARY KEY,
  descricao TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS rfb_naturezas (
  codigo VARCHAR(10) PRIMARY KEY,
  descricao TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS rfb_paises (
  codigo VARCHAR(10) PRIMARY KEY,
  descricao TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS rfb_qualificacoes (
  codigo VARCHAR(10) PRIMARY KEY,
  descricao TEXT NOT NULL
);

-- 2. Empresas
CREATE TABLE IF NOT EXISTS empresas (
  cnpj_basico CHAR(8) PRIMARY KEY,
  razao_social TEXT NOT NULL,
  natureza_juridica VARCHAR(10),
  qualificacao_responsavel VARCHAR(10),
  capital_social DOUBLE PRECISION NOT NULL DEFAULT 0,
  porte_empresa VARCHAR(4),
  ente_federativo TEXT
);

-- 3. Simples Nacional e MEI
CREATE TABLE IF NOT EXISTS simples (
  cnpj_basico CHAR(8) PRIMARY KEY,
  opcao_simples CHAR(1),
  data_opcao_simples VARCHAR(10),
  data_exclusao_simples VARCHAR(10),
  opcao_mei CHAR(1),
  data_opcao_mei VARCHAR(10),
  data_exclusao_mei VARCHAR(10)
);

-- 4. Estabelecimentos
CREATE TABLE IF NOT EXISTS estabelecimentos (
  cnpj CHAR(14) PRIMARY KEY,
  cnpj_basico CHAR(8) NOT NULL,
  cnpj_ordem CHAR(4) NOT NULL,
  cnpj_dv CHAR(2) NOT NULL,
  identificador_matriz_filial VARCHAR(2),
  nome_fantasia TEXT,
  situacao_cadastral VARCHAR(4),
  data_situacao_cadastral VARCHAR(10),
  motivo_situacao_cadastral VARCHAR(4),
  data_inicio_atividade VARCHAR(10),
  cnae_fiscal_principal VARCHAR(10),
  cnae_fiscal_secundaria TEXT,
  tipo_logradouro TEXT,
  logradouro TEXT,
  numero TEXT,
  complemento TEXT,
  bairro TEXT,
  cep VARCHAR(12),
  uf CHAR(2),
  municipio_codigo VARCHAR(10),
  ddd1 VARCHAR(6),
  telefone1 VARCHAR(20),
  ddd2 VARCHAR(6),
  telefone2 VARCHAR(20),
  ddd_fax VARCHAR(6),
  fax VARCHAR(20),
  correio_eletronico TEXT,
  situacao_especial TEXT,
  data_situacao_especial VARCHAR(10),
  external_enriched_at TIMESTAMPTZ,
  external_enriched_source VARCHAR(60),
  has_phone SMALLINT NOT NULL DEFAULT 0,
  has_email SMALLINT NOT NULL DEFAULT 0,
  call_status VARCHAR(32) NOT NULL DEFAULT 'nao_contatado',
  call_priority_score INTEGER NOT NULL DEFAULT 0,
  last_called_at TIMESTAMPTZ,
  next_callback_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 5. Sócios
CREATE TABLE IF NOT EXISTS socios (
  id BIGSERIAL PRIMARY KEY,
  cnpj_basico CHAR(8) NOT NULL,
  identificador_socio VARCHAR(4),
  nome_socio TEXT,
  cnpj_cpf_socio VARCHAR(20),
  qualificacao_socio VARCHAR(10),
  data_entrada_sociedade VARCHAR(10),
  pais VARCHAR(10),
  representante_legal VARCHAR(20),
  nome_representante TEXT,
  qualificacao_representante VARCHAR(10),
  faixa_etaria VARCHAR(4)
);

-- 6. Contadores / Escritórios Contábeis
CREATE TABLE IF NOT EXISTS accountants (
  id BIGSERIAL PRIMARY KEY,
  nome TEXT NOT NULL,
  escritorio TEXT,
  crc VARCHAR(40),
  cnpj_escritorio VARCHAR(18),
  telefone VARCHAR(30),
  whatsapp VARCHAR(30),
  email TEXT,
  uf CHAR(2),
  municipio TEXT,
  origem VARCHAR(40) NOT NULL DEFAULT 'manual',
  confianca INTEGER NOT NULL DEFAULT 50,
  observacoes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS cnpj_accountants (
  cnpj CHAR(14) NOT NULL REFERENCES estabelecimentos(cnpj) ON DELETE CASCADE,
  accountant_id BIGINT NOT NULL REFERENCES accountants(id) ON DELETE CASCADE,
  is_primary SMALLINT NOT NULL DEFAULT 1,
  relationship_source VARCHAR(40) NOT NULL DEFAULT 'manual',
  confidence INTEGER NOT NULL DEFAULT 50,
  notes TEXT,
  linked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (cnpj, accountant_id)
);

-- 7. Histórico de Ligações
CREATE TABLE IF NOT EXISTS call_logs (
  id BIGSERIAL PRIMARY KEY,
  cnpj CHAR(14) NOT NULL REFERENCES estabelecimentos(cnpj) ON DELETE CASCADE,
  accountant_id BIGINT REFERENCES accountants(id) ON DELETE SET NULL,
  outcome VARCHAR(40) NOT NULL,
  contacted_person TEXT,
  phone_used VARCHAR(30),
  notes TEXT,
  next_callback_at TIMESTAMPTZ,
  created_by VARCHAR(80) NOT NULL DEFAULT 'operador',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 8. Auditoria de Ingestão
CREATE TABLE IF NOT EXISTS ingestion_runs (
  id BIGSERIAL PRIMARY KEY,
  reference_month VARCHAR(10) NOT NULL,
  source_url TEXT,
  mode VARCHAR(30) NOT NULL,
  files_processed TEXT NOT NULL,
  empresas_count INTEGER NOT NULL DEFAULT 0,
  estabelecimentos_count INTEGER NOT NULL DEFAULT 0,
  socios_count INTEGER NOT NULL DEFAULT 0,
  simples_count INTEGER NOT NULL DEFAULT 0,
  accountants_detected INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 9. Facetas pré-computadas para filtros instantâneos em escala nacional
CREATE TABLE IF NOT EXISTS rfb_facet_states (
  uf CHAR(2) PRIMARY KEY,
  count INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS rfb_facet_cnaes (
  codigo VARCHAR(16) PRIMARY KEY,
  descricao TEXT NOT NULL,
  count INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS rfb_facet_municipios (
  uf CHAR(2) NOT NULL,
  codigo VARCHAR(16) NOT NULL,
  descricao TEXT NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (uf, codigo)
);

-- Índices
CREATE INDEX IF NOT EXISTS idx_estab_basico ON estabelecimentos(cnpj_basico);
CREATE INDEX IF NOT EXISTS idx_estab_sit_phone_inicio ON estabelecimentos(situacao_cadastral, has_phone, data_inicio_atividade DESC);
CREATE INDEX IF NOT EXISTS idx_estab_uf_inicio ON estabelecimentos(uf, data_inicio_atividade DESC);
CREATE INDEX IF NOT EXISTS idx_estab_uf_sit_score ON estabelecimentos(uf, situacao_cadastral, call_priority_score DESC);
CREATE INDEX IF NOT EXISTS idx_estab_cnae ON estabelecimentos(cnae_fiscal_principal);
CREATE INDEX IF NOT EXISTS idx_estab_municipio ON estabelecimentos(municipio_codigo);
CREATE INDEX IF NOT EXISTS idx_estab_call_status ON estabelecimentos(call_status, call_priority_score DESC);
CREATE INDEX IF NOT EXISTS idx_estab_has_phone ON estabelecimentos(has_phone, situacao_cadastral, call_priority_score DESC);
CREATE INDEX IF NOT EXISTS idx_estab_email ON estabelecimentos(correio_eletronico);
CREATE INDEX IF NOT EXISTS idx_estab_inicio ON estabelecimentos(data_inicio_atividade DESC);
CREATE INDEX IF NOT EXISTS idx_empresas_razao ON empresas(razao_social);
CREATE INDEX IF NOT EXISTS idx_empresas_porte_capital ON empresas(porte_empresa, capital_social DESC);
CREATE INDEX IF NOT EXISTS idx_simples_opcao ON simples(opcao_simples, opcao_mei);
CREATE INDEX IF NOT EXISTS idx_socios_basico ON socios(cnpj_basico);
CREATE INDEX IF NOT EXISTS idx_accountants_email ON accountants(email);
CREATE INDEX IF NOT EXISTS idx_accountants_telefone ON accountants(telefone);
CREATE INDEX IF NOT EXISTS idx_cnpj_accountants_acc ON cnpj_accountants(accountant_id);
CREATE INDEX IF NOT EXISTS idx_call_logs_cnpj ON call_logs(cnpj, created_at DESC);

-- Índices GIN full-text (equivalente PostgreSQL ao FTS5 do SQLite)
CREATE INDEX IF NOT EXISTS idx_empresas_razao_fts ON empresas USING GIN (to_tsvector('portuguese', coalesce(razao_social, '')));
CREATE INDEX IF NOT EXISTS idx_estab_fantasia_fts ON estabelecimentos USING GIN (to_tsvector('portuguese', coalesce(nome_fantasia, '')));
CREATE INDEX IF NOT EXISTS idx_socios_nome_fts ON socios USING GIN (to_tsvector('portuguese', coalesce(nome_socio, '')));
CREATE INDEX IF NOT EXISTS idx_estab_email_fts ON estabelecimentos USING GIN (to_tsvector('simple', coalesce(correio_eletronico, '')));
