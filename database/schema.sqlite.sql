-- ============================================================================
-- Notorium CNPJ Intelligence — Schema SQLite (espelho 1:1 do schema PostgreSQL)
-- Fonte oficial: Receita Federal do Brasil — Dados Abertos CNPJ
-- ============================================================================

PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;
PRAGMA cache_size = -64000;

-- 1. Tabelas Auxiliares (Domínios RFB)
CREATE TABLE IF NOT EXISTS rfb_cnaes (
  codigo TEXT PRIMARY KEY,
  descricao TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS rfb_municipios (
  codigo TEXT PRIMARY KEY,
  descricao TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS rfb_motivos (
  codigo TEXT PRIMARY KEY,
  descricao TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS rfb_naturezas (
  codigo TEXT PRIMARY KEY,
  descricao TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS rfb_paises (
  codigo TEXT PRIMARY KEY,
  descricao TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS rfb_qualificacoes (
  codigo TEXT PRIMARY KEY,
  descricao TEXT NOT NULL
);

-- 2. Empresas (Dados cadastrais da Matriz / Raiz do CNPJ - 8 dígitos)
CREATE TABLE IF NOT EXISTS empresas (
  cnpj_basico TEXT PRIMARY KEY,
  razao_social TEXT NOT NULL,
  natureza_juridica TEXT,
  qualificacao_responsavel TEXT,
  capital_social REAL NOT NULL DEFAULT 0,
  porte_empresa TEXT,
  ente_federativo TEXT
);

-- 3. Simples Nacional e MEI
CREATE TABLE IF NOT EXISTS simples (
  cnpj_basico TEXT PRIMARY KEY,
  opcao_simples TEXT,
  data_opcao_simples TEXT,
  data_exclusao_simples TEXT,
  opcao_mei TEXT,
  data_opcao_mei TEXT,
  data_exclusao_mei TEXT
);

-- 4. Estabelecimentos (CNPJ completo de 14 dígitos: basico + ordem + dv)
CREATE TABLE IF NOT EXISTS estabelecimentos (
  cnpj TEXT PRIMARY KEY,
  cnpj_basico TEXT NOT NULL,
  cnpj_ordem TEXT NOT NULL,
  cnpj_dv TEXT NOT NULL,
  identificador_matriz_filial TEXT,
  nome_fantasia TEXT,
  situacao_cadastral TEXT,
  data_situacao_cadastral TEXT,
  motivo_situacao_cadastral TEXT,
  data_inicio_atividade TEXT,
  cnae_fiscal_principal TEXT,
  cnae_fiscal_secundaria TEXT,
  tipo_logradouro TEXT,
  logradouro TEXT,
  numero TEXT,
  complemento TEXT,
  bairro TEXT,
  cep TEXT,
  uf TEXT,
  municipio_codigo TEXT,
  ddd1 TEXT,
  telefone1 TEXT,
  ddd2 TEXT,
  telefone2 TEXT,
  ddd_fax TEXT,
  fax TEXT,
  correio_eletronico TEXT,
  situacao_especial TEXT,
  data_situacao_especial TEXT,
  external_enriched_at TEXT,
  external_enriched_source TEXT,
  -- Colunas derivadas para filtros produtivos de prospecção
  has_phone INTEGER NOT NULL DEFAULT 0,
  has_email INTEGER NOT NULL DEFAULT 0,
  call_status TEXT NOT NULL DEFAULT 'nao_contatado',
  call_priority_score INTEGER NOT NULL DEFAULT 0,
  last_called_at TEXT,
  next_callback_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 5. Sócios (Quadro Societário e Administradores - QSA)
CREATE TABLE IF NOT EXISTS socios (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cnpj_basico TEXT NOT NULL,
  identificador_socio TEXT,
  nome_socio TEXT,
  cnpj_cpf_socio TEXT,
  qualificacao_socio TEXT,
  data_entrada_sociedade TEXT,
  pais TEXT,
  representante_legal TEXT,
  nome_representante TEXT,
  qualificacao_representante TEXT,
  faixa_etaria TEXT
);

-- 6. Contadores / Escritórios Contábeis (Camada de Enriquecimento)
CREATE TABLE IF NOT EXISTS accountants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nome TEXT NOT NULL,
  escritorio TEXT,
  crc TEXT,
  cnpj_escritorio TEXT,
  telefone TEXT,
  whatsapp TEXT,
  email TEXT,
  uf TEXT,
  municipio TEXT,
  origem TEXT NOT NULL DEFAULT 'manual', -- 'rfb_cnae_contabil' | 'rfb_email_cluster' | 'rfb_phone_cluster' | 'manual' | 'csv_import'
  confianca INTEGER NOT NULL DEFAULT 50, -- 0..100
  observacoes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Relacionamento N:N entre CNPJs (estabelecimentos) e Contadores
CREATE TABLE IF NOT EXISTS cnpj_accountants (
  cnpj TEXT NOT NULL,
  accountant_id INTEGER NOT NULL,
  is_primary INTEGER NOT NULL DEFAULT 1,
  relationship_source TEXT NOT NULL DEFAULT 'manual',
  confidence INTEGER NOT NULL DEFAULT 50,
  notes TEXT,
  linked_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (cnpj, accountant_id),
  FOREIGN KEY (cnpj) REFERENCES estabelecimentos(cnpj) ON DELETE CASCADE,
  FOREIGN KEY (accountant_id) REFERENCES accountants(id) ON DELETE CASCADE
);

-- 7. Histórico de Ligações / Prospecção Ativa
CREATE TABLE IF NOT EXISTS call_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cnpj TEXT NOT NULL,
  accountant_id INTEGER,
  outcome TEXT NOT NULL, -- 'nao_atendeu' | 'caixa_postal' | 'contato_contador' | 'contato_socio' | 'interessado' | 'callback' | 'descartado' | 'convertido'
  contacted_person TEXT,
  phone_used TEXT,
  notes TEXT,
  next_callback_at TEXT,
  created_by TEXT NOT NULL DEFAULT 'operador',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (cnpj) REFERENCES estabelecimentos(cnpj) ON DELETE CASCADE,
  FOREIGN KEY (accountant_id) REFERENCES accountants(id) ON DELETE SET NULL
);

-- 8. Metadados de Ingestão (auditoria de lotes mensais da RFB)
CREATE TABLE IF NOT EXISTS ingestion_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reference_month TEXT NOT NULL,
  source_url TEXT,
  mode TEXT NOT NULL,
  files_processed TEXT NOT NULL, -- JSON array
  empresas_count INTEGER NOT NULL DEFAULT 0,
  estabelecimentos_count INTEGER NOT NULL DEFAULT 0,
  socios_count INTEGER NOT NULL DEFAULT 0,
  simples_count INTEGER NOT NULL DEFAULT 0,
  accountants_detected INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 9. Facetas pré-computadas para filtros instantâneos em escala nacional (30M+ CNPJs)
CREATE TABLE IF NOT EXISTS rfb_facet_states (
  uf TEXT PRIMARY KEY,
  count INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS rfb_facet_cnaes (
  codigo TEXT PRIMARY KEY,
  descricao TEXT NOT NULL,
  count INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS rfb_facet_municipios (
  uf TEXT NOT NULL,
  codigo TEXT NOT NULL,
  descricao TEXT NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (uf, codigo)
);

-- Índices otimizados para filtros produtivos de prospecção em escala nacional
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

-- 10. Índices FTS5 (External-Content) para Busca Profunda instantânea (<10ms)
--     por Razão Social, Nome Fantasia e Nome de Sócio/Administrador (QSA)
CREATE VIRTUAL TABLE IF NOT EXISTS empresas_fts USING fts5(
  razao_social,
  content='empresas',
  content_rowid='rowid',
  tokenize='unicode61 remove_diacritics 2'
);

CREATE VIRTUAL TABLE IF NOT EXISTS fantasia_fts USING fts5(
  nome_fantasia,
  content='estabelecimentos',
  content_rowid='rowid',
  tokenize='unicode61 remove_diacritics 2'
);

CREATE VIRTUAL TABLE IF NOT EXISTS socios_fts USING fts5(
  nome_socio,
  content='socios',
  content_rowid='id',
  tokenize='unicode61 remove_diacritics 2'
);

CREATE VIRTUAL TABLE IF NOT EXISTS email_fts USING fts5(
  correio_eletronico,
  content='estabelecimentos',
  content_rowid='rowid',
  tokenize='unicode61 remove_diacritics 2'
);

CREATE TRIGGER IF NOT EXISTS empresas_fts_ai AFTER INSERT ON empresas BEGIN
  INSERT INTO empresas_fts(rowid, razao_social) VALUES (new.rowid, new.razao_social);
END;
CREATE TRIGGER IF NOT EXISTS empresas_fts_ad AFTER DELETE ON empresas BEGIN
  INSERT INTO empresas_fts(empresas_fts, rowid, razao_social) VALUES ('delete', old.rowid, old.razao_social);
END;
CREATE TRIGGER IF NOT EXISTS empresas_fts_au AFTER UPDATE OF razao_social ON empresas BEGIN
  INSERT INTO empresas_fts(empresas_fts, rowid, razao_social) VALUES ('delete', old.rowid, old.razao_social);
  INSERT INTO empresas_fts(rowid, razao_social) VALUES (new.rowid, new.razao_social);
END;

CREATE TRIGGER IF NOT EXISTS fantasia_fts_ai AFTER INSERT ON estabelecimentos BEGIN
  INSERT INTO fantasia_fts(rowid, nome_fantasia) VALUES (new.rowid, new.nome_fantasia);
END;
CREATE TRIGGER IF NOT EXISTS fantasia_fts_ad AFTER DELETE ON estabelecimentos BEGIN
  INSERT INTO fantasia_fts(fantasia_fts, rowid, nome_fantasia) VALUES ('delete', old.rowid, old.nome_fantasia);
END;
CREATE TRIGGER IF NOT EXISTS fantasia_fts_au AFTER UPDATE OF nome_fantasia ON estabelecimentos BEGIN
  INSERT INTO fantasia_fts(fantasia_fts, rowid, nome_fantasia) VALUES ('delete', old.rowid, old.nome_fantasia);
  INSERT INTO fantasia_fts(rowid, nome_fantasia) VALUES (new.rowid, new.nome_fantasia);
END;

CREATE TRIGGER IF NOT EXISTS socios_fts_ai AFTER INSERT ON socios BEGIN
  INSERT INTO socios_fts(rowid, nome_socio) VALUES (new.id, new.nome_socio);
END;
CREATE TRIGGER IF NOT EXISTS socios_fts_ad AFTER DELETE ON socios BEGIN
  INSERT INTO socios_fts(socios_fts, rowid, nome_socio) VALUES ('delete', old.id, old.nome_socio);
END;
CREATE TRIGGER IF NOT EXISTS socios_fts_au AFTER UPDATE OF nome_socio ON socios BEGIN
  INSERT INTO socios_fts(socios_fts, rowid, nome_socio) VALUES ('delete', old.id, old.nome_socio);
  INSERT INTO socios_fts(rowid, nome_socio) VALUES (new.id, new.nome_socio);
END;

CREATE TRIGGER IF NOT EXISTS email_fts_ai AFTER INSERT ON estabelecimentos BEGIN
  INSERT INTO email_fts(rowid, correio_eletronico) VALUES (new.rowid, new.correio_eletronico);
END;
CREATE TRIGGER IF NOT EXISTS email_fts_ad AFTER DELETE ON estabelecimentos BEGIN
  INSERT INTO email_fts(email_fts, rowid, correio_eletronico) VALUES ('delete', old.rowid, old.correio_eletronico);
END;
CREATE TRIGGER IF NOT EXISTS email_fts_au AFTER UPDATE OF correio_eletronico ON estabelecimentos BEGIN
  INSERT INTO email_fts(email_fts, rowid, correio_eletronico) VALUES ('delete', old.rowid, old.correio_eletronico);
  INSERT INTO email_fts(rowid, correio_eletronico) VALUES (new.rowid, new.correio_eletronico);
END;
