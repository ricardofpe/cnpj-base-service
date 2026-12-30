# População do Banco de Dados — Dados Abertos CNPJ (Receita Federal)

Este documento registra todo o processo de obtenção, modelagem, população, enriquecimento de contadores, backup e migração do banco de dados de CNPJs do projeto **Base CNPJ**.

---

## 1. Origem Oficial dos Dados (Lote `2026-11`)

Os arquivos foram localizados via portal [dados.gov.br](https://dados.gov.br/dados/conjuntos-dados/cadastro-nacional-da-pessoa-juridica---cnpj) (*Cadastro Nacional da Pessoa Jurídica - CNPJ*) e baixados pelo navegador diretamente do repositório oficial Nextcloud da Receita Federal:

- **Repositório oficial:** `https://arquivos.receitafederal.gov.br/index.php/s/YggdBLfdninEJX9`
- **Pasta mensal mais recente:** `2026-11` (`https://arquivos.receitafederal.gov.br/index.php/s/YggdBLfdninEJX9?dir=/2026-11`)
- **Endpoint WebDAV público (usado pelo script automatizado):**
  `https://arquivos.receitafederal.gov.br/public.php/dav/files/YggdBLfdninEJX9/2026-11/<Arquivo.zip>`

### 1.1 Inventário do Lote `2026-11` (37 arquivos — 7,3 GB compactados)

| Categoria | Arquivos Disponíveis | Baixados nesta Máquina | Motivo |
|---|---|---|---|
| **Tabelas Auxiliares** | `Cnaes.zip` (22 KB), `Motivos.zip` (1 KB), `Municipios.zip` (42 KB), `Naturezas.zip` (2 KB), `Paises.zip` (3 KB), `Qualificacoes.zip` (< 1 KB) | **6 / 6 (100%)** | Domínios completos de CNAE, municípios IBGE/RFB, motivos, naturezas jurídicas, países e qualificações de sócios |
| **Empresas** | `Empresas0.zip` (554 MB) .. `Empresas9.zip` (~74–94 MB cada) | **10 / 10 (100% — 1,30 GB)** | Todas as raízes empresariais do Brasil (27.316.414 empresas ativas ingeridas) |
| **Estabelecimentos** | `Estabelecimentos0.zip` (2,2 GB) .. `Estabelecimentos9.zip` (~321–352 MB cada) | **10 / 10 (100% — 5,09 GB)** | **100% dos CNPJs Ativos do Brasil** (`28.654.372` estabelecimentos ativos em todas as 27 UFs + exterior) |
| **Sócios (QSA)** | `Socios0.zip` (244 MB) .. `Socios9.zip` (~47 MB cada) | **10 / 10 (100% — 667 MB)** | **100% do Quadro de Sócios e Administradores (QSA)** nacional (`14.799.683` sócios) |
| **Simples / MEI** | `Simples.zip` (299,2 MB) | **1 / 1 (100%)** | Arquivo único nacional (`23.577.222` registros vinculados às empresas ativas) |

> **Como couberam 28,65 milhões de CNPJs + 14,8 milhões de sócios + busca instantânea em apenas 18,2 GB no SSD local?**  
> O pipeline nacional ([`scripts/populate-national-db.mjs`](../scripts/populate-national-db.mjs)) usa **streaming direto do `.zip`** com `--cleanup-raw` (remove cada shard `.zip` grande logo após ingerir), um **bitset compacto de 12,5 MB em RAM** para casar 100 milhões de raízes `cnpj_basico` em O(1), inserção sem índices seguida de criação de índices B-tree enxutos, **3 índices FTS5 External-Content** (`empresas_fts`, `fantasia_fts`, `socios_fts` com `unicode61 remove_diacritics 2` — sem duplicar texto em disco) e **facetas pré-computadas** (`rfb_facet_states`, `rfb_facet_cnaes`, `rfb_facet_municipios`). Empresas historicamente baixadas/inaptas ficam fora da carga offline por espaço/relevância comercial, mas podem ser consultadas e importadas sob demanda via botão **Importar CNPJ**.

---

## 2. Arquitetura do Schema (Portabilidade SQLite ↔ PostgreSQL)

Os schemas ficam em:
- [`database/schema.sqlite.sql`](../database/schema.sqlite.sql) — usado localmente com `node:sqlite` (WAL mode)
- [`database/schema.postgres.sql`](../database/schema.postgres.sql) — espelho 1:1 pronto para PostgreSQL

### Tabelas criadas
1. **Auxiliares RFB:** `rfb_cnaes`, `rfb_municipios`, `rfb_motivos`, `rfb_naturezas`, `rfb_paises`, `rfb_qualificacoes`
2. **Núcleo RFB:** `empresas`, `estabelecimentos`, `simples`, `socios`
3. **Camada de Prospecção e Contadores:**
   - `accountants`: cadastro de contadores e escritórios contábeis (nome, escritório, CRC, telefone, WhatsApp, e-mail, origem e confiança 0–100)
   - `cnpj_accountants`: vínculo N:N entre CNPJ (14 dígitos) e contador(es)
   - `call_logs`: histórico de ligações, resultado, pessoa contatada, observações e agendamento de retorno (`next_callback_at`)
   - `ingestion_runs`: auditoria de cada lote mensal importado

---

## 3. Pipeline de Scripts Organizados

Todos os scripts ficam em [`scripts/`](../scripts/). Eles usam as APIs nativas do Node.js 22+ e a dependência leve `yauzl` do backend para ler os ZIPs em streaming nos sistemas Linux e Windows.

### 3.1 Baixar lotes da Receita Federal (`scripts/download-rfb.mjs`)
```bash
# Encontrar a competência mais recente e baixar o snapshot completo
node scripts/download-rfb.mjs --month latest --preset full

# Também é possível informar a competência manualmente
node scripts/download-rfb.mjs --month 2026-11 --preset full
```

O downloader usa `fetch` do Node.js, grava o conteúdo em streaming, tenta retomar downloads interrompidos e salva cada competência em `data/raw/<YYYY-MM>`. Ele funciona em Linux e Windows sem depender de `curl`.

### 3.2 Carga Nacional Completa — 100% dos CNPJs Ativos do Brasil (`scripts/populate-national-db.mjs`)
```bash
# Baixar todos os 37 arquivos oficiais da RFB (~7,3 GB)
node scripts/download-rfb.mjs --month 2026-11 --preset full

# Popular 100% dos CNPJs ativos do Brasil + QSA + FTS5 + Facetas (removendo ZIPs grandes após cada shard)
node scripts/populate-national-db.mjs \
  --raw-dir data/raw/2026-11 \
  --db data/db/base_cnpj.sqlite \
  --cleanup-raw
```

#### Atualização mensal incremental

### Atualização automática

Com SQLite e a API ligada, a rotina verifica a listagem oficial uma vez a cada 24 horas. A última tentativa é salva no banco para que reinicializações da API respeitem o intervalo. Na primeira execução, a consulta começa após 30 segundos. A configuração `RFB_AUTO_UPDATE=false` desativa a rotina. O PostgreSQL não participa dessa atualização automática.

Quando encontra uma competência mais recente, a rotina baixa os 37 ZIPs e valida seus cabeçalhos. A API entra em manutenção durante a cópia e a importação incremental. O banco original permanece intacto até a validação da cópia. Após a troca, o original é mantido ao lado do banco com o sufixo `.rfb-backup-<competência>-<timestamp>`. Esses backups são mantidos até remoção manual.

O diretório dos ZIPs pode ser definido em `RFB_RAW_DIR`. Por padrão, fica na pasta `raw` ao lado da pasta do banco. A rotina exige espaço livre equivalente a pelo menos duas vezes o tamanho do banco para a cópia e arquivos temporários, além dos ZIPs. A importação pode levar bastante tempo. A API retorna HTTP 503 durante a manutenção. O estado está disponível em `GET /api/rfb-update/status`.

Se a troca for interrompida entre as renomeações, a inicialização recupera o banco original pelo diário de troca. Uma falha na importação mantém o original. A rotina tenta novamente na próxima verificação diária. Após encerramento abrupto, arquivos `.rfb-staging-*` podem permanecer no disco e devem ser conferidos antes de remoção manual.

Para a rotina funcionar, mantenha a API ligada e o disco disponível. Com a máquina desligada, a verificação ocorre após a próxima inicialização da API.

### Atualização manual

A Receita publica snapshots mensais completos, não arquivos delta. O modo `--incremental` aplica o snapshot mais recente ao SQLite existente sem recriar o banco: atualiza empresas e estabelecimentos por chave, atualiza as tabelas auxiliares e Simples/MEI, marca estabelecimentos que deixaram de estar ativos e recarrega o QSA para evitar duplicações. Os campos de ligação, enriquecimento e contadores são preservados.

Use o preset `full`, pois a atualização requer todos os 37 arquivos da competência:

```bash
node scripts/download-rfb.mjs --month latest --preset full
node scripts/populate-national-db.mjs --raw-dir data/raw/2026-12 --month 2026-12 --db data/db/base_cnpj.sqlite --incremental
```

Substitua `2026-12` pela competência indicada pelo primeiro comando. Os mesmos caminhos com `/` funcionam no PowerShell, Prompt de Comando, Linux e macOS. Instale antes as dependências com `npm --prefix backend install`, incluindo o leitor ZIP multiplataforma usado pelos scripts.

Para a primeira carga, remova `--incremental`; esse modo cria um banco nacional novo e o troca ao final da carga. A atualização incremental exige um SQLite previamente carregado pelo script nacional e o snapshot completo. Como ela grava no banco atual, encerre a API antes de iniciar e mantenha um backup recente disponível.

Para ambientes de desenvolvimento menores (amostra rápida de 60.000 CNPJs em ~2 min), o script `scripts/populate-db.mjs` continua disponível:
```bash
# Carga local limpa (60.000 CNPJs reais com junção completa + tabelas auxiliares)
node scripts/populate-db.mjs --raw-dir data/raw/2026-11 --db data/db/base_cnpj.sqlite --limit 60000 --reset

# Filtrando apenas um estado (ex: SP) e apenas empresas ativas
node scripts/populate-db.mjs --raw-dir data/raw/2026-11 --uf SP --only-active --limit 100000 --reset

# Carga completa (todos os registros presentes nos ZIPs baixados)
node scripts/populate-db.mjs --raw-dir data/raw/2026-11 --mode full --reset
```

**O que o script faz internamente:**
1. Cria as tabelas e índices a partir de `database/schema.sqlite.sql`.
2. Faz streaming direto de cada `.zip` por uma biblioteca Node multiplataforma, convertendo o encoding oficial `ISO-8859-1` (`latin1`) para `UTF-8` e tratando separador `;` com aspas duplas.
3. Normaliza `capital_social` (formato brasileiro `120000,00` → `120000.00`).
4. Calcula `has_phone`, `has_email` e o **`call_priority_score` (0–100)** considerando:
   - Situação cadastral Ativa (`+35`)
   - Telefone válido (`+25`) e e-mail válido (`+10`)
   - Matriz (`+5`)
   - Capital Social (`+4` a `+15`) e Porte (`+3` a `+5`)
   - Abertura recente (`+3`) e indício de e-mail contábil (`+7`)
5. Carrega `Simples` e `Socios` casando com todas as raízes `cnpj_basico` importadas.
6. Registra a execução em `ingestion_runs` e executa `ANALYZE` para o otimizador de consultas.

### 3.3 Carregar 100% do QSA (10 shards `Socios0..9.zip`) e Situação Especial (`scripts/load-all-socios.mjs`)
Para garantir cobertura completa de todos os campos do **Comprovante de Inscrição e de Situação Cadastral (Cartão CNPJ)** e da **Consulta QSA** sem perder contadores cadastrados manualmente nem histórico de ligações:
```bash
node scripts/load-all-socios.mjs --raw-dir data/raw/2026-11 --db data/db/base_cnpj.sqlite
```
**O que o script faz:**
1. Aplica migração idempotente adicionando `situacao_especial`, `data_situacao_especial`, `external_enriched_at` e `external_enriched_source` em `estabelecimentos`.
2. Faz backfill de `situacao_especial` e `data_situacao_especial` a partir de `Estabelecimentos*.zip` (`f[28]` e `f[29]`).
3. Lê em streaming **todos os 10 arquivos `Socios0.zip`..`Socios9.zip`** e carrega 100% dos sócios/administradores oficiais da Receita Federal para todas as raízes `cnpj_basico` presentes no banco.
4. Na camada de leitura da API, todas as **Atividades Econômicas Secundárias** (`cnae_fiscal_secundaria`) são resolvidas automaticamente contra `rfb_cnaes` e formatadas no padrão oficial (`XX.XX-X-XX - Descrição`), assim como a **Natureza Jurídica** (`XXX-X - Descrição`), **Ente Federativo (EFR)**, **Porte**, **Data de Situação Cadastral** e **Situação Especial**.

### 3.4 Enriquecimento / Importação Ao Vivo sem CAPTCHA (`scripts/enrich-cnpj-api.mjs` e `POST /api/cnpjs/:cnpj/enrich`)
O portal web da Receita Federal exige CAPTCHA interativo; em conformidade com as boas práticas, o sistema **não realiza bypass de CAPTCHA**. Para consultar/importar qualquer CNPJ do Brasil ao vivo (mesmo CNPJs fora da amostra local) ou atualizar o Cartão CNPJ + QSA sob demanda, o backend implementa uma **Chain of Responsibility** com failover automático sobre APIs públicas oficiais alimentadas pelos Dados Abertos da RFB:
1. **BrasilAPI** (`https://brasilapi.com.br/api/cnpj/v1/:cnpj`) — provedor primário
2. **MinhaReceita** (`https://minhareceita.org/:cnpj`) — failover secundário
3. **Publica CNPJ.ws** (`https://publica.cnpj.ws/cnpj/:cnpj`) — failover terciário

```bash
# Importar ou atualizar um CNPJ específico (ex: Base CNPJ 19.197.157/0001-87)
node scripts/enrich-cnpj-api.mjs --cnpj 19197157000187

# Enriquecer em lote CNPJs do banco que ainda não passaram por atualização externa
node scripts/enrich-cnpj-api.mjs --missing-qsa --limit 25
```

### 3.5 Enriquecer CNPJs com informações do Contador (`scripts/enrich-accountants.mjs`)
Como a base aberta da Receita Federal não traz uma coluna chamada `contador`, o enriquecimento ocorre em **duas camadas**:

1. **Detecção Automática sobre a Base RFB (`node scripts/enrich-accountants.mjs`)**:
   - **Estratégia 1 (`rfb_cnae_contabil`, confiança 95):** identifica escritórios de contabilidade ativos pelo CNAE `6920601` (Atividades de contabilidade) e `6920602` (Consultoria/auditoria contábil).
   - **Estratégia 2 (`rfb_email_contabil` / `rfb_email_cluster`, confiança 75–90):** detecta e-mails com termos contábeis (`contab`, `contador`, `escritorio`, `assessoria`, `fiscal`, `tribut`) ou e-mails corporativos compartilhados por 2+ empresas distintas.
   - **Estratégia 3 (`rfb_phone_cluster`, confiança 72):** detecta telefones compartilhados por 3+ empresas distintas (padrão clássico de escritórios contábeis na base da RFB).
   - Aplica boost de `+10` no `call_priority_score` para CNPJs com contador vinculado.

2. **Enriquecimento Manual / Importação em Lote CSV**:
   - Via UI Web ou API REST (`PUT /api/cnpjs/:cnpj/accountant`) para cadastrar nome do contador, CRC, escritório, WhatsApp, telefone, e-mail e observações.
   - Via importação CSV (`;` separado):
     ```bash
     node scripts/enrich-accountants.mjs --import-csv meus_contadores.csv
     # Cabeçalho esperado: cnpj;nome;escritorio;crc;telefone;whatsapp;email;observacoes
     ```

### 3.6 Criar e Restaurar Backups (`scripts/backup-db.mjs`)
```bash
# Criar backup atômico (VACUUM INTO + gzip + SHA-256 + manifesto JSON)
node scripts/backup-db.mjs create

# Listar backups com tamanho e checksum
node scripts/backup-db.mjs list

# Restaurar um backup específico
node scripts/backup-db.mjs restore --file data/backups/<arquivo>.sqlite.gz
```

---

## 4. Resultado Real da Carga Nacional Executada (`2026-11`)

Execução realizada em `2026-11-20` sobre **todos os 37 arquivos oficiais da Receita Federal (`2026-11`)** com `scripts/populate-national-db.mjs --cleanup-raw`:

| Tabela / Métrica | Quantidade Real Populada |
|---|---:|
| `rfb_cnaes` | 1.359 |
| `rfb_municipios` | 5.572 |
| `rfb_motivos` | 63 |
| `rfb_naturezas` | 92 |
| `rfb_paises` | 255 |
| `rfb_qualificacoes` | 68 |
| `estabelecimentos` (**100% CNPJs Ativos do Brasil**) | **28.654.372** |
| `empresas` (Raízes empresariais ativas) | **27.316.414** |
| `simples` (Simples Nacional / MEI) | **23.577.222** |
| `socios` (**QSA Nacional — 10/10 shards**) | **14.799.683** |
| `accountants` (preservados na carga nacional) | 5.381 (`7.520` vínculos) |
| Índices FTS5 External-Content (`empresas_fts`, `fantasia_fts`, `socios_fts`) | **3 índices ativos** (`unicode61 remove_diacritics 2`) |
| Facetas pré-computadas (`rfb_facet_states`, `cnaes`, `municipios`) | **28 UFs**, top 100 CNAEs, todos os municípios |
| **Tamanho final do SQLite Nacional** | **18,19 GB** |
| **Tempo total da carga nacional + índices + FTS5** | **79,1 min** |

---

## 5. Como Transicionar o Banco da Máquina Local para Outro Local / Servidor

Graças à **Arquitetura Hexagonal (Ports & Adapters)** + **Repository Pattern** no backend NestJS:

1. **Provisione um banco PostgreSQL** (servidor interno da empresa, VPS, AWS RDS, Supabase ou Neon) e aplique `database/schema.postgres.sql`:
   ```bash
   psql "$DATABASE_URL" -f database/schema.postgres.sql
   ```
2. **Transfira os dados** (via `pgloader` diretamente do SQLite para PostgreSQL ou reexecutando a carga direto no PostgreSQL):
   ```bash
   pgloader data/db/base_cnpj.sqlite "$DATABASE_URL"
   ```
3. **Atualize apenas o `.env`** (zero alteração no código de domínio, serviços ou controllers!):
   ```env
   DATABASE_DRIVER=postgres
   DATABASE_URL=postgresql://usuario:senha@servidor-da-empresa:5432/base_cnpj
   BACKUP_STORAGE_DRIVER=s3
   BACKUP_S3_BUCKET=base-cnpj-backups
   ```
4. **Reinicie o backend NestJS** — o `DatabaseModule` selecionará automaticamente `PostgresDatabaseAdapter` + `PostgresCnpjRepository` + `PostgresAccountantRepository`, e o `BackupModule` passará a usar `PostgresBackupProvider` (`pg_dump`) + `S3CompatibleBackupStorage`.
