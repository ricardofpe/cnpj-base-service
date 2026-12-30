# CNPJ Base Service

Serviço de backend para consulta e manutenção da base nacional de CNPJs.

## Estrutura

- `backend/`: API NestJS, domínio, serviços e adaptadores SQLite/PostgreSQL.
- `database/`: schemas SQL para SQLite e PostgreSQL.
- `scripts/`: carga, enriquecimento, backup e manutenção da base.
- `docs/`: documentação do banco e dos processos de população.

## Desenvolvimento

Requer Node.js 22 ou superior. Os scripts de carga funcionam em Linux e Windows e leem ZIPs em streaming, sem depender do executável `unzip`.

```bash
# Instalar dependências do backend
npm --prefix backend install

# Baixar o snapshot completo mais recente da Receita
node scripts/download-rfb.mjs --month latest --preset full

# Primeira carga do banco (substitui o arquivo SQLite local)
node scripts/populate-national-db.mjs --raw-dir data/raw/2026-12 --month 2026-12 --db data/db/base_cnpj.sqlite

# Atualizar um banco já carregado após baixar a nova competência
node scripts/populate-national-db.mjs --raw-dir data/raw/2027-01 --month 2027-01 --db data/db/base_cnpj.sqlite --incremental

# Iniciar a API
npm --prefix backend run start:dev
```

A API inicia por padrão na porta `3001`, com a documentação interativa do Swagger em `http://localhost:3001/api/docs`. A configuração SQLite e PostgreSQL está em `.env.example`. A competência `latest` é resolvida pela listagem WebDAV da Receita; o diretório de saída é `data/raw/<competência>`. Para detalhes do modo incremental e da carga inicial, consulte `docs/DATABASE_POPULATION.md`.
