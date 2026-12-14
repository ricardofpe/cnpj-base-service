# CNPJ Base Service

Serviço de backend para consulta e manutenção da base nacional de CNPJs.

## Estrutura

- `backend/`: API NestJS, domínio, serviços e adaptadores SQLite/PostgreSQL.
- `database/`: schemas SQL para SQLite e PostgreSQL.
- `scripts/`: carga, enriquecimento, backup e manutenção da base.
- `docs/`: documentação do banco e dos processos de população.

## Desenvolvimento

Requer Node.js 22 ou superior.

```bash
Copy-Item .env.example .env
Set-Location backend
npm install
npm run start:dev
```

A API inicia por padrão na porta `3001`. A configuração SQLite e PostgreSQL está em `.env.example`. Para instruções de carga da base, consulte `docs/DATABASE_POPULATION.md`.
