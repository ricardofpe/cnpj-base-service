import { Inject, Injectable } from '@nestjs/common';
import {
  buildFuzzyStemFtsQuery,
  buildSafeFtsQuery,
  fuzzyRankItems,
} from '../../../application/search/structured-search.parser';
import {
  CallOutcome,
  CallStatus,
  PaginatedResult,
} from '../../../domain/entities/cnpj.entity';
import {
  CommercialInsightSignal,
  CoSocioNetworkNode,
  SocioCompanyLink,
  SocioLinkedAccountant,
  SocioProfileDetail,
  SocioSearchItem,
} from '../../../domain/entities/socio.entity';
import { DatabaseAdapterPort } from '../../../domain/ports/database.port';
import { SocioRepositoryPort } from '../../../domain/ports/socio-repository.port';
import { DATABASE_ADAPTER } from '../../../domain/ports/tokens';
import { classifyCompanyLifecycle, computeDateWindows } from './sql-cnpj.repository';

const SITUACAO_LABELS: Record<string, string> = {
  '01': 'Nula',
  '02': 'Ativa',
  '03': 'Suspensa',
  '04': 'Inapta',
  '08': 'Baixada',
};

const PORTE_LABELS: Record<string, string> = {
  '00': 'Não informado',
  '01': 'Micro Empresa (ME)',
  '03': 'Pequeno Porte (EPP)',
  '05': 'Demais / Médio-Grande',
};

const IDENTIFICADOR_SOCIO_LABELS: Record<string, string> = {
  '1': 'Pessoa Jurídica',
  '2': 'Pessoa Física',
  '3': 'Estrangeiro',
};

const FAIXA_ETARIA_LABELS: Record<string, string> = {
  '0': 'Não se aplica (PJ)',
  '1': '0 a 12 anos',
  '2': '13 a 20 anos',
  '3': '21 a 30 anos',
  '4': '31 a 40 anos',
  '5': '41 a 50 anos',
  '6': '51 a 60 anos',
  '7': '61 a 70 anos',
  '8': '71 a 80 anos',
  '9': 'Mais de 80 anos',
};

export function formatFaixaEtariaLabel(code: string): string {
  return FAIXA_ETARIA_LABELS[String(code || '').trim()] || 'Não informada';
}

export function formatIdentificadorSocioLabel(code: string): string {
  return IDENTIFICADOR_SOCIO_LABELS[String(code || '').trim()] || 'Pessoa Física';
}

function formatPhone(ddd: string | null | undefined, tel: string | null | undefined): string {
  const cleanTel = (tel || '').replace(/\D/g, '');
  if (!cleanTel) return '';
  const cleanDdd = (ddd || '').replace(/\D/g, '');
  return cleanDdd ? `(${cleanDdd}) ${cleanTel}` : cleanTel;
}

function normalizePersonKey(nome: string, cpf: string): string {
  const cleanName = (nome || '').trim().toUpperCase().replace(/\s+/g, ' ');
  const cleanCpf = (cpf || '').trim().toUpperCase();
  return `${cleanName}|${cleanCpf}`;
}

function formatCurrencyBrl(value: number): string {
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL',
    maximumFractionDigits: 0,
  }).format(value || 0);
}

/**
 * Repositório SQL portável (SQLite + PostgreSQL) para inteligência de Pessoas/QSA:
 * busca instantânea nos 14,8M registros de sócios via `socios_fts` + `Fuse.js` e
 * montagem completa do dossiê de pessoa (todas as empresas, rede de co-sócios,
 * contadores vinculados, contatos agregados e oportunidades de e-CNPJ).
 */
@Injectable()
export class SqlSocioRepository implements SocioRepositoryPort {
  private sociosFtsAvailable: boolean | null = null;

  constructor(
    @Inject(DATABASE_ADAPTER) private readonly db: DatabaseAdapterPort,
  ) {}

  private async hasSociosFts(): Promise<boolean> {
    if (this.db.driver !== 'sqlite') return false;
    if (this.sociosFtsAvailable !== null) return this.sociosFtsAvailable;
    const row = await this.db.queryOne<{ name: string }>(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'socios_fts'`,
    );
    this.sociosFtsAvailable = Boolean(row);
    return this.sociosFtsAvailable;
  }

  async searchSocios(params: {
    search?: string;
    page: number;
    pageSize: number;
  }): Promise<PaginatedResult<SocioSearchItem>> {
    const page = Math.max(1, params.page || 1);
    const pageSize = Math.min(50, Math.max(1, params.pageSize || 20));
    const offset = (page - 1) * pageSize;
    const rawSearch = (params.search || '').trim();

    let rawRows: Array<Record<string, unknown>> = [];
    let usedFuzzyFallback = false;

    if (!rawSearch) {
      // Listagem inicial ultrarrápida (<15ms, sem varrer 14,8M linhas):
      // usa os prefixos (cnpj_basico = 8 primeiros dígitos) já indexados em cnpj_accountants.
      rawRows = await this.db.query<Record<string, unknown>>(
        `
        WITH seed_basicos AS (
          SELECT DISTINCT SUBSTR(ca.cnpj, 1, 8) AS cnpj_basico
          FROM cnpj_accountants ca
          LIMIT 160
        )
        SELECT
          s.nome_socio,
          s.cnpj_cpf_socio,
          s.identificador_socio,
          s.faixa_etaria,
          s.cnpj_basico,
          COALESCE(q.descricao, s.qualificacao_socio, '') AS qualificacao_descricao
        FROM socios s
        LEFT JOIN rfb_qualificacoes q ON q.codigo = s.qualificacao_socio
        WHERE s.cnpj_basico IN (SELECT cnpj_basico FROM seed_basicos)
          AND s.nome_socio IS NOT NULL
          AND TRIM(s.nome_socio) <> ''
        LIMIT 500
        `,
      );

      // Fallback para bases de teste sem cnpj_accountants populado
      if (rawRows.length === 0) {
        rawRows = await this.db.query<Record<string, unknown>>(
          `
          SELECT
            s.nome_socio,
            s.cnpj_cpf_socio,
            s.identificador_socio,
            s.faixa_etaria,
            s.cnpj_basico,
            COALESCE(q.descricao, s.qualificacao_socio, '') AS qualificacao_descricao
          FROM socios s
          LEFT JOIN rfb_qualificacoes q ON q.codigo = s.qualificacao_socio
          WHERE s.nome_socio IS NOT NULL AND TRIM(s.nome_socio) <> ''
          LIMIT 400
          `,
        );
      }
    } else if (await this.hasSociosFts()) {
      const ftsQuery = buildSafeFtsQuery(rawSearch);
      if (ftsQuery) {
        rawRows = await this.db.query<Record<string, unknown>>(
          `
          SELECT
            s.nome_socio,
            s.cnpj_cpf_socio,
            s.identificador_socio,
            s.faixa_etaria,
            s.cnpj_basico,
            COALESCE(q.descricao, s.qualificacao_socio, '') AS qualificacao_descricao
          FROM socios s
          LEFT JOIN rfb_qualificacoes q ON q.codigo = s.qualificacao_socio
          WHERE s.rowid IN (
            SELECT rowid FROM socios_fts WHERE socios_fts MATCH ? LIMIT 600
          )
          `,
          [ftsQuery],
        );
      }

      if (rawRows.length === 0) {
        const fuzzyStem = buildFuzzyStemFtsQuery(rawSearch);
        if (fuzzyStem) {
          usedFuzzyFallback = true;
          rawRows = await this.db.query<Record<string, unknown>>(
            `
            SELECT
              s.nome_socio,
              s.cnpj_cpf_socio,
              s.identificador_socio,
              s.faixa_etaria,
              s.cnpj_basico,
              COALESCE(q.descricao, s.qualificacao_socio, '') AS qualificacao_descricao
            FROM socios s
            LEFT JOIN rfb_qualificacoes q ON q.codigo = s.qualificacao_socio
            WHERE s.rowid IN (
              SELECT rowid FROM socios_fts WHERE socios_fts MATCH ? LIMIT 600
            )
            `,
            [fuzzyStem],
          );
        }
      }
    } else {
      const like = `%${rawSearch.toLowerCase()}%`;
      rawRows = await this.db.query<Record<string, unknown>>(
        `
        SELECT
          s.nome_socio,
          s.cnpj_cpf_socio,
          s.identificador_socio,
          s.faixa_etaria,
          s.cnpj_basico,
          COALESCE(q.descricao, s.qualificacao_socio, '') AS qualificacao_descricao
        FROM socios s
        LEFT JOIN rfb_qualificacoes q ON q.codigo = s.qualificacao_socio
        WHERE LOWER(s.nome_socio) LIKE ?
        LIMIT 600
        `,
        [like],
      );
    }

    // Agrupa por pessoa (nome_socio + cnpj_cpf_socio)
    const grouped = new Map<
      string,
      {
        nomeSocio: string;
        cnpjCpfSocio: string;
        identificadorSocio: string;
        faixaEtaria: string;
        qualificacoes: Set<string>;
        basicos: Set<string>;
      }
    >();

    for (const r of rawRows) {
      const nome = String(r.nome_socio || '').trim();
      if (!nome) continue;
      const cpf = String(r.cnpj_cpf_socio || '').trim();
      const key = normalizePersonKey(nome, cpf);
      let entry = grouped.get(key);
      if (!entry) {
        entry = {
          nomeSocio: nome,
          cnpjCpfSocio: cpf,
          identificadorSocio: String(r.identificador_socio || '2'),
          faixaEtaria: String(r.faixa_etaria || ''),
          qualificacoes: new Set<string>(),
          basicos: new Set<string>(),
        };
        grouped.set(key, entry);
      }
      const qual = String(r.qualificacao_descricao || '').trim();
      if (qual) entry.qualificacoes.add(qual);
      const basico = String(r.cnpj_basico || '').trim();
      if (basico) entry.basicos.add(basico);
    }

    let people = Array.from(grouped.values()).map((g) => ({
      nomeSocio: g.nomeSocio,
      cnpjCpfSocio: g.cnpjCpfSocio,
      identificadorSocio: g.identificadorSocio,
      identificadorLabel: formatIdentificadorSocioLabel(g.identificadorSocio),
      faixaEtaria: g.faixaEtaria,
      faixaEtariaLabel: formatFaixaEtariaLabel(g.faixaEtaria),
      qualificacoes: Array.from(g.qualificacoes).slice(0, 3),
      companyCount: g.basicos.size,
      firstBasico: Array.from(g.basicos)[0] || '',
    }));

    if (rawSearch && (usedFuzzyFallback || people.length > 0)) {
      const ranked = fuzzyRankItems(people, rawSearch, ['nomeSocio'], usedFuzzyFallback ? 0.42 : 0.48);
      if (ranked.length > 0) {
        people = ranked;
      } else if (usedFuzzyFallback) {
        people = [];
      }
    } else {
      people.sort((a, b) => b.companyCount - a.companyCount || a.nomeSocio.localeCompare(b.nomeSocio));
    }

    const total = people.length;
    const pageSlice = people.slice(offset, offset + pageSize);

    // Enriquecer apenas os itens da página atual com a empresa principal de exemplo
    const sampleBasicos = Array.from(
      new Set(pageSlice.map((p) => p.firstBasico).filter(Boolean)),
    );
    const sampleMap = new Map<string, { razaoSocial: string; cnpj: string; uf: string }>();

    if (sampleBasicos.length > 0) {
      const placeholders = sampleBasicos.map(() => '?').join(',');
      const compRows = await this.db.query<Record<string, unknown>>(
        `
        SELECT
          e.cnpj_basico,
          e.cnpj,
          e.uf,
          e.identificador_matriz_filial,
          emp.razao_social
        FROM estabelecimentos e
        JOIN empresas emp ON emp.cnpj_basico = e.cnpj_basico
        WHERE e.cnpj_basico IN (${placeholders})
        ORDER BY e.identificador_matriz_filial ASC
        `,
        sampleBasicos,
      );
      for (const row of compRows) {
        const b = String(row.cnpj_basico || '');
        if (!sampleMap.has(b)) {
          sampleMap.set(b, {
            razaoSocial: String(row.razao_social || ''),
            cnpj: String(row.cnpj || ''),
            uf: String(row.uf || ''),
          });
        }
      }
    }

    const items: SocioSearchItem[] = pageSlice.map((p) => {
      const sample = sampleMap.get(p.firstBasico);
      return {
        nomeSocio: p.nomeSocio,
        cnpjCpfSocio: p.cnpjCpfSocio,
        identificadorSocio: p.identificadorSocio,
        identificadorLabel: p.identificadorLabel,
        faixaEtaria: p.faixaEtaria,
        faixaEtariaLabel: p.faixaEtariaLabel,
        qualificacoes: p.qualificacoes,
        companyCount: p.companyCount,
        sampleCompanyName: sample?.razaoSocial || '',
        sampleCnpj: sample?.cnpj || '',
        sampleUf: sample?.uf || '',
      };
    });

    return {
      items,
      total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    };
  }

  /**
   * Monta o dossiê completo de uma pessoa/entidade do QSA cruzando os 14,8M de sócios
   * e 28,65M de CNPJs: todas as empresas em que atua, rede de co-sócios, contadores
   * vinculados, contatos agregados, capital somado e sinais comerciais para e-CNPJ.
   */
  async findSocioProfile(
    rawNomeSocio: string,
    rawCpfCnpj?: string,
  ): Promise<SocioProfileDetail | null> {
    const targetName = (rawNomeSocio || '').trim().replace(/\s+/g, ' ');
    if (!targetName) return null;

    const cleanCpf = (rawCpfCnpj || '').trim();
    const hasSpecificCpf = cleanCpf.length > 0 && cleanCpf !== '***000000**';

    let membershipRows: Array<Record<string, unknown>> = [];

    if (await this.hasSociosFts()) {
      const ftsQuery = buildSafeFtsQuery(targetName);
      if (ftsQuery) {
        const cpfClause = hasSpecificCpf ? `AND s.cnpj_cpf_socio = ?` : '';
        const params: unknown[] = [ftsQuery, targetName.toUpperCase()];
        if (hasSpecificCpf) params.push(cleanCpf);

        membershipRows = await this.db.query<Record<string, unknown>>(
          `
          SELECT
            s.id,
            s.cnpj_basico,
            s.identificador_socio,
            s.nome_socio,
            s.cnpj_cpf_socio,
            s.qualificacao_socio,
            COALESCE(q.descricao, '') AS qualificacao_descricao,
            s.data_entrada_sociedade,
            s.faixa_etaria,
            s.representante_legal,
            s.nome_representante,
            COALESCE(qr.descricao, s.qualificacao_representante, '') AS qualificacao_representante
          FROM socios s
          LEFT JOIN rfb_qualificacoes q ON q.codigo = s.qualificacao_socio
          LEFT JOIN rfb_qualificacoes qr ON qr.codigo = s.qualificacao_representante
          WHERE s.rowid IN (
            SELECT rowid FROM socios_fts WHERE socios_fts MATCH ? LIMIT 800
          )
            AND UPPER(TRIM(s.nome_socio)) = ?
            ${cpfClause}
          LIMIT 150
          `,
          params,
        );
      }
    }

    // Fallback (PostgreSQL ou SQLite sem FTS / nomes com caracteres especiais)
    if (membershipRows.length === 0) {
      const cpfClause = hasSpecificCpf ? `AND s.cnpj_cpf_socio = ?` : '';
      const params: unknown[] = [targetName.toUpperCase()];
      if (hasSpecificCpf) params.push(cleanCpf);

      membershipRows = await this.db.query<Record<string, unknown>>(
        `
        SELECT
          s.id,
          s.cnpj_basico,
          s.identificador_socio,
          s.nome_socio,
          s.cnpj_cpf_socio,
          s.qualificacao_socio,
          COALESCE(q.descricao, '') AS qualificacao_descricao,
          s.data_entrada_sociedade,
          s.faixa_etaria,
          s.representante_legal,
          s.nome_representante,
          COALESCE(qr.descricao, s.qualificacao_representante, '') AS qualificacao_representante
        FROM socios s
        LEFT JOIN rfb_qualificacoes q ON q.codigo = s.qualificacao_socio
        LEFT JOIN rfb_qualificacoes qr ON qr.codigo = s.qualificacao_representante
        WHERE UPPER(TRIM(s.nome_socio)) = ?
          ${cpfClause}
        LIMIT 150
        `,
        params,
      );
    }

    if (membershipRows.length === 0) return null;

    const firstRow = membershipRows[0];
    const resolvedName = String(firstRow.nome_socio || targetName).trim();
    const resolvedCpf = String(firstRow.cnpj_cpf_socio || cleanCpf || '').trim();
    const resolvedIdent = String(firstRow.identificador_socio || '2').trim();
    const resolvedFaixa = String(firstRow.faixa_etaria || '').trim();
    const resolvedRepLegal = String(firstRow.representante_legal || '').trim();
    const resolvedNomeRep = String(firstRow.nome_representante || '').trim();
    const resolvedQualRep = String(firstRow.qualificacao_representante || '').trim();

    const membershipByBasico = new Map<
      string,
      {
        qualificacaoCodigo: string;
        qualificacaoDescricao: string;
        dataEntradaSociedade: string;
      }
    >();

    for (const r of membershipRows) {
      const basico = String(r.cnpj_basico || '').trim();
      if (!basico) continue;
      if (!membershipByBasico.has(basico)) {
        membershipByBasico.set(basico, {
          qualificacaoCodigo: String(r.qualificacao_socio || ''),
          qualificacaoDescricao: String(r.qualificacao_descricao || ''),
          dataEntradaSociedade: String(r.data_entrada_sociedade || ''),
        });
      }
    }

    const distinctBasicos = Array.from(membershipByBasico.keys()).slice(0, 120);
    const basicoPlaceholders = distinctBasicos.map(() => '?').join(',');

    // 1) Carrega todos os estabelecimentos (Matriz + Filiais) das empresas da pessoa
    const estRows = await this.db.query<Record<string, unknown>>(
      `
      SELECT
        e.cnpj,
        e.cnpj_basico,
        e.identificador_matriz_filial,
        emp.razao_social,
        e.nome_fantasia,
        e.situacao_cadastral,
        e.data_inicio_atividade,
        e.cnae_fiscal_principal,
        cnae.descricao AS cnae_descricao,
        e.uf,
        mun.descricao AS municipio_nome,
        e.bairro,
        e.cep,
        emp.capital_social,
        emp.porte_empresa,
        s.opcao_simples,
        s.opcao_mei,
        e.ddd1,
        e.telefone1,
        e.ddd2,
        e.telefone2,
        e.correio_eletronico,
        e.has_phone,
        e.has_email,
        e.call_status,
        e.call_priority_score,
        e.last_called_at,
        e.next_callback_at,
        acc.id AS accountant_id,
        acc.nome AS accountant_nome,
        acc.escritorio AS accountant_escritorio,
        acc.crc AS accountant_crc,
        acc.telefone AS accountant_telefone,
        acc.whatsapp AS accountant_whatsapp,
        acc.email AS accountant_email,
        acc.origem AS accountant_origem,
        acc.confianca AS accountant_confianca,
        acc.observacoes AS accountant_observacoes
      FROM estabelecimentos e
      JOIN empresas emp ON emp.cnpj_basico = e.cnpj_basico
      LEFT JOIN simples s ON s.cnpj_basico = e.cnpj_basico
      LEFT JOIN rfb_cnaes cnae ON cnae.codigo = e.cnae_fiscal_principal
      LEFT JOIN rfb_municipios mun ON mun.codigo = e.municipio_codigo
      LEFT JOIN cnpj_accountants ca ON ca.cnpj = e.cnpj AND ca.is_primary = 1
      LEFT JOIN accountants acc ON acc.id = ca.accountant_id
      WHERE e.cnpj_basico IN (${basicoPlaceholders})
      ORDER BY e.identificador_matriz_filial ASC, emp.capital_social DESC, e.data_inicio_atividade DESC
      LIMIT 200
      `,
      distinctBasicos,
    );

    // 2) Carrega todos os co-sócios das mesmas empresas (usa idx_socios_basico)
    const allSociosRows = await this.db.query<Record<string, unknown>>(
      `
      SELECT
        s.cnpj_basico,
        s.nome_socio,
        s.cnpj_cpf_socio,
        s.identificador_socio,
        s.faixa_etaria,
        COALESCE(q.descricao, s.qualificacao_socio, '') AS qualificacao_descricao
      FROM socios s
      LEFT JOIN rfb_qualificacoes q ON q.codigo = s.qualificacao_socio
      WHERE s.cnpj_basico IN (${basicoPlaceholders})
      LIMIT 1000
      `,
      distinctBasicos,
    );

    const razaoByBasico = new Map<string, string>();
    for (const r of estRows) {
      const b = String(r.cnpj_basico || '');
      if (b && !razaoByBasico.has(b)) {
        razaoByBasico.set(b, String(r.razao_social || ''));
      }
    }

    const selfKey = normalizePersonKey(resolvedName, resolvedCpf);
    const coSocioCountByBasico = new Map<string, number>();
    const coSocioMap = new Map<
      string,
      {
        nomeSocio: string;
        cnpjCpfSocio: string;
        identificadorSocio: string;
        faixaEtaria: string;
        qualificacoes: Set<string>;
        sharedBasicos: Set<string>;
      }
    >();

    for (const sr of allSociosRows) {
      const name = String(sr.nome_socio || '').trim();
      if (!name) continue;
      const cpf = String(sr.cnpj_cpf_socio || '').trim();
      const key = normalizePersonKey(name, cpf);
      const isSelf =
        key === selfKey ||
        (name.toUpperCase() === resolvedName.toUpperCase() &&
          (!hasSpecificCpf || !cpf || cpf === resolvedCpf));
      if (isSelf) continue;

      const basico = String(sr.cnpj_basico || '').trim();
      coSocioCountByBasico.set(basico, (coSocioCountByBasico.get(basico) || 0) + 1);

      let node = coSocioMap.get(key);
      if (!node) {
        node = {
          nomeSocio: name,
          cnpjCpfSocio: cpf,
          identificadorSocio: String(sr.identificador_socio || '2'),
          faixaEtaria: String(sr.faixa_etaria || ''),
          qualificacoes: new Set<string>(),
          sharedBasicos: new Set<string>(),
        };
        coSocioMap.set(key, node);
      }
      const qDesc = String(sr.qualificacao_descricao || '').trim();
      if (qDesc) node.qualificacoes.add(qDesc);
      if (basico) node.sharedBasicos.add(basico);
    }

    const coSocios: CoSocioNetworkNode[] = Array.from(coSocioMap.values())
      .map((n) => ({
        nomeSocio: n.nomeSocio,
        cnpjCpfSocio: n.cnpjCpfSocio,
        identificadorSocio: n.identificadorSocio,
        faixaEtaria: n.faixaEtaria,
        faixaEtariaLabel: formatFaixaEtariaLabel(n.faixaEtaria),
        qualificacoes: Array.from(n.qualificacoes).slice(0, 4),
        sharedCompaniesCount: n.sharedBasicos.size,
        sharedCompanyNames: Array.from(n.sharedBasicos)
          .map((b) => razaoByBasico.get(b) || b)
          .slice(0, 4),
        sharedCnpjBasicos: Array.from(n.sharedBasicos).slice(0, 12),
      }))
      .sort(
        (a, b) =>
          b.sharedCompaniesCount - a.sharedCompaniesCount ||
          a.nomeSocio.localeCompare(b.nomeSocio),
      )
      .slice(0, 60);

    // 3) Monta empresas + métricas agregadas sem duplicar capital social entre matriz e filiais
    const windows = computeDateWindows();
    const seenCapitalBasicos = new Set<string>();
    const seenRegimeBasicos = new Set<string>();
    const stateMap = new Map<string, number>();
    const cnaeMap = new Map<string, { descricao: string; count: number }>();
    const roleMap = new Map<string, number>();
    const phoneSet = new Set<string>();
    const emailSet = new Set<string>();

    let activeEstablishments = 0;
    let totalCapitalSocial = 0;
    let nearing1YearCount = 0;
    let under1YearCount = 0;
    let anniversary45dCount = 0;
    let calledCnpjsCount = 0;
    let simplesCount = 0;
    let meiCount = 0;
    let presumidoRealCount = 0;
    let earliestEntryDate: string | null = null;

    for (const m of membershipByBasico.values()) {
      const role = m.qualificacaoDescricao || m.qualificacaoCodigo || 'Sócio';
      roleMap.set(role, (roleMap.get(role) || 0) + 1);
      if (
        m.dataEntradaSociedade &&
        m.dataEntradaSociedade.length === 8 &&
        (!earliestEntryDate || m.dataEntradaSociedade < earliestEntryDate)
      ) {
        earliestEntryDate = m.dataEntradaSociedade;
      }
    }

    const companies: SocioCompanyLink[] = estRows.map((r) => {
      const cnpj = String(r.cnpj);
      const basico = String(r.cnpj_basico || '');
      const sit = String(r.situacao_cadastral || '');
      const porte = String(r.porte_empresa || '');
      const dataInicio = String(r.data_inicio_atividade || '');
      const lifecycle = classifyCompanyLifecycle(dataInicio, windows);
      const tel1 = formatPhone(String(r.ddd1 || ''), String(r.telefone1 || ''));
      const tel2 = formatPhone(String(r.ddd2 || ''), String(r.telefone2 || ''));
      const email = String(r.correio_eletronico || '').trim();
      const capital = Number(r.capital_social ?? 0);
      const simples = String(r.opcao_simples || 'N');
      const mei = String(r.opcao_mei || 'N');
      const callStatus = String(r.call_status || 'nao_contatado') as CallStatus;
      const identMf = String(r.identificador_matriz_filial || '1');
      const membership = membershipByBasico.get(basico);

      if (sit === '02') activeEstablishments += 1;
      if (!seenCapitalBasicos.has(basico)) {
        seenCapitalBasicos.add(basico);
        totalCapitalSocial += capital;
      }
      if (!seenRegimeBasicos.has(basico)) {
        seenRegimeBasicos.add(basico);
        if (mei === 'S') meiCount += 1;
        else if (simples === 'S') simplesCount += 1;
        else presumidoRealCount += 1;
      }
      if (lifecycle.lifecycleStage === 'nearing_1y') nearing1YearCount += 1;
      if (
        lifecycle.lifecycleStage === 'brand_new_90d' ||
        lifecycle.lifecycleStage === 'nearing_1y' ||
        lifecycle.lifecycleStage === 'under_1y'
      ) {
        under1YearCount += 1;
      }
      if (lifecycle.lifecycleStage === 'anniversary_window') anniversary45dCount += 1;
      if (callStatus !== 'nao_contatado') calledCnpjsCount += 1;

      const uf = String(r.uf || '');
      if (uf) stateMap.set(uf, (stateMap.get(uf) || 0) + 1);

      const cnaeCode = String(r.cnae_fiscal_principal || '');
      if (cnaeCode) {
        const cur = cnaeMap.get(cnaeCode);
        cnaeMap.set(cnaeCode, {
          descricao: String(r.cnae_descricao || cnaeCode),
          count: (cur?.count || 0) + 1,
        });
      }

      if (tel1) phoneSet.add(tel1);
      if (tel2) phoneSet.add(tel2);
      if (email) emailSet.add(email.toLowerCase());

      const accId = r.accountant_id ? Number(r.accountant_id) : null;
      const accOrigem = String(r.accountant_origem || '');
      const enrichmentStatus = accId
        ? accOrigem === 'manual' || accOrigem === 'csv_import'
          ? ('enriquecido_manual' as const)
          : ('detectado_rfb' as const)
        : ('nao_enriquecido' as const);

      return {
        cnpj,
        cnpjBasico: basico,
        identificadorMatrizFilial: identMf,
        matrizFilialLabel: identMf === '2' ? 'FILIAL' : 'MATRIZ',
        razaoSocial: String(r.razao_social || ''),
        nomeFantasia: String(r.nome_fantasia || ''),
        situacaoCadastral: sit,
        situacaoLabel: SITUACAO_LABELS[sit] || sit || 'Desconhecida',
        dataInicioAtividade: dataInicio,
        ageMonths: lifecycle.ageMonths,
        lifecycleStage: lifecycle.lifecycleStage,
        salesTriggerLabel: lifecycle.salesTriggerLabel,
        cnaePrincipal: cnaeCode,
        cnaeDescricao: String(r.cnae_descricao || ''),
        uf,
        municipio: String(r.municipio_nome || ''),
        bairro: String(r.bairro || ''),
        cep: String(r.cep || ''),
        capitalSocial: capital,
        porteEmpresa: porte,
        porteLabel: PORTE_LABELS[porte] || porte || 'Não informado',
        opcaoSimples: simples,
        opcaoMei: mei,
        telefonePrincipal: tel1,
        telefoneSecundario: tel2,
        email,
        hasPhone: Number(r.has_phone) === 1,
        hasEmail: Number(r.has_email) === 1,
        callStatus,
        callPriorityScore: Number(r.call_priority_score ?? 0),
        enrichmentStatus,
        lastCalledAt: r.last_called_at ? String(r.last_called_at) : null,
        nextCallbackAt: r.next_callback_at ? String(r.next_callback_at) : null,
        accountant: accId
          ? {
              id: accId,
              nome: String(r.accountant_nome || ''),
              escritorio: String(r.accountant_escritorio || ''),
              crc: String(r.accountant_crc || ''),
              telefone: String(r.accountant_telefone || ''),
              whatsapp: String(r.accountant_whatsapp || ''),
              email: String(r.accountant_email || ''),
              origem: accOrigem,
              confianca: Number(r.accountant_confianca ?? 50),
              observacoes: String(r.accountant_observacoes || ''),
            }
          : null,
        qualificacaoCodigo: membership?.qualificacaoCodigo || '',
        qualificacaoDescricao: membership?.qualificacaoDescricao || '',
        dataEntradaSociedade: membership?.dataEntradaSociedade || '',
        coSocioCount: coSocioCountByBasico.get(basico) || 0,
      };
    });

    // 4) Contadores vinculados às empresas deste sócio + histórico de ligações recente
    const allCnpjs = companies.map((c) => c.cnpj).slice(0, 150);
    let linkedAccountants: SocioLinkedAccountant[] = [];
    let recentCallLogs: SocioProfileDetail['recentCallLogs'] = [];

    if (allCnpjs.length > 0) {
      const cnpjPlaceholders = allCnpjs.map(() => '?').join(',');
      const accRows = await this.db.query<Record<string, unknown>>(
        `
        SELECT
          a.id,
          a.nome,
          a.escritorio,
          a.telefone,
          a.email,
          a.origem,
          a.confianca,
          ca.cnpj
        FROM cnpj_accountants ca
        JOIN accountants a ON a.id = ca.accountant_id
        WHERE ca.cnpj IN (${cnpjPlaceholders})
        ORDER BY a.confianca DESC
        LIMIT 200
        `,
        allCnpjs,
      );

      const accGrouped = new Map<
        number,
        {
          id: number;
          nome: string;
          escritorio: string;
          telefone: string;
          email: string;
          origem: string;
          confianca: number;
          cnpjs: Set<string>;
        }
      >();
      for (const a of accRows) {
        const id = Number(a.id);
        let cur = accGrouped.get(id);
        if (!cur) {
          cur = {
            id,
            nome: String(a.nome || ''),
            escritorio: String(a.escritorio || ''),
            telefone: String(a.telefone || ''),
            email: String(a.email || ''),
            origem: String(a.origem || 'manual'),
            confianca: Number(a.confianca ?? 50),
            cnpjs: new Set<string>(),
          };
          accGrouped.set(id, cur);
        }
        cur.cnpjs.add(String(a.cnpj));
      }

      linkedAccountants = Array.from(accGrouped.values())
        .map((a) => ({
          id: a.id,
          nome: a.nome,
          escritorio: a.escritorio,
          telefone: a.telefone,
          email: a.email,
          origem: a.origem,
          confianca: a.confianca,
          sharedCompaniesCount: a.cnpjs.size,
          sharedCnpjs: Array.from(a.cnpjs).slice(0, 12),
        }))
        .sort((a, b) => b.sharedCompaniesCount - a.sharedCompaniesCount || b.confianca - a.confianca)
        .slice(0, 25);

      const logRows = await this.db.query<Record<string, unknown>>(
        `
        SELECT *
        FROM call_logs
        WHERE cnpj IN (${cnpjPlaceholders})
        ORDER BY created_at DESC, id DESC
        LIMIT 15
        `,
        allCnpjs,
      );

      recentCallLogs = logRows.map((l) => ({
        id: Number(l.id),
        cnpj: String(l.cnpj),
        accountantId: l.accountant_id ? Number(l.accountant_id) : null,
        outcome: String(l.outcome) as CallOutcome,
        contactedPerson: String(l.contacted_person || ''),
        phoneUsed: String(l.phone_used || ''),
        notes: String(l.notes || ''),
        nextCallbackAt: l.next_callback_at ? String(l.next_callback_at) : null,
        createdBy: String(l.created_by || 'comercial'),
        createdAt: String(l.created_at || ''),
      }));
    }

    // 5) Síntese de insights comerciais práticos para a equipe de vendas Notorium
    const commercialSignals: CommercialInsightSignal[] = [];
    const totalCompanies = distinctBasicos.length;
    const renewalTotal = nearing1YearCount + anniversary45dCount;

    if (totalCompanies >= 2) {
      commercialSignals.push({
        kind: 'opportunity',
        title: `Decisor Multi-Empresa (${totalCompanies} empresas / ${companies.length} CNPJs)`,
        detail: `Oportunidade de combo e-CNPJ + e-CPF para o grupo econômico (capital somado de ${formatCurrencyBrl(totalCapitalSocial)}).`,
      });
    } else {
      commercialSignals.push({
        kind: 'profile',
        title: `${companies.length} estabelecimento${companies.length === 1 ? '' : 's'} ativo${companies.length === 1 ? '' : 's'} vinculado${companies.length === 1 ? '' : 's'}`,
        detail: `Capital social registrado de ${formatCurrencyBrl(totalCapitalSocial)}${earliestEntryDate ? ` · No QSA desde ${earliestEntryDate.slice(0, 4)}` : ''}.`,
      });
    }

    if (renewalTotal > 0 || under1YearCount > 0) {
      commercialSignals.push({
        kind: 'opportunity',
        title: `Janela de Certificação A1/A3 Aberta`,
        detail: `${nearing1YearCount} prestes a 1 ano, ${under1YearCount} com menos de 1 ano e ${anniversary45dCount} em janela de aniversário (±45d).`,
      });
    }

    if (coSocios.length > 0 || linkedAccountants.length > 0) {
      commercialSignals.push({
        kind: 'network',
        title: `Rede Societária & Contábil Mapeada`,
        detail: `${coSocios.length} co-sócio${coSocios.length === 1 ? '' : 's'} em comum e ${linkedAccountants.length} contador${linkedAccountants.length === 1 ? '' : 'es'} vinculado${linkedAccountants.length === 1 ? '' : 's'} às empresas do grupo.`,
      });
    }

    return {
      nomeSocio: resolvedName,
      cnpjCpfSocio: resolvedCpf,
      identificadorSocio: resolvedIdent,
      identificadorLabel: formatIdentificadorSocioLabel(resolvedIdent),
      faixaEtaria: resolvedFaixa,
      faixaEtariaLabel: formatFaixaEtariaLabel(resolvedFaixa),
      representanteLegal: resolvedRepLegal,
      nomeRepresentante: resolvedNomeRep,
      qualificacaoRepresentante: resolvedQualRep,
      insights: {
        totalCompanies,
        totalEstablishments: companies.length,
        activeEstablishments,
        totalCapitalSocial,
        nearing1YearCount,
        under1YearCount,
        anniversary45dCount,
        calledCnpjsCount,
        simplesCount,
        meiCount,
        presumidoRealCount,
        earliestEntryDate,
        coSociosCount: coSocios.length,
        linkedAccountantsCount: linkedAccountants.length,
        statesBreakdown: Array.from(stateMap.entries())
          .map(([uf, count]) => ({ uf, count }))
          .sort((a, b) => b.count - a.count),
        topCnaes: Array.from(cnaeMap.entries())
          .map(([codigo, v]) => ({ codigo, descricao: v.descricao, count: v.count }))
          .sort((a, b) => b.count - a.count)
          .slice(0, 6),
        rolesBreakdown: Array.from(roleMap.entries())
          .map(([qualificacao, count]) => ({ qualificacao, count }))
          .sort((a, b) => b.count - a.count),
        contactPhones: Array.from(phoneSet).slice(0, 12),
        contactEmails: Array.from(emailSet).slice(0, 12),
        commercialSignals,
      },
      companies,
      coSocios,
      linkedAccountants,
      recentCallLogs,
    };
  }
}
