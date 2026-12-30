import { Inject, Injectable } from '@nestjs/common';
import {
  AccountantSummary,
  CallLogRecord,
  CallStatus,
  CnpjDetail,
  CnpjListItem,
  CnpjSearchFilter,
  EnrichmentStatus,
  FilterOptions,
  LifecycleStage,
  PaginatedResult,
  ProspectStats,
  SecondaryCnae,
  SocioRecord,
} from '../../domain/entities/cnpj.entity';
import { CreateCallLogInput } from '../../../accountants/domain/entities/accountant.entity';
import { CnpjRepositoryPort } from '../../domain/ports/cnpj-repository.port';
import { DatabaseAdapterPort } from '../../../domain/ports/database.port';
import { ExternalCnpjSnapshot } from '../../domain/ports/external-cnpj.port';
import { DATABASE_ADAPTER } from '../../../domain/ports/tokens';
import {
  ParsedStructuredSearch,
  buildEmailFtsQuery,
  buildFuzzyStemFtsQuery,
  buildSafeFtsQuery,
  fuzzyRankItems,
  parseStructuredSearch,
} from '../../application/helpers/structured-search.parser';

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

function formatPhone(ddd: string | null | undefined, tel: string | null | undefined): string {
  const cleanTel = (tel || '').replace(/\D/g, '');
  if (!cleanTel) return '';
  const cleanDdd = (ddd || '').replace(/\D/g, '');
  return cleanDdd ? `(${cleanDdd}) ${cleanTel}` : cleanTel;
}

export function formatCnaeCode(code: string | null | undefined): string {
  const digits = String(code || '').replace(/\D/g, '');
  if (!digits) return '';
  const padded = digits.padStart(7, '0').slice(0, 7);
  if (padded === '0000000') return '';
  return `${padded.slice(0, 2)}.${padded.slice(2, 4)}-${padded.slice(4, 5)}-${padded.slice(5, 7)}`;
}

export function formatNaturezaCode(code: string | null | undefined): string {
  const digits = String(code || '').replace(/\D/g, '');
  if (!digits) return '';
  const padded = digits.padStart(4, '0').slice(0, 4);
  if (padded === '0000') return '';
  return `${padded.slice(0, 3)}-${padded.slice(3, 4)}`;
}





export function buildFtsPrefixQuery(raw: string): string {
  return buildSafeFtsQuery(raw);
}

function mapOutcomeToCallStatus(outcome: CreateCallLogInput['outcome']): CallStatus {
  switch (outcome) {
    case 'contato_contador':
      return 'contato_contador';
    case 'interessado':
      return 'interessado';
    case 'callback':
      return 'callback';
    case 'descartado':
      return 'descartado';
    case 'convertido':
      return 'convertido';
    case 'contato_socio':
      return 'interessado';
    default:
      return 'tentativa';
  }
}

function deriveEnrichmentStatus(accountant: AccountantSummary | null): EnrichmentStatus {
  if (!accountant) return 'nao_enriquecido';
  if (accountant.origem === 'manual' || accountant.origem === 'csv_import') {
    return 'enriquecido_manual';
  }
  return 'detectado_rfb';
}

function toYyyymmdd(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}${m}${d}`;
}

function addDays(base: Date, days: number): Date {
  const copy = new Date(base.getTime());
  copy.setDate(copy.getDate() + days);
  return copy;
}

export function computeDateWindows(now: Date = new Date()): {
  todayStr: string;
  minus90d: string;
  minus1y: string;
  nearing1yStart: string;
  nearing1yEnd: string;
  annivStartMmdd: string;
  annivEndMmdd: string;
  annivWrapsYear: boolean;
} {
  const minus90d = toYyyymmdd(addDays(now, -90));
  const minus1y = toYyyymmdd(addDays(now, -365));
  const nearing1yStart = toYyyymmdd(addDays(now, -365));
  const nearing1yEnd = toYyyymmdd(addDays(now, -270));

  const annivStart = toYyyymmdd(now).slice(4, 8);
  const annivEnd = toYyyymmdd(addDays(now, 45)).slice(4, 8);
  return {
    todayStr: toYyyymmdd(now),
    minus90d,
    minus1y,
    nearing1yStart,
    nearing1yEnd,
    annivStartMmdd: annivStart,
    annivEndMmdd: annivEnd,
    annivWrapsYear: annivEnd < annivStart,
  };
}

export function classifyCompanyLifecycle(
  dataInicioAtividade: string,
  windows = computeDateWindows(),
): { ageMonths: number | null; lifecycleStage: LifecycleStage; salesTriggerLabel: string } {
  if (!dataInicioAtividade || dataInicioAtividade.length !== 8) {
    return {
      ageMonths: null,
      lifecycleStage: 'mature',
      salesTriggerLabel: 'Data de abertura não informada',
    };
  }

  const y = Number(dataInicioAtividade.slice(0, 4));
  const m = Number(dataInicioAtividade.slice(4, 6)) - 1;
  const d = Number(dataInicioAtividade.slice(6, 8));
  const opened = new Date(y, m, d);
  const now = new Date();
  const diffDays = Math.max(0, Math.floor((now.getTime() - opened.getTime()) / (1000 * 60 * 60 * 24)));
  const ageMonths = Math.floor(diffDays / 30.4375);

  if (dataInicioAtividade >= windows.minus90d) {
    return {
      ageMonths,
      lifecycleStage: 'brand_new_90d',
      salesTriggerLabel: `Empresa aberta há ${diffDays} dia${diffDays === 1 ? '' : 's'}`,
    };
  }
  if (
    dataInicioAtividade >= windows.nearing1yStart &&
    dataInicioAtividade <= windows.nearing1yEnd
  ) {
    const daysTo1y = Math.max(1, 365 - diffDays);
    return {
      ageMonths,
      lifecycleStage: 'nearing_1y',
      salesTriggerLabel: `Completa 1 ano de atividade em aproximadamente ${daysTo1y} dias`,
    };
  }
  if (dataInicioAtividade >= windows.minus1y) {
    return {
      ageMonths,
      lifecycleStage: 'under_1y',
      salesTriggerLabel: `Empresa em atividade há ${ageMonths} meses`,
    };
  }

  const mmdd = dataInicioAtividade.slice(4, 8);
  const inAnniv = windows.annivWrapsYear
    ? mmdd >= windows.annivStartMmdd || mmdd <= windows.annivEndMmdd
    : mmdd >= windows.annivStartMmdd && mmdd <= windows.annivEndMmdd;

  if (inAnniv) {
    const years = Math.max(1, Math.round(diffDays / 365));
    return {
      ageMonths,
      lifecycleStage: 'anniversary_window',
      salesTriggerLabel: `Aniversário de atividade: ${years} anos`,
    };
  }

  const years = Math.floor(ageMonths / 12);
  return {
    ageMonths,
    lifecycleStage: 'mature',
    salesTriggerLabel: years >= 1 ? `${years} ano${years > 1 ? 's' : ''} em atividade` : 'Empresa ativa',
  };
}





@Injectable()
export class SqlCnpjRepository implements CnpjRepositoryPort {
  private ftsSupport: { core: boolean; email: boolean } | null = null;

  constructor(
    @Inject(DATABASE_ADAPTER) private readonly db: DatabaseAdapterPort,
  ) {}

  private async getFtsSupport(): Promise<{ core: boolean; email: boolean }> {
    if (this.db.driver !== 'sqlite') return { core: false, email: false };
    if (this.ftsSupport !== null) return this.ftsSupport;
    try {
      const rows = await this.db.query<{ name: string }>(
        `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('empresas_fts', 'fantasia_fts', 'socios_fts', 'email_fts')`,
      );
      const names = new Set(rows.map((r) => r.name));
      this.ftsSupport = {
        core: names.has('empresas_fts') && names.has('fantasia_fts') && names.has('socios_fts'),
        email: names.has('email_fts'),
      };
    } catch {
      this.ftsSupport = { core: false, email: false };
    }
    return this.ftsSupport;
  }

  private intersectSets(current: Set<string> | null, next: Set<string>): Set<string> {
    if (current === null) return new Set(next);
    const out = new Set<string>();
    for (const v of current) {
      if (next.has(v)) out.add(v);
    }
    return out;
  }

  private async searchEmailsByTerm(
    emailTerm: string,
    hasEmailFts: boolean,
    matchedEmailByCnpj: Map<string, string>,
  ): Promise<{ basicos: Set<string>; cnpjs: Set<string> }> {
    const clean = emailTerm.trim().toLowerCase();
    const basicos = new Set<string>();
    const cnpjs = new Set<string>();
    if (!clean) return { basicos, cnpjs };

    let rows: Array<{ cnpj: string; cnpj_basico: string; correio_eletronico: string }> = [];

    if (hasEmailFts) {
      const ftsQ = buildEmailFtsQuery(clean);
      if (ftsQ) {
        rows = await this.db.query<{
          cnpj: string;
          cnpj_basico: string;
          correio_eletronico: string;
        }>(
          `
          SELECT e.cnpj, e.cnpj_basico, e.correio_eletronico
          FROM email_fts f
          CROSS JOIN estabelecimentos e ON e.rowid = f.rowid
          WHERE email_fts MATCH ?
          LIMIT 400
          `,
          [ftsQ],
        );
      }
      if (rows.length === 0) {
        const stemQ = buildFuzzyStemFtsQuery(clean);
        if (stemQ) {
          rows = await this.db.query<{
            cnpj: string;
            cnpj_basico: string;
            correio_eletronico: string;
          }>(
            `
            SELECT e.cnpj, e.cnpj_basico, e.correio_eletronico
            FROM email_fts f
            CROSS JOIN estabelecimentos e ON e.rowid = f.rowid
            WHERE email_fts MATCH ?
            LIMIT 600
            `,
            [stemQ],
          );
        }
      }
    } else {
      rows = await this.db.query<{
        cnpj: string;
        cnpj_basico: string;
        correio_eletronico: string;
      }>(
        `SELECT cnpj, cnpj_basico, correio_eletronico FROM estabelecimentos WHERE LOWER(correio_eletronico) LIKE ? LIMIT 400`,
        [`%${clean}%`],
      );
    }

    if (rows.length === 0) return { basicos, cnpjs };

     
    const exactSuffix = rows.filter((r) =>
      String(r.correio_eletronico || '').toLowerCase().includes(clean),
    );
    const ranked =
      exactSuffix.length > 0
        ? exactSuffix
        : fuzzyRankItems(rows, clean, ['correio_eletronico'], 0.38);

    for (const r of ranked) {
      basicos.add(String(r.cnpj_basico));
      cnpjs.add(String(r.cnpj));
      if (r.correio_eletronico) {
        matchedEmailByCnpj.set(String(r.cnpj), String(r.correio_eletronico));
      }
    }
    return { basicos, cnpjs };
  }

  private async searchSociosByTerm(
    socioTerm: string,
    hasCoreFts: boolean,
    restrictBasicos: Set<string> | null,
    matchedSocioByBasico: Map<string, string>,
  ): Promise<Set<string>> {
    const clean = socioTerm.trim();
    const out = new Set<string>();
    if (!clean) return out;

    let rows: Array<{ cnpj_basico: string; nome_socio: string }> = [];

     
     
    if (restrictBasicos && restrictBasicos.size > 0 && restrictBasicos.size <= 400) {
      const list = Array.from(restrictBasicos);
      const ph = list.map(() => '?').join(',');
      rows = await this.db.query<{ cnpj_basico: string; nome_socio: string }>(
        `SELECT cnpj_basico, nome_socio FROM socios WHERE cnpj_basico IN (${ph})`,
        list,
      );
      const ranked = fuzzyRankItems(rows, clean, ['nome_socio'], 0.4);
      for (const r of ranked) {
        const b = String(r.cnpj_basico);
        out.add(b);
        if (!matchedSocioByBasico.has(b) && r.nome_socio) {
          matchedSocioByBasico.set(b, String(r.nome_socio));
        }
      }
      return out;
    }

    if (hasCoreFts) {
      const ftsQ = buildSafeFtsQuery(clean);
      if (ftsQ) {
        rows = await this.db.query<{ cnpj_basico: string; nome_socio: string }>(
          `
          SELECT s.cnpj_basico, s.nome_socio
          FROM socios_fts f
          CROSS JOIN socios s ON s.id = f.rowid
          WHERE socios_fts MATCH ?
          LIMIT 400
          `,
          [ftsQ],
        );
      }
      if (rows.length === 0) {
        const stemQ = buildFuzzyStemFtsQuery(clean);
        if (stemQ) {
          const stemRows = await this.db.query<{ cnpj_basico: string; nome_socio: string }>(
            `
            SELECT s.cnpj_basico, s.nome_socio
            FROM socios_fts f
            CROSS JOIN socios s ON s.id = f.rowid
            WHERE socios_fts MATCH ?
            LIMIT 600
            `,
            [stemQ],
          );
          rows = fuzzyRankItems(stemRows, clean, ['nome_socio'], 0.38);
        }
      }
    } else {
      rows = await this.db.query<{ cnpj_basico: string; nome_socio: string }>(
        `SELECT cnpj_basico, nome_socio FROM socios WHERE LOWER(nome_socio) LIKE ? LIMIT 400`,
        [`%${clean.toLowerCase()}%`],
      );
    }

    for (const r of rows) {
      const b = String(r.cnpj_basico);
      out.add(b);
      if (!matchedSocioByBasico.has(b) && r.nome_socio) {
        matchedSocioByBasico.set(b, String(r.nome_socio));
      }
    }
    return out;
  }

  private async searchEmpresasByTerm(
    term: string,
    hasCoreFts: boolean,
    restrictBasicos: Set<string> | null,
  ): Promise<Set<string>> {
    const clean = term.trim();
    const out = new Set<string>();
    if (!clean) return out;

    let rows: Array<{ cnpj_basico: string; razao_social: string }> = [];
    if (restrictBasicos && restrictBasicos.size > 0 && restrictBasicos.size <= 400) {
      const list = Array.from(restrictBasicos);
      const ph = list.map(() => '?').join(',');
      rows = await this.db.query<{ cnpj_basico: string; razao_social: string }>(
        `SELECT cnpj_basico, razao_social FROM empresas WHERE cnpj_basico IN (${ph})`,
        list,
      );
      for (const r of fuzzyRankItems(rows, clean, ['razao_social'], 0.4)) {
        out.add(String(r.cnpj_basico));
      }
      return out;
    }

    if (hasCoreFts) {
      const ftsQ = buildSafeFtsQuery(clean);
      if (ftsQ) {
        rows = await this.db.query<{ cnpj_basico: string; razao_social: string }>(
          `
          SELECT e.cnpj_basico, e.razao_social
          FROM empresas_fts f
          CROSS JOIN empresas e ON e.rowid = f.rowid
          WHERE empresas_fts MATCH ?
          LIMIT 400
          `,
          [ftsQ],
        );
      }
      if (rows.length === 0) {
        const stemQ = buildFuzzyStemFtsQuery(clean);
        if (stemQ) {
          const stemRows = await this.db.query<{ cnpj_basico: string; razao_social: string }>(
            `
            SELECT e.cnpj_basico, e.razao_social
            FROM empresas_fts f
            CROSS JOIN empresas e ON e.rowid = f.rowid
            WHERE empresas_fts MATCH ?
            LIMIT 600
            `,
            [stemQ],
          );
          rows = fuzzyRankItems(stemRows, clean, ['razao_social'], 0.38);
        }
      }
    } else {
      rows = await this.db.query<{ cnpj_basico: string; razao_social: string }>(
        `SELECT cnpj_basico, razao_social FROM empresas WHERE LOWER(razao_social) LIKE ? LIMIT 400`,
        [`%${clean.toLowerCase()}%`],
      );
    }

    for (const r of rows) out.add(String(r.cnpj_basico));
    return out;
  }

  private async searchFantasiasByTerm(
    term: string,
    hasCoreFts: boolean,
    restrictBasicos: Set<string> | null,
  ): Promise<Set<string>> {
    const clean = term.trim();
    const out = new Set<string>();
    if (!clean) return out;

    let rows: Array<{ cnpj_basico: string; nome_fantasia: string }> = [];
    if (restrictBasicos && restrictBasicos.size > 0 && restrictBasicos.size <= 400) {
      const list = Array.from(restrictBasicos);
      const ph = list.map(() => '?').join(',');
      rows = await this.db.query<{ cnpj_basico: string; nome_fantasia: string }>(
        `SELECT cnpj_basico, nome_fantasia FROM estabelecimentos WHERE cnpj_basico IN (${ph}) AND nome_fantasia <> ''`,
        list,
      );
      for (const r of fuzzyRankItems(rows, clean, ['nome_fantasia'], 0.4)) {
        out.add(String(r.cnpj_basico));
      }
      return out;
    }

    if (hasCoreFts) {
      const ftsQ = buildSafeFtsQuery(clean);
      if (ftsQ) {
        rows = await this.db.query<{ cnpj_basico: string; nome_fantasia: string }>(
          `
          SELECT est.cnpj_basico, est.nome_fantasia
          FROM fantasia_fts f
          CROSS JOIN estabelecimentos est ON est.rowid = f.rowid
          WHERE fantasia_fts MATCH ?
          LIMIT 400
          `,
          [ftsQ],
        );
      }
      if (rows.length === 0) {
        const stemQ = buildFuzzyStemFtsQuery(clean);
        if (stemQ) {
          const stemRows = await this.db.query<{ cnpj_basico: string; nome_fantasia: string }>(
            `
            SELECT est.cnpj_basico, est.nome_fantasia
            FROM fantasia_fts f
            CROSS JOIN estabelecimentos est ON est.rowid = f.rowid
            WHERE fantasia_fts MATCH ?
            LIMIT 600
            `,
            [stemQ],
          );
          rows = fuzzyRankItems(stemRows, clean, ['nome_fantasia'], 0.38);
        }
      }
    } else {
      rows = await this.db.query<{ cnpj_basico: string; nome_fantasia: string }>(
        `SELECT cnpj_basico, nome_fantasia FROM estabelecimentos WHERE LOWER(nome_fantasia) LIKE ? LIMIT 400`,
        [`%${clean.toLowerCase()}%`],
      );
    }

    for (const r of rows) out.add(String(r.cnpj_basico));
    return out;
  }

  private async resolveStructuredSearch(
    parsed: ParsedStructuredSearch,
  ): Promise<{
    usedDeepCandidateFilter: boolean;
    cnpjBasicos: string[];
    cnpjs: string[];
    matchedSocioByBasico: Map<string, string>;
    matchedEmailByCnpj: Map<string, string>;
    emptyResult: boolean;
  }> {
    const matchedSocioByBasico = new Map<string, string>();
    const matchedEmailByCnpj = new Map<string, string>();
    const fts = await this.getFtsSupport();

    const hasCandidateOps =
      parsed.cnpjs.length > 0 ||
      parsed.emails.length > 0 ||
      parsed.empresas.length > 0 ||
      parsed.fantasias.length > 0 ||
      parsed.socios.length > 0 ||
      parsed.contadores.length > 0 ||
      parsed.freeText.length > 0;

    if (!hasCandidateOps) {
      return {
        usedDeepCandidateFilter: false,
        cnpjBasicos: [],
        cnpjs: [],
        matchedSocioByBasico,
        matchedEmailByCnpj,
        emptyResult: false,
      };
    }

    let intersectedBasicos: Set<string> | null = null;
    let intersectedCnpjs: Set<string> | null = null;

     
    for (const digits of parsed.cnpjs) {
      if (!digits) continue;
      if (digits.length === 14) {
        const nextCnpj = new Set([digits]);
        const nextBasico = new Set([digits.slice(0, 8)]);
        intersectedCnpjs = this.intersectSets(intersectedCnpjs, nextCnpj);
        intersectedBasicos = this.intersectSets(intersectedBasicos, nextBasico);
      } else if (digits.length >= 8) {
        intersectedBasicos = this.intersectSets(
          intersectedBasicos,
          new Set([digits.slice(0, 8)]),
        );
      }
    }

     
    for (const emailTerm of parsed.emails) {
      const hit = await this.searchEmailsByTerm(emailTerm, fts.email, matchedEmailByCnpj);
      intersectedBasicos = this.intersectSets(intersectedBasicos, hit.basicos);
      intersectedCnpjs = this.intersectSets(intersectedCnpjs, hit.cnpjs);
      if (intersectedBasicos.size === 0) {
        return {
          usedDeepCandidateFilter: true,
          cnpjBasicos: [],
          cnpjs: [],
          matchedSocioByBasico,
          matchedEmailByCnpj,
          emptyResult: true,
        };
      }
    }

     
    for (const empTerm of parsed.empresas) {
      const hit = await this.searchEmpresasByTerm(empTerm, fts.core, intersectedBasicos);
      intersectedBasicos = this.intersectSets(intersectedBasicos, hit);
      if (intersectedBasicos.size === 0) {
        return {
          usedDeepCandidateFilter: true,
          cnpjBasicos: [],
          cnpjs: [],
          matchedSocioByBasico,
          matchedEmailByCnpj,
          emptyResult: true,
        };
      }
    }

     
    for (const fanTerm of parsed.fantasias) {
      const hit = await this.searchFantasiasByTerm(fanTerm, fts.core, intersectedBasicos);
      intersectedBasicos = this.intersectSets(intersectedBasicos, hit);
      if (intersectedBasicos.size === 0) {
        return {
          usedDeepCandidateFilter: true,
          cnpjBasicos: [],
          cnpjs: [],
          matchedSocioByBasico,
          matchedEmailByCnpj,
          emptyResult: true,
        };
      }
    }

     
    for (const contTerm of parsed.contadores) {
      const likeTerm = `%${contTerm.toLowerCase()}%`;
      const accRows = await this.db.query<{ cnpj: string }>(
        `
        SELECT DISTINCT ca.cnpj
        FROM cnpj_accountants ca
        JOIN accountants a ON a.id = ca.accountant_id
        WHERE LOWER(a.nome) LIKE ? OR LOWER(a.escritorio) LIKE ? OR LOWER(a.email) LIKE ?
        LIMIT 300
        `,
        [likeTerm, likeTerm, likeTerm],
      );
      const nextCnpjs = new Set(accRows.map((r) => String(r.cnpj)));
      const nextBasicos = new Set(accRows.map((r) => String(r.cnpj).slice(0, 8)));
      intersectedCnpjs = this.intersectSets(intersectedCnpjs, nextCnpjs);
      intersectedBasicos = this.intersectSets(intersectedBasicos, nextBasicos);
      if (intersectedBasicos.size === 0) {
        return {
          usedDeepCandidateFilter: true,
          cnpjBasicos: [],
          cnpjs: [],
          matchedSocioByBasico,
          matchedEmailByCnpj,
          emptyResult: true,
        };
      }
    }

     
    for (const socioTerm of parsed.socios) {
      const hit = await this.searchSociosByTerm(
        socioTerm,
        fts.core,
        intersectedBasicos,
        matchedSocioByBasico,
      );
      intersectedBasicos = this.intersectSets(intersectedBasicos, hit);
      if (intersectedBasicos.size === 0) {
        return {
          usedDeepCandidateFilter: true,
          cnpjBasicos: [],
          cnpjs: [],
          matchedSocioByBasico,
          matchedEmailByCnpj,
          emptyResult: true,
        };
      }
    }

     
    if (parsed.freeText) {
      const freeDigits = parsed.freeText.replace(/\D/g, '');
      if (freeDigits.length >= 8 && !parsed.hasSpecialOperators) {
        return {
          usedDeepCandidateFilter: false,
          cnpjBasicos: [],
          cnpjs: [],
          matchedSocioByBasico,
          matchedEmailByCnpj,
          emptyResult: false,
        };
      }

      if (!fts.core && !parsed.hasSpecialOperators) {
        return {
          usedDeepCandidateFilter: false,
          cnpjBasicos: [],
          cnpjs: [],
          matchedSocioByBasico,
          matchedEmailByCnpj,
          emptyResult: false,
        };
      }

      const unionBasicos = new Set<string>();
      const unionCnpjs = new Set<string>();

      const empHit = await this.searchEmpresasByTerm(parsed.freeText, fts.core, intersectedBasicos);
      for (const b of empHit) unionBasicos.add(b);

      const fanHit = await this.searchFantasiasByTerm(parsed.freeText, fts.core, intersectedBasicos);
      for (const b of fanHit) unionBasicos.add(b);

      const socioHit = await this.searchSociosByTerm(
        parsed.freeText,
        fts.core,
        intersectedBasicos,
        matchedSocioByBasico,
      );
      for (const b of socioHit) unionBasicos.add(b);

      if (parsed.freeText.includes('@')) {
        const emailHit = await this.searchEmailsByTerm(
          parsed.freeText,
          fts.email,
          matchedEmailByCnpj,
        );
        for (const b of emailHit.basicos) unionBasicos.add(b);
        for (const c of emailHit.cnpjs) unionCnpjs.add(c);
      }

      const likeTerm = `%${parsed.freeText.toLowerCase()}%`;
      const accMatches = await this.db.query<{ cnpj: string }>(
        `
        SELECT DISTINCT ca.cnpj
        FROM cnpj_accountants ca
        JOIN accountants a ON a.id = ca.accountant_id
        WHERE LOWER(a.nome) LIKE ? OR LOWER(a.escritorio) LIKE ? OR LOWER(a.email) LIKE ?
        LIMIT 200
        `,
        [likeTerm, likeTerm, likeTerm],
      );
      for (const r of accMatches) {
        unionCnpjs.add(String(r.cnpj));
        unionBasicos.add(String(r.cnpj).slice(0, 8));
      }

      intersectedBasicos = this.intersectSets(intersectedBasicos, unionBasicos);
      if (intersectedCnpjs !== null && unionCnpjs.size > 0) {
        intersectedCnpjs = this.intersectSets(intersectedCnpjs, unionCnpjs);
      }
      if (intersectedBasicos.size === 0 && (intersectedCnpjs?.size ?? 0) === 0) {
        return {
          usedDeepCandidateFilter: true,
          cnpjBasicos: [],
          cnpjs: [],
          matchedSocioByBasico,
          matchedEmailByCnpj,
          emptyResult: true,
        };
      }
    }

    return {
      usedDeepCandidateFilter: true,
      cnpjBasicos: intersectedBasicos ? Array.from(intersectedBasicos) : [],
      cnpjs: intersectedCnpjs ? Array.from(intersectedCnpjs) : [],
      matchedSocioByBasico,
      matchedEmailByCnpj,
      emptyResult: false,
    };
  }

  private buildAnniversarySql(windows: ReturnType<typeof computeDateWindows>): {
    sql: string;
    params: unknown[];
  } {
    const mmddExpr = `SUBSTR(e.data_inicio_atividade, 5, 4)`;
    if (windows.annivWrapsYear) {
      return {
        sql: `(LENGTH(e.data_inicio_atividade) = 8 AND (${mmddExpr} >= ? OR ${mmddExpr} <= ?))`,
        params: [windows.annivStartMmdd, windows.annivEndMmdd],
      };
    }
    return {
      sql: `(LENGTH(e.data_inicio_atividade) = 8 AND ${mmddExpr} BETWEEN ? AND ?)`,
      params: [windows.annivStartMmdd, windows.annivEndMmdd],
    };
  }

  private buildWhereClause(
    filter: CnpjSearchFilter,
    deepCandidates?: {
      usedDeepCandidateFilter: boolean;
      cnpjBasicos: string[];
      cnpjs: string[];
    },
    extraMunicipioCodes?: string[],
  ): { whereSql: string; params: unknown[]; clauseCount: number } {
    const clauses: string[] = [];
    const params: unknown[] = [];
    const windows = computeDateWindows();

    if (filter.preset === 'ready_to_call') {
      clauses.push(`e.situacao_cadastral = '02'`);
      clauses.push(`e.has_phone = 1`);
      clauses.push(`e.call_status IN ('nao_contatado', 'callback')`);
    } else if (filter.preset === 'nearing_1y') {
      clauses.push(`e.situacao_cadastral = '02'`);
      clauses.push(`e.data_inicio_atividade BETWEEN ? AND ?`);
      params.push(windows.nearing1yStart, windows.nearing1yEnd);
    } else if (filter.preset === 'under_1y') {
      clauses.push(`e.situacao_cadastral = '02'`);
      clauses.push(`e.data_inicio_atividade >= ?`);
      params.push(windows.minus1y);
    } else if (filter.preset === 'brand_new_90d') {
      clauses.push(`e.situacao_cadastral = '02'`);
      clauses.push(`e.data_inicio_atividade >= ?`);
      params.push(windows.minus90d);
    } else if (filter.preset === 'anniversary_window') {
      clauses.push(`e.situacao_cadastral = '02'`);
      clauses.push(`e.data_inicio_atividade < ?`);
      params.push(windows.minus1y);
      const anniv = this.buildAnniversarySql(windows);
      clauses.push(anniv.sql);
      params.push(...anniv.params);
    } else if (filter.preset === 'non_mei_active') {
      clauses.push(`e.situacao_cadastral = '02'`);
      clauses.push(`(s.opcao_mei IS NULL OR s.opcao_mei <> 'S')`);
    } else if (filter.preset === 'with_accountant') {
      clauses.push(`e.situacao_cadastral = '02'`);
      clauses.push(`EXISTS (SELECT 1 FROM cnpj_accountants ca WHERE ca.cnpj = e.cnpj)`);
    } else if (filter.preset === 'high_capital') {
      clauses.push(`e.situacao_cadastral = '02'`);
      clauses.push(`emp.capital_social >= 100000`);
    } else if (filter.preset === 'simples_nacional') {
      clauses.push(`e.situacao_cadastral = '02'`);
      clauses.push(`s.opcao_simples = 'S'`);
    } else if (filter.preset === 'non_simples') {
      clauses.push(`e.situacao_cadastral = '02'`);
      clauses.push(`(s.opcao_simples IS NULL OR s.opcao_simples <> 'S')`);
    } else if (filter.preset === 'recent_openings') {
      clauses.push(`e.situacao_cadastral = '02'`);
      clauses.push(`e.data_inicio_atividade >= '20200101'`);
    } else if (filter.preset === 'callbacks') {
      clauses.push(`e.call_status = 'callback'`);
    }

    if (deepCandidates?.usedDeepCandidateFilter) {
      if (deepCandidates.cnpjs.length > 0) {
        clauses.push(`e.cnpj IN (${deepCandidates.cnpjs.map(() => '?').join(',')})`);
        params.push(...deepCandidates.cnpjs);
      } else if (deepCandidates.cnpjBasicos.length > 0) {
        clauses.push(
          `e.cnpj_basico IN (${deepCandidates.cnpjBasicos.map(() => '?').join(',')})`,
        );
        params.push(...deepCandidates.cnpjBasicos);
      } else {
        clauses.push(`1 = 0`);
      }
    } else if (filter.search && filter.search.trim().length > 0) {
      const term = filter.search.trim();
      const digits = term.replace(/\D/g, '');
      const likeTerm = `%${term.toLowerCase()}%`;
      if (digits.length >= 8) {
        if (digits.length === 14) {
          clauses.push(`e.cnpj = ?`);
          params.push(digits);
        } else {
          clauses.push(`(e.cnpj_basico = ? OR e.cnpj LIKE ?)`);
          params.push(digits.slice(0, 8), `${digits}%`);
        }
      } else {
        clauses.push(`(
          LOWER(emp.razao_social) LIKE ?
          OR LOWER(e.nome_fantasia) LIKE ?
          OR LOWER(e.correio_eletronico) LIKE ?
          OR LOWER(mun.descricao) LIKE ?
          OR EXISTS (
            SELECT 1 FROM socios so_s
            WHERE so_s.cnpj_basico = e.cnpj_basico
              AND LOWER(so_s.nome_socio) LIKE ?
          )
          OR EXISTS (
            SELECT 1 FROM cnpj_accountants ca2
            JOIN accountants a2 ON a2.id = ca2.accountant_id
            WHERE ca2.cnpj = e.cnpj
              AND (LOWER(a2.nome) LIKE ? OR LOWER(a2.escritorio) LIKE ? OR LOWER(a2.email) LIKE ?)
          )
        )`);
        params.push(
          likeTerm,
          likeTerm,
          likeTerm,
          likeTerm,
          likeTerm,
          likeTerm,
          likeTerm,
          likeTerm,
        );
      }
    }

    if (filter.uf) {
      if (deepCandidates?.usedDeepCandidateFilter) {
        clauses.push(`COALESCE(e.uf, '') = ?`);
      } else {
        clauses.push(`e.uf = ?`);
      }
      params.push(filter.uf.toUpperCase());
    }
    if (filter.municipioCodigo) {
      clauses.push(`e.municipio_codigo = ?`);
      params.push(filter.municipioCodigo);
    } else if (extraMunicipioCodes && extraMunicipioCodes.length > 0) {
      clauses.push(
        `e.municipio_codigo IN (${extraMunicipioCodes.map(() => '?').join(',')})`,
      );
      params.push(...extraMunicipioCodes);
    }
    if (filter.bairro && filter.bairro.trim().length > 0) {
      clauses.push(`LOWER(e.bairro) LIKE ?`);
      params.push(`%${filter.bairro.trim().toLowerCase()}%`);
    }
    if (filter.cepPrefix && filter.cepPrefix.replace(/\D/g, '').length > 0) {
      clauses.push(`e.cep LIKE ?`);
      params.push(`${filter.cepPrefix.replace(/\D/g, '')}%`);
    }
    if (filter.cnae) {
      const cleanCnae = filter.cnae.replace(/\D/g, '');
      if (cleanCnae.length === 7) {
        clauses.push(`e.cnae_fiscal_principal = ?`);
        params.push(cleanCnae);
      } else if (cleanCnae.length >= 2) {
        clauses.push(`e.cnae_fiscal_principal LIKE ?`);
        params.push(`${cleanCnae}%`);
      } else {
        clauses.push(`LOWER(cnae.descricao) LIKE ?`);
        params.push(`%${filter.cnae.toLowerCase()}%`);
      }
    }
    if (filter.situacao) {
      clauses.push(`e.situacao_cadastral = ?`);
      params.push(filter.situacao);
    }
    if (filter.porte) {
      clauses.push(`emp.porte_empresa = ?`);
      params.push(filter.porte);
    }
    if (filter.simples) {
      clauses.push(`s.opcao_simples = ?`);
      params.push(filter.simples);
    }
    if (filter.presence) {
      if (filter.presence === 'UNVERIFIED') {
        clauses.push('NOT EXISTS (SELECT 1 FROM developer_presence dp WHERE dp.cnpj = e.cnpj)');
      } else {
        clauses.push('EXISTS (SELECT 1 FROM developer_presence dp WHERE dp.cnpj = e.cnpj AND dp.status = ?)');
        params.push(filter.presence);
      }
    }
    if (filter.mei) {
      clauses.push(filter.mei === 'S'
        ? "EXISTS (SELECT 1 FROM simples sm WHERE sm.cnpj_basico = e.cnpj_basico AND sm.opcao_mei = 'S')"
        : "EXISTS (SELECT 1 FROM simples sm WHERE sm.cnpj_basico = e.cnpj_basico AND sm.opcao_mei = 'N')");
    }
    if (filter.excludeMei === true) {
      clauses.push(`(s.opcao_mei IS NULL OR s.opcao_mei <> 'S')`);
    }
    if (filter.matrizOnly === true) {
      clauses.push(`e.identificador_matriz_filial = '1'`);
    }
    if (typeof filter.minCapital === 'number' && Number.isFinite(filter.minCapital)) {
      clauses.push(`emp.capital_social >= ?`);
      params.push(filter.minCapital);
    }
    if (typeof filter.maxCapital === 'number' && Number.isFinite(filter.maxCapital)) {
      clauses.push(`emp.capital_social <= ?`);
      params.push(filter.maxCapital);
    }
    if (filter.hasPhone === true) {
      clauses.push(`e.has_phone = 1`);
    }
    if (filter.hasEmail === true) {
      clauses.push(`e.has_email = 1`);
    }
    if (filter.hasAccountant === true) {
      clauses.push(`EXISTS (SELECT 1 FROM cnpj_accountants ca WHERE ca.cnpj = e.cnpj)`);
    } else if (filter.hasAccountant === false) {
      clauses.push(`NOT EXISTS (SELECT 1 FROM cnpj_accountants ca WHERE ca.cnpj = e.cnpj)`);
    }
    if (typeof filter.accountantId === 'number' && Number.isFinite(filter.accountantId)) {
      clauses.push(
        `EXISTS (SELECT 1 FROM cnpj_accountants ca_rel WHERE ca_rel.cnpj = e.cnpj AND ca_rel.accountant_id = ?)`,
      );
      params.push(filter.accountantId);
    }
    if (filter.enrichmentStatus === 'enriquecido_manual') {
      clauses.push(
        `EXISTS (SELECT 1 FROM cnpj_accountants ca_e JOIN accountants a_e ON a_e.id = ca_e.accountant_id WHERE ca_e.cnpj = e.cnpj AND a_e.origem IN ('manual', 'csv_import'))`,
      );
    } else if (filter.enrichmentStatus === 'detectado_rfb') {
      clauses.push(
        `EXISTS (SELECT 1 FROM cnpj_accountants ca_e JOIN accountants a_e ON a_e.id = ca_e.accountant_id WHERE ca_e.cnpj = e.cnpj AND a_e.origem LIKE 'rfb_%')`,
      );
    } else if (filter.enrichmentStatus === 'nao_enriquecido') {
      clauses.push(`NOT EXISTS (SELECT 1 FROM cnpj_accountants ca_e WHERE ca_e.cnpj = e.cnpj)`);
    }
    if (filter.callStatus) {
      clauses.push(`e.call_status = ?`);
      params.push(filter.callStatus);
    }
    if (filter.openedAfter) {
      const cleanDate = filter.openedAfter.replace(/\D/g, '');
      if (cleanDate.length === 8) {
        clauses.push(`e.data_inicio_atividade >= ?`);
        params.push(cleanDate);
      }
    }
    if (filter.openedBefore) {
      const cleanDate = filter.openedBefore.replace(/\D/g, '');
      if (cleanDate.length === 8) {
        clauses.push(`e.data_inicio_atividade <= ?`);
        params.push(cleanDate);
      }
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    return { whereSql, params, clauseCount: clauses.length };
  }

  private mapListRow(
    row: Record<string, unknown>,
    accountant: AccountantSummary | null,
    windows: ReturnType<typeof computeDateWindows>,
    matchedSocioName?: string | null,
    matchedEmail?: string | null,
  ): CnpjListItem {
    const sit = String(row.situacao_cadastral || '');
    const porte = String(row.porte_empresa || '');
    const cnpj = String(row.cnpj);
    const dataInicio = String(row.data_inicio_atividade || '');
    const lifecycle = classifyCompanyLifecycle(dataInicio, windows);

    return {
      cnpj,
      cnpjBasico: String(row.cnpj_basico || ''),
      razaoSocial: String(row.razao_social || ''),
      nomeFantasia: String(row.nome_fantasia || ''),
      situacaoCadastral: sit,
      situacaoLabel: SITUACAO_LABELS[sit] || sit || 'Desconhecida',
      dataInicioAtividade: dataInicio,
      ageMonths: lifecycle.ageMonths,
      lifecycleStage: lifecycle.lifecycleStage,
      salesTriggerLabel: lifecycle.salesTriggerLabel,
      cnaePrincipal: String(row.cnae_fiscal_principal || ''),
      cnaeDescricao: String(row.cnae_descricao || ''),
      uf: String(row.uf || ''),
      municipio: String(row.municipio_nome || ''),
      bairro: String(row.bairro || ''),
      cep: String(row.cep || ''),
      capitalSocial: Number(row.capital_social ?? 0),
      porteEmpresa: porte,
      porteLabel: PORTE_LABELS[porte] || porte || 'Não informado',
      opcaoSimples: String(row.opcao_simples || 'N'),
      opcaoMei: String(row.opcao_mei || ''),
      telefonePrincipal: formatPhone(String(row.ddd1 || ''), String(row.telefone1 || '')),
      telefoneSecundario: formatPhone(String(row.ddd2 || ''), String(row.telefone2 || '')),
      email: String(row.correio_eletronico || ''),
      hasPhone: Number(row.has_phone) === 1,
      hasEmail: Number(row.has_email) === 1,
      callStatus: String(row.call_status || 'nao_contatado') as CallStatus,
      callPriorityScore: Number(row.call_priority_score ?? 0),
      enrichmentStatus: deriveEnrichmentStatus(accountant),
      lastCalledAt: row.last_called_at ? String(row.last_called_at) : null,
      nextCallbackAt: row.next_callback_at ? String(row.next_callback_at) : null,
      accountant,
      matchedSocioName: matchedSocioName ?? null,
      matchedEmail: matchedEmail ?? null,
    };
  }

  async searchCnpjs(filter: CnpjSearchFilter): Promise<PaginatedResult<CnpjListItem>> {
    const t0 = Date.now();
    const page = Math.max(1, filter.page || 1);
    const pageSize = Math.min(100, Math.max(1, filter.pageSize || 25));
    const offset = (page - 1) * pageSize;

    const trimmedSearch = (filter.search || '').trim();
    const parsedSearch = parseStructuredSearch(trimmedSearch);

     
    const effectiveFilter: CnpjSearchFilter = {
      ...filter,
      uf: filter.uf || parsedSearch.ufs[0],
      cnae: filter.cnae || parsedSearch.cnaes[0],
      bairro: filter.bairro || parsedSearch.bairros[0],
      search: parsedSearch.hasSpecialOperators ? parsedSearch.freeText : trimmedSearch,
    };

     
    let extraMunicipioCodes: string[] | undefined;
    if (parsedSearch.cidades.length > 0 && !effectiveFilter.municipioCodigo) {
      const cityPattern = `%${parsedSearch.cidades[0].toLowerCase()}%`;
      const muns = await this.db.query<{ codigo: string }>(
        `SELECT codigo FROM rfb_municipios WHERE LOWER(descricao) LIKE ? LIMIT 50`,
        [cityPattern],
      );
      if (muns.length === 0) {
        return { items: [], total: 0, page, pageSize, totalPages: 1 };
      }
      extraMunicipioCodes = muns.map((m) => String(m.codigo));
    }

    let deepCandidates:
      | {
          usedDeepCandidateFilter: boolean;
          cnpjBasicos: string[];
          cnpjs: string[];
          matchedSocioByBasico: Map<string, string>;
          matchedEmailByCnpj: Map<string, string>;
          emptyResult: boolean;
        }
      | undefined;

    if (trimmedSearch.length > 0) {
      const t1 = Date.now();
      deepCandidates = await this.resolveStructuredSearch(parsedSearch);
      console.log(`[SQL] resolveStructuredSearch "${trimmedSearch}" → ${deepCandidates.emptyResult ? 'empty' : (deepCandidates.cnpjBasicos.length || deepCandidates.cnpjs.length) + ' candidates'} (${Date.now() - t1}ms)`);
      if (deepCandidates.emptyResult) {
        return { items: [], total: 0, page, pageSize, totalPages: 1 };
      }
    }

    const { whereSql, params, clauseCount } = this.buildWhereClause(
      effectiveFilter,
      deepCandidates,
      extraMunicipioCodes,
    );
    const windows = computeDateWindows();

    const sortDir = effectiveFilter.sortDir === 'asc' ? 'ASC' : 'DESC';
     
     
     
    const openedExpr = deepCandidates?.usedDeepCandidateFilter
      ? `COALESCE(e.data_inicio_atividade, '')`
      : `e.data_inicio_atividade`;
    const orderByMap: Record<string, string> = {
      opened: `${openedExpr} ${sortDir}`,
      capital: `emp.capital_social ${sortDir}, e.data_inicio_atividade DESC`,
      razao: `emp.razao_social ${sortDir}`,
      priority: `e.call_priority_score ${sortDir}, e.data_inicio_atividade DESC`,
    };
    const orderBySql = orderByMap[effectiveFilter.sortBy || 'opened'] || orderByMap.opened;

    const baseFrom = `
      FROM estabelecimentos e
      JOIN empresas emp ON emp.cnpj_basico = e.cnpj_basico
      LEFT JOIN simples s ON s.cnpj_basico = e.cnpj_basico
      LEFT JOIN rfb_cnaes cnae ON cnae.codigo = e.cnae_fiscal_principal
      LEFT JOIN rfb_municipios mun ON mun.codigo = e.municipio_codigo
    `;

     
     
    const indexedSearch = Boolean(deepCandidates?.usedDeepCandidateFilter &&
      (deepCandidates.cnpjBasicos.length || deepCandidates.cnpjs.length));
    const exactCnpj = /^[\d.\/-]+$/.test(trimmedSearch) && trimmedSearch.replace(/\D/g, '').length === 14;
    const quickBrowse = Boolean(filter.quickBrowse && (!trimmedSearch || indexedSearch || exactCnpj) &&
      (!filter.cnae || /^\d{2,7}$/.test(filter.cnae)) && !filter.preset &&
      !filter.municipioCodigo && !filter.bairro && !filter.cepPrefix && !filter.porte &&
      !filter.simples && (!filter.mei || ['S', 'N'].includes(filter.mei)) && filter.excludeMei === undefined &&
      filter.matrizOnly === undefined && filter.minCapital === undefined &&
      filter.maxCapital === undefined && filter.hasPhone === undefined &&
      filter.hasEmail === undefined && filter.hasAccountant === undefined &&
      filter.accountantId === undefined && !filter.enrichmentStatus && !filter.callStatus);

     
    let total = -1;
    if (!quickBrowse && clauseCount === 0) {
      try {
        const facetSum = await this.db.queryOne<{ total: number }>(
          `SELECT COALESCE(SUM(count), 0) AS total FROM rfb_facet_states`,
        );
        if (facetSum && Number(facetSum.total) > 0) {
          total = Number(facetSum.total);
        }
      } catch {
         
      }
    } else if (!quickBrowse && clauseCount === 1 && filter.uf && !trimmedSearch && !filter.preset) {
      try {
        const ufFacet = await this.db.queryOne<{ count: number }>(
          `SELECT count FROM rfb_facet_states WHERE uf = ?`,
          [filter.uf.toUpperCase()],
        );
        if (ufFacet && Number(ufFacet.count) > 0) {
          total = Number(ufFacet.count);
        }
      } catch {
         
      }
    }

    if (!quickBrowse && total < 0) {
       
      const countRow = await this.db.queryOne<{ total: number }>(
        `SELECT COUNT(*) AS total FROM (SELECT 1 ${baseFrom} ${whereSql} LIMIT 10001) AS bounded`,
        params,
      );
      const rawTotal = Number(countRow?.total ?? 0);
      total = rawTotal > 10000 ? 10000 : rawTotal;
    }

    const browseIndex = this.db.driver === 'sqlite'
      ? (indexedSearch
          ? (deepCandidates?.cnpjs.length ? '' : ' INDEXED BY idx_estab_basico')
          : exactCnpj ? ''
          : filter.uf && filter.situacao ? ' INDEXED BY idx_estab_sit_uf_inicio'
          : filter.uf ? ' INDEXED BY idx_estab_uf_inicio'
          : filter.situacao ? ' INDEXED BY idx_estab_sit_inicio'
          : ' INDEXED BY idx_estab_inicio')
      : '';
    const browseOrder = trimmedSearch && filter.sortBy === 'priority'
      ? 'e.call_priority_score DESC, e.data_inicio_atividade DESC, e.cnpj DESC'
      : 'e.data_inicio_atividade DESC, e.cnpj DESC';
    const browseCte = quickBrowse
      ? `WITH selected AS (SELECT e.cnpj FROM estabelecimentos e${browseIndex} ${whereSql}
          ORDER BY ${browseOrder} LIMIT ? OFFSET ?)`
      : '';
    const listSql = `
      ${browseCte}
      SELECT
        e.cnpj,
        e.cnpj_basico,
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
        e.next_callback_at
      ${quickBrowse ? baseFrom.replace('FROM estabelecimentos e', 'FROM selected JOIN estabelecimentos e ON e.cnpj = selected.cnpj') : baseFrom}
      ${quickBrowse ? '' : whereSql}
      ORDER BY ${quickBrowse ? browseOrder : orderBySql}
      ${quickBrowse ? '' : 'LIMIT ? OFFSET ?'}
      `;
    const listParams = quickBrowse ? [...params, pageSize + 1, offset] : [...params, pageSize, offset];
    let rows: Record<string, unknown>[];
    const tQuery = Date.now();
    try {
      rows = await this.db.query<Record<string, unknown>>(listSql, listParams);
    } catch (error) {
      if (!quickBrowse || !(error instanceof Error) || !/no such index/i.test(error.message)) throw error;
      rows = await this.db.query<Record<string, unknown>>(listSql.replace(browseIndex, ''), listParams);
    }
    console.log(`[SQL] listQuery page=${page} quickBrowse=${quickBrowse} index="${browseIndex.trim()}" uf=${filter.uf||'-'} cnae=${filter.cnae||'-'} mei=${filter.mei||'-'} → ${rows.length} rows (${Date.now() - tQuery}ms)`);

    const hasMore = quickBrowse && rows.length > pageSize;
    if (quickBrowse) {
      if (hasMore) rows.pop();
      total = offset + rows.length + (hasMore ? 1 : 0);
    }
    const cnpjs = rows.map((r) => String(r.cnpj));
    const accountantByCnpj = new Map<string, AccountantSummary>();
    if (cnpjs.length > 0) {
      const placeholders = cnpjs.map(() => '?').join(',');
      const accRows = await this.db.query<Record<string, unknown>>(
        `
        SELECT
          ca.cnpj,
          a.id,
          a.nome,
          a.escritorio,
          a.crc,
          a.telefone,
          a.whatsapp,
          a.email,
          a.origem,
          a.confianca,
          a.observacoes
        FROM cnpj_accountants ca
        JOIN accountants a ON a.id = ca.accountant_id
        WHERE ca.cnpj IN (${placeholders})
        ORDER BY ca.is_primary DESC, ca.confidence DESC, a.id DESC
        `,
        cnpjs,
      );
      for (const acc of accRows) {
        const key = String(acc.cnpj);
        if (!accountantByCnpj.has(key)) {
          accountantByCnpj.set(key, {
            id: Number(acc.id),
            nome: String(acc.nome || ''),
            escritorio: String(acc.escritorio || ''),
            crc: String(acc.crc || ''),
            telefone: String(acc.telefone || ''),
            whatsapp: String(acc.whatsapp || ''),
            email: String(acc.email || ''),
            origem: String(acc.origem || 'manual'),
            confianca: Number(acc.confianca ?? 50),
            observacoes: String(acc.observacoes || ''),
          });
        }
      }
    }

     
    const matchedSocioByBasico = deepCandidates?.matchedSocioByBasico ?? new Map<string, string>();
    const matchedEmailByCnpj = deepCandidates?.matchedEmailByCnpj ?? new Map<string, string>();
    const digitsOnly = trimmedSearch.replace(/\D/g, '');
    if (
      trimmedSearch.length > 0 &&
      digitsOnly.length < 8 &&
      !deepCandidates?.usedDeepCandidateFilter &&
      rows.length > 0
    ) {
      const pageBasicos = Array.from(new Set(rows.map((r) => String(r.cnpj_basico))));
      const ph = pageBasicos.map(() => '?').join(',');
      const socioHits = await this.db.query<{ cnpj_basico: string; nome_socio: string }>(
        `SELECT cnpj_basico, nome_socio FROM socios WHERE cnpj_basico IN (${ph}) AND LOWER(nome_socio) LIKE ?`,
        [...pageBasicos, `%${trimmedSearch.toLowerCase()}%`],
      );
      for (const hit of socioHits) {
        if (!matchedSocioByBasico.has(hit.cnpj_basico)) {
          matchedSocioByBasico.set(hit.cnpj_basico, hit.nome_socio);
        }
      }
    }

    const items = rows.map((row) =>
      this.mapListRow(
        row,
        accountantByCnpj.get(String(row.cnpj)) ?? null,
        windows,
        matchedSocioByBasico.get(String(row.cnpj_basico)) ?? null,
        matchedEmailByCnpj.get(String(row.cnpj)) ?? null,
      ),
    );

    const result = {
      items,
      total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
      ...(quickBrowse ? { totalExact: !hasMore, hasMore } : {}),
    };
    console.log(`[SQL] searchCnpjs TOTAL ${Date.now() - t0}ms | page=${page} search="${trimmedSearch || '-'}" uf=${filter.uf || '-'} mei=${filter.mei || '-'} cnae=${filter.cnae || '-'} quickBrowse=${quickBrowse}`);
    return result;
  }

  async findCnpjDetail(rawCnpj: string): Promise<CnpjDetail | null> {
    const cnpj = rawCnpj.replace(/\D/g, '');
    if (cnpj.length !== 14) return null;

    const row = await this.db.queryOne<Record<string, unknown>>(
      `
      SELECT
        e.*,
        emp.razao_social,
        emp.natureza_juridica,
        emp.capital_social,
        emp.porte_empresa,
        emp.ente_federativo,
        nat.descricao AS natureza_descricao,
        mot.descricao AS motivo_descricao,
        cnae.descricao AS cnae_descricao,
        mun.descricao AS municipio_nome,
        s.opcao_simples,
        s.opcao_mei
      FROM estabelecimentos e
      JOIN empresas emp ON emp.cnpj_basico = e.cnpj_basico
      LEFT JOIN simples s ON s.cnpj_basico = e.cnpj_basico
      LEFT JOIN rfb_cnaes cnae ON cnae.codigo = e.cnae_fiscal_principal
      LEFT JOIN rfb_municipios mun ON mun.codigo = e.municipio_codigo
      LEFT JOIN rfb_naturezas nat ON nat.codigo = emp.natureza_juridica
      LEFT JOIN rfb_motivos mot ON mot.codigo = e.motivo_situacao_cadastral
      WHERE e.cnpj = ?
      `,
      [cnpj],
    );
    if (!row) return null;

    const cnpjBasico = String(row.cnpj_basico);

    const socioRows = await this.db.query<Record<string, unknown>>(
      `
      SELECT
        so.id,
        so.identificador_socio,
        so.nome_socio,
        so.cnpj_cpf_socio,
        so.qualificacao_socio,
        q.descricao AS qualificacao_descricao,
        so.data_entrada_sociedade,
        so.faixa_etaria,
        so.representante_legal,
        so.nome_representante,
        so.qualificacao_representante
      FROM socios so
      LEFT JOIN rfb_qualificacoes q ON q.codigo = so.qualificacao_socio
      WHERE so.cnpj_basico = ?
      ORDER BY so.id ASC
      `,
      [cnpjBasico],
    );

    const rawSecStr = String(row.cnae_fiscal_secundaria || '');
    const secCodes = Array.from(
      new Set(
        rawSecStr
          .split(/[,;\s]+/)
          .map((c) => c.replace(/\D/g, ''))
          .filter((c) => c.length > 0 && c !== '0000000')
          .map((c) => c.padStart(7, '0').slice(0, 7)),
      ),
    );
    const secDescMap = new Map<string, string>();
    if (secCodes.length > 0) {
      const ph = secCodes.map(() => '?').join(',');
      const secRows = await this.db.query<{ codigo: string; descricao: string }>(
        `SELECT codigo, descricao FROM rfb_cnaes WHERE codigo IN (${ph})`,
        secCodes,
      );
      for (const sr of secRows) {
        secDescMap.set(String(sr.codigo), String(sr.descricao || ''));
      }
    }
    const cnaesSecundarios: SecondaryCnae[] = secCodes.map((codigo) => ({
      codigo,
      codigoFormatado: formatCnaeCode(codigo),
      descricao: secDescMap.get(codigo) || '',
    }));

    const accRows = await this.db.query<Record<string, unknown>>(
      `
      SELECT a.*
      FROM cnpj_accountants ca
      JOIN accountants a ON a.id = ca.accountant_id
      WHERE ca.cnpj = ?
      ORDER BY ca.is_primary DESC, ca.confidence DESC, a.id DESC
      `,
      [cnpj],
    );

    const callRows = await this.db.query<Record<string, unknown>>(
      `
      SELECT *
      FROM call_logs
      WHERE cnpj = ?
      ORDER BY id DESC
      LIMIT 30
      `,
      [cnpj],
    );

    const accountants: AccountantSummary[] = accRows.map((a) => ({
      id: Number(a.id),
      nome: String(a.nome || ''),
      escritorio: String(a.escritorio || ''),
      crc: String(a.crc || ''),
      telefone: String(a.telefone || ''),
      whatsapp: String(a.whatsapp || ''),
      email: String(a.email || ''),
      origem: String(a.origem || 'manual'),
      confianca: Number(a.confianca ?? 50),
      observacoes: String(a.observacoes || ''),
    }));

    const socios: SocioRecord[] = socioRows.map((s) => ({
      id: Number(s.id),
      identificadorSocio: String(s.identificador_socio || '2'),
      nomeSocio: String(s.nome_socio || ''),
      cnpjCpfSocio: String(s.cnpj_cpf_socio || ''),
      qualificacaoCodigo: String(s.qualificacao_socio || ''),
      qualificacaoDescricao: String(s.qualificacao_descricao || ''),
      dataEntradaSociedade: String(s.data_entrada_sociedade || ''),
      faixaEtaria: String(s.faixa_etaria || ''),
      representanteLegal: String(s.representante_legal || ''),
      nomeRepresentante: String(s.nome_representante || ''),
      qualificacaoRepresentante: String(s.qualificacao_representante || ''),
    }));

    const callLogs: CallLogRecord[] = callRows.map((c) => ({
      id: Number(c.id),
      cnpj: String(c.cnpj),
      accountantId: c.accountant_id ? Number(c.accountant_id) : null,
      outcome: String(c.outcome) as CallLogRecord['outcome'],
      contactedPerson: String(c.contacted_person || ''),
      phoneUsed: String(c.phone_used || ''),
      notes: String(c.notes || ''),
      nextCallbackAt: c.next_callback_at ? String(c.next_callback_at) : null,
      createdBy: String(c.created_by || 'operador'),
      createdAt: String(c.created_at || ''),
    }));

    const baseItem = this.mapListRow(row, accountants[0] ?? null, computeDateWindows());
    const matrizFlag = String(row.identificador_matriz_filial || '1');
    const natCode = String(row.natureza_juridica || '');

    return {
      ...baseItem,
      identificadorMatrizFilial: matrizFlag,
      matrizFilialLabel: matrizFlag === '2' ? 'FILIAL' : 'MATRIZ',
      dataSituacaoCadastral: String(row.data_situacao_cadastral || ''),
      enteFederativo: String(row.ente_federativo || ''),
      situacaoEspecial: String(row.situacao_especial || ''),
      dataSituacaoEspecial: String(row.data_situacao_especial || ''),
      naturezaJuridicaCodigo: natCode,
      naturezaJuridicaFormatada: formatNaturezaCode(natCode),
      naturezaJuridicaDescricao: String(row.natureza_descricao || ''),
      motivoSituacaoDescricao: String(row.motivo_descricao || ''),
      cnaePrincipalFormatado: formatCnaeCode(baseItem.cnaePrincipal),
      cnaeSecundaria: rawSecStr,
      cnaesSecundarios,
      externalEnrichedAt: row.external_enriched_at ? String(row.external_enriched_at) : null,
      externalEnrichedSource: row.external_enriched_source
        ? String(row.external_enriched_source)
        : null,
      endereco: {
        tipoLogradouro: String(row.tipo_logradouro || ''),
        logradouro: String(row.logradouro || ''),
        numero: String(row.numero || ''),
        complemento: String(row.complemento || ''),
        bairro: String(row.bairro || ''),
        cep: String(row.cep || ''),
        municipio: String(row.municipio_nome || ''),
        uf: String(row.uf || ''),
      },
      socios,
      accountants,
      callLogs,
    };
  }

  async upsertEnrichedSnapshot(
    snapshot: ExternalCnpjSnapshot,
    providerName: string,
  ): Promise<void> {
    const clean = snapshot.cnpj.replace(/\D/g, '').padStart(14, '0');
    const cnpjBasico = clean.slice(0, 8);
    const cnpjOrdem = clean.slice(8, 12);
    const cnpjDv = clean.slice(12, 14);
    const nowIso = new Date().toISOString();

    if (snapshot.cnaePrincipal.codigo && snapshot.cnaePrincipal.descricao) {
      await this.db.execute(
        `INSERT INTO rfb_cnaes (codigo, descricao) VALUES (?, ?) ON CONFLICT (codigo) DO NOTHING`,
        [snapshot.cnaePrincipal.codigo, snapshot.cnaePrincipal.descricao],
      );
    }
    for (const sec of snapshot.cnaesSecundarios) {
      if (sec.codigo && sec.descricao) {
        await this.db.execute(
          `INSERT INTO rfb_cnaes (codigo, descricao) VALUES (?, ?) ON CONFLICT (codigo) DO NOTHING`,
          [sec.codigo, sec.descricao],
        );
      }
    }
    if (snapshot.naturezaJuridicaCodigo && snapshot.naturezaJuridicaDescricao) {
      await this.db.execute(
        `INSERT INTO rfb_naturezas (codigo, descricao) VALUES (?, ?) ON CONFLICT (codigo) DO NOTHING`,
        [snapshot.naturezaJuridicaCodigo, snapshot.naturezaJuridicaDescricao],
      );
    }
    if (snapshot.motivoSituacaoCodigo && snapshot.motivoSituacaoDescricao) {
      await this.db.execute(
        `INSERT INTO rfb_motivos (codigo, descricao) VALUES (?, ?) ON CONFLICT (codigo) DO NOTHING`,
        [snapshot.motivoSituacaoCodigo, snapshot.motivoSituacaoDescricao],
      );
    }

    let municipioCodigo = snapshot.municipioCodigo;
    if (!municipioCodigo && snapshot.municipioNome) {
      const foundMun = await this.db.queryOne<{ codigo: string }>(
        `SELECT codigo FROM rfb_municipios WHERE UPPER(descricao) = UPPER(?) LIMIT 1`,
        [snapshot.municipioNome],
      );
      if (foundMun?.codigo) {
        municipioCodigo = String(foundMun.codigo);
      }
    }
    if (municipioCodigo && snapshot.municipioNome) {
      await this.db.execute(
        `INSERT INTO rfb_municipios (codigo, descricao) VALUES (?, ?) ON CONFLICT (codigo) DO NOTHING`,
        [municipioCodigo, snapshot.municipioNome],
      );
    }

    for (const socio of snapshot.socios) {
      if (socio.qualificacaoCodigo && socio.qualificacaoDescricao) {
        await this.db.execute(
          `INSERT INTO rfb_qualificacoes (codigo, descricao) VALUES (?, ?) ON CONFLICT (codigo) DO NOTHING`,
          [socio.qualificacaoCodigo, socio.qualificacaoDescricao],
        );
      }
    }

    await this.db.execute(
      `
      INSERT INTO empresas (
        cnpj_basico, razao_social, natureza_juridica, qualificacao_responsavel,
        capital_social, porte_empresa, ente_federativo
      ) VALUES (?, ?, ?, '', ?, ?, ?)
      ON CONFLICT (cnpj_basico) DO UPDATE SET
        razao_social = excluded.razao_social,
        natureza_juridica = excluded.natureza_juridica,
        capital_social = excluded.capital_social,
        porte_empresa = excluded.porte_empresa,
        ente_federativo = excluded.ente_federativo
      `,
      [
        cnpjBasico,
        snapshot.razaoSocial || `EMPRESA ${cnpjBasico}`,
        snapshot.naturezaJuridicaCodigo,
        snapshot.capitalSocial,
        snapshot.porteCodigo,
        snapshot.enteFederativo,
      ],
    );

    await this.db.execute(
      `
      INSERT INTO simples (
        cnpj_basico, opcao_simples, data_opcao_simples, data_exclusao_simples,
        opcao_mei, data_opcao_mei, data_exclusao_mei
      ) VALUES (?, ?, ?, ?, ?, '', '')
      ON CONFLICT (cnpj_basico) DO UPDATE SET
        opcao_simples = excluded.opcao_simples,
        data_opcao_simples = excluded.data_opcao_simples,
        data_exclusao_simples = excluded.data_exclusao_simples,
        opcao_mei = excluded.opcao_mei
      `,
      [
        cnpjBasico,
        snapshot.opcaoSimples || 'N',
        snapshot.dataOpcaoSimples || '',
        snapshot.dataExclusaoSimples || '',
        snapshot.opcaoMei || 'N',
      ],
    );

    const secCsv = snapshot.cnaesSecundarios.map((c) => c.codigo).join(',');
    const hasPhone = snapshot.telefone1 || snapshot.telefone2 ? 1 : 0;
    const hasEmail = snapshot.email && snapshot.email.includes('@') ? 1 : 0;

    let score = 0;
    if (snapshot.situacaoCadastral === '02') score += 35;
    if (hasPhone) score += 25;
    if (hasEmail) score += 10;
    if (snapshot.identificadorMatrizFilial === '1') score += 5;
    if (snapshot.capitalSocial >= 100_000) score += 15;
    else if (snapshot.capitalSocial >= 20_000) score += 10;
    else if (snapshot.capitalSocial > 0) score += 4;
    if (snapshot.porteCodigo === '05') score += 5;
    else if (snapshot.porteCodigo === '03') score += 4;
    else if (snapshot.porteCodigo === '01') score += 3;
    if (snapshot.dataInicioAtividade >= '20200101') score += 3;
    score = Math.min(100, score);

    await this.db.execute(
      `
      INSERT INTO estabelecimentos (
        cnpj, cnpj_basico, cnpj_ordem, cnpj_dv, identificador_matriz_filial,
        nome_fantasia, situacao_cadastral, data_situacao_cadastral, motivo_situacao_cadastral,
        data_inicio_atividade, cnae_fiscal_principal, cnae_fiscal_secundaria,
        tipo_logradouro, logradouro, numero, complemento, bairro, cep, uf, municipio_codigo,
        ddd1, telefone1, ddd2, telefone2, ddd_fax, fax, correio_eletronico,
        situacao_especial, data_situacao_especial,
        external_enriched_at, external_enriched_source,
        has_phone, has_email, call_priority_score, updated_at
      ) VALUES (
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?,
        ?, ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, '', '', ?,
        ?, ?,
        ?, ?,
        ?, ?, ?, ?
      )
      ON CONFLICT (cnpj) DO UPDATE SET
        identificador_matriz_filial = excluded.identificador_matriz_filial,
        nome_fantasia = excluded.nome_fantasia,
        situacao_cadastral = excluded.situacao_cadastral,
        data_situacao_cadastral = excluded.data_situacao_cadastral,
        motivo_situacao_cadastral = excluded.motivo_situacao_cadastral,
        data_inicio_atividade = excluded.data_inicio_atividade,
        cnae_fiscal_principal = excluded.cnae_fiscal_principal,
        cnae_fiscal_secundaria = excluded.cnae_fiscal_secundaria,
        tipo_logradouro = excluded.tipo_logradouro,
        logradouro = excluded.logradouro,
        numero = excluded.numero,
        complemento = excluded.complemento,
        bairro = excluded.bairro,
        cep = excluded.cep,
        uf = excluded.uf,
        municipio_codigo = excluded.municipio_codigo,
        ddd1 = CASE WHEN excluded.ddd1 <> '' THEN excluded.ddd1 ELSE estabelecimentos.ddd1 END,
        telefone1 = CASE WHEN excluded.telefone1 <> '' THEN excluded.telefone1 ELSE estabelecimentos.telefone1 END,
        ddd2 = CASE WHEN excluded.ddd2 <> '' THEN excluded.ddd2 ELSE estabelecimentos.ddd2 END,
        telefone2 = CASE WHEN excluded.telefone2 <> '' THEN excluded.telefone2 ELSE estabelecimentos.telefone2 END,
        correio_eletronico = CASE WHEN excluded.correio_eletronico <> '' THEN excluded.correio_eletronico ELSE estabelecimentos.correio_eletronico END,
        situacao_especial = excluded.situacao_especial,
        data_situacao_especial = excluded.data_situacao_especial,
        external_enriched_at = excluded.external_enriched_at,
        external_enriched_source = excluded.external_enriched_source,
        has_phone = CASE WHEN excluded.has_phone = 1 THEN 1 ELSE estabelecimentos.has_phone END,
        has_email = CASE WHEN excluded.has_email = 1 THEN 1 ELSE estabelecimentos.has_email END,
        call_priority_score = excluded.call_priority_score,
        updated_at = excluded.updated_at
      `,
      [
        clean,
        cnpjBasico,
        cnpjOrdem,
        cnpjDv,
        snapshot.identificadorMatrizFilial || '1',
        snapshot.nomeFantasia || '',
        snapshot.situacaoCadastral || '02',
        snapshot.dataSituacaoCadastral || '',
        snapshot.motivoSituacaoCodigo || '',
        snapshot.dataInicioAtividade || '',
        snapshot.cnaePrincipal.codigo || '',
        secCsv,
        snapshot.tipoLogradouro || '',
        snapshot.logradouro || '',
        snapshot.numero || '',
        snapshot.complemento || '',
        snapshot.bairro || '',
        snapshot.cep || '',
        snapshot.uf || '',
        municipioCodigo || '',
        snapshot.ddd1 || '',
        snapshot.telefone1 || '',
        snapshot.ddd2 || '',
        snapshot.telefone2 || '',
        snapshot.email || '',
        snapshot.situacaoEspecial || '',
        snapshot.dataSituacaoEspecial || '',
        nowIso,
        providerName,
        hasPhone,
        hasEmail,
        score,
        nowIso,
      ],
    );

    if (snapshot.socios.length > 0) {
      await this.db.execute(`DELETE FROM socios WHERE cnpj_basico = ?`, [cnpjBasico]);
      for (const s of snapshot.socios) {
        await this.db.execute(
          `
          INSERT INTO socios (
            cnpj_basico, identificador_socio, nome_socio, cnpj_cpf_socio,
            qualificacao_socio, data_entrada_sociedade, pais,
            representante_legal, nome_representante, qualificacao_representante, faixa_etaria
          ) VALUES (?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?)
          `,
          [
            cnpjBasico,
            s.identificadorSocio || '2',
            s.nomeSocio,
            s.cnpjCpfSocio || '',
            s.qualificacaoCodigo || '',
            s.dataEntradaSociedade || '',
            s.representanteLegal || '',
            s.nomeRepresentante || '',
            s.qualificacaoRepresentante || '',
            s.faixaEtaria || '',
          ],
        );
      }
    }
  }

  async getProspectStats(uf: string): Promise<ProspectStats> {
    const windows = computeDateWindows();
    const anniv = this.buildAnniversarySql(windows);

    const summary = await this.db.queryOne<Record<string, unknown>>(
      `
      SELECT
        COUNT(*) AS total_cnpjs,
        SUM(CASE WHEN e.situacao_cadastral = '02' THEN 1 ELSE 0 END) AS active_cnpjs,
        SUM(CASE WHEN e.has_phone = 1 THEN 1 ELSE 0 END) AS with_phone,
        SUM(CASE WHEN e.situacao_cadastral = '02' AND e.has_phone = 1 AND e.call_status IN ('nao_contatado', 'callback') THEN 1 ELSE 0 END) AS ready_to_call,
        SUM(CASE WHEN e.call_status = 'callback' THEN 1 ELSE 0 END) AS callbacks_pending,
        SUM(CASE WHEN e.call_status = 'interessado' THEN 1 ELSE 0 END) AS interested_count,
        SUM(CASE WHEN e.call_status = 'convertido' THEN 1 ELSE 0 END) AS converted_count,
        SUM(CASE WHEN e.situacao_cadastral = '02' AND e.data_inicio_atividade >= ? THEN 1 ELSE 0 END) AS under_1y,
        SUM(CASE WHEN e.situacao_cadastral = '02' AND e.data_inicio_atividade BETWEEN ? AND ? THEN 1 ELSE 0 END) AS nearing_1y,
        SUM(CASE WHEN e.situacao_cadastral = '02' AND e.data_inicio_atividade >= ? THEN 1 ELSE 0 END) AS brand_new_90d,
        SUM(CASE WHEN e.situacao_cadastral = '02' AND e.data_inicio_atividade < ? AND ${anniv.sql} THEN 1 ELSE 0 END) AS anniversary_45d,
        SUM(CASE WHEN e.situacao_cadastral = '02' AND (s.opcao_mei IS NULL OR s.opcao_mei <> 'S') THEN 1 ELSE 0 END) AS non_mei_active
      FROM estabelecimentos e
      LEFT JOIN simples s ON s.cnpj_basico = e.cnpj_basico
      WHERE e.uf = ?
      `,
      [
        windows.minus1y,
        windows.nearing1yStart,
        windows.nearing1yEnd,
        windows.minus90d,
        windows.minus1y,
        ...anniv.params,
        uf,
      ],
    );

    const withAccRow = await this.db.queryOne<{ qty: number }>(
      `
      SELECT COUNT(DISTINCT ca.cnpj) AS qty
      FROM cnpj_accountants ca
      INNER JOIN estabelecimentos e ON e.cnpj = ca.cnpj
      WHERE e.uf = ?
      `,
      [uf],
    );
    const totalAccRow = await this.db.queryOne<{ qty: number }>(
      `SELECT COUNT(*) AS qty FROM accountants WHERE uf = ?`,
      [uf],
    );

    const activeCnpjs = Number(summary?.active_cnpjs ?? 0);
    const under1Year = Number(summary?.under_1y ?? 0);
    const nearing1Year = Number(summary?.nearing_1y ?? 0);
    const brandNew90d = Number(summary?.brand_new_90d ?? 0);
    const anniversaryWindow45d = Number(summary?.anniversary_45d ?? 0);

    const nearingPage = await this.searchCnpjs({
      uf,
      preset: 'nearing_1y',
      hasPhone: true,
      callStatus: 'nao_contatado',
      sortBy: 'opened',
      sortDir: 'desc',
      page: 1,
      pageSize: 1,
    });
    let nextRecommended = nearingPage.items[0] ?? null;
    if (!nextRecommended) {
      const fallback = await this.searchCnpjs({
        uf,
        preset: 'ready_to_call',
        sortBy: 'opened',
        sortDir: 'desc',
        page: 1,
        pageSize: 1,
      });
      nextRecommended = fallback.items[0] ?? null;
    }

    const withAccountant = Number(withAccRow?.qty ?? 0);

    return {
      totalCnpjs: Number(summary?.total_cnpjs ?? 0),
      activeCnpjs,
      withPhone: Number(summary?.with_phone ?? 0),
      withAccountant,
      readyToCall: Number(summary?.ready_to_call ?? 0),
      callbacksPending: Number(summary?.callbacks_pending ?? 0),
      interestedCount: Number(summary?.interested_count ?? 0),
      convertedCount: Number(summary?.converted_count ?? 0),
      totalAccountants: Number(totalAccRow?.qty ?? 0),
      under1Year,
      nearing1Year,
      brandNew90d,
      anniversaryWindow45d,
      nonMeiActive: Number(summary?.non_mei_active ?? 0),
      cohorts: [
        { id: 'nearing_1y', label: 'Próxima de completar 1 ano', count: nearing1Year, hint: '9 a 12 meses de atividade' },
        { id: 'brand_new_90d', label: 'Empresas recém-abertas', count: brandNew90d, hint: 'Até 90 dias de atividade' },
        { id: 'anniversary_window', label: 'Aniversário de atividade', count: anniversaryWindow45d, hint: 'Data de abertura próxima' },
        { id: 'with_accountant', label: 'Com Contador Mapeado', count: withAccountant, hint: 'Canal parceiro contábil' },
      ],
      topStates: [{
        uf,
        count: activeCnpjs,
        renewalCount: nearing1Year + brandNew90d + anniversaryWindow45d,
      }],
      nextRecommended,
    };
  }

  async getFilterOptions(uf?: string): Promise<FilterOptions> {
    const callStatuses: CallStatus[] = [
      'nao_contatado',
      'tentativa',
      'contato_contador',
      'interessado',
      'callback',
      'descartado',
      'convertido',
    ];

     
    try {
      const preStates = await this.db.query<{ uf: string; count: number }>(
        `SELECT uf, count FROM rfb_facet_states ORDER BY uf ASC`,
      );
      if (preStates.length > 0) {
        const preCnaes = await this.db.query<{ codigo: string; descricao: string; count: number }>(
          `SELECT codigo, descricao, count FROM rfb_facet_cnaes ORDER BY count DESC LIMIT 50`,
        );
        const munLimit = uf ? 200 : 80;
        const preMuns = uf
          ? await this.db.query<{ codigo: string; descricao: string; uf: string; count: number }>(
              `SELECT codigo, descricao, uf, count FROM rfb_facet_municipios WHERE uf = ? ORDER BY count DESC LIMIT ${munLimit}`,
              [uf.toUpperCase()],
            )
          : await this.db.query<{ codigo: string; descricao: string; uf: string; count: number }>(
              `SELECT codigo, descricao, uf, count FROM rfb_facet_municipios ORDER BY count DESC LIMIT ${munLimit}`,
            );

        return {
          states: preStates.map((s) => ({ uf: s.uf, count: Number(s.count) })),
          topCnaes: preCnaes.map((c) => ({
            codigo: c.codigo,
            descricao: c.descricao,
            count: Number(c.count),
          })),
          municipalities: preMuns.map((m) => ({
            codigo: m.codigo,
            descricao: m.descricao,
            uf: m.uf,
            count: Number(m.count),
          })),
          callStatuses,
        };
      }
    } catch {
       
    }

    const states = await this.db.query<{ uf: string; count: number }>(`
      SELECT uf, COUNT(*) AS count
      FROM estabelecimentos
      WHERE uf <> ''
      GROUP BY uf
      ORDER BY uf ASC
    `);

    const topCnaes = await this.db.query<{ codigo: string; descricao: string; count: number }>(`
      SELECT e.cnae_fiscal_principal AS codigo, COALESCE(c.descricao, e.cnae_fiscal_principal) AS descricao, COUNT(*) AS count
      FROM estabelecimentos e
      LEFT JOIN rfb_cnaes c ON c.codigo = e.cnae_fiscal_principal
      WHERE e.cnae_fiscal_principal <> ''
      GROUP BY e.cnae_fiscal_principal, c.descricao
      ORDER BY count DESC
      LIMIT 50
    `);

    const munWhere = uf
      ? `WHERE e.uf = ? AND e.municipio_codigo <> ''`
      : `WHERE e.municipio_codigo <> ''`;
    const munParams = uf ? [uf.toUpperCase()] : [];
    const munLimit = uf ? 200 : 80;
    const municipalities = await this.db.query<{
      codigo: string;
      descricao: string;
      uf: string;
      count: number;
    }>(
      `
      SELECT e.municipio_codigo AS codigo, COALESCE(m.descricao, e.municipio_codigo) AS descricao, e.uf, COUNT(*) AS count
      FROM estabelecimentos e
      LEFT JOIN rfb_municipios m ON m.codigo = e.municipio_codigo
      ${munWhere}
      GROUP BY e.municipio_codigo, m.descricao, e.uf
      ORDER BY count DESC
      LIMIT ${munLimit}
      `,
      munParams,
    );

    return {
      states: states.map((s) => ({ uf: s.uf, count: Number(s.count) })),
      topCnaes: topCnaes.map((c) => ({
        codigo: c.codigo,
        descricao: c.descricao,
        count: Number(c.count),
      })),
      municipalities: municipalities.map((m) => ({
        codigo: m.codigo,
        descricao: m.descricao,
        uf: m.uf,
        count: Number(m.count),
      })),
      callStatuses,
    };
  }

  async recordCallLog(input: CreateCallLogInput): Promise<CallLogRecord> {
    const cnpj = input.cnpj.replace(/\D/g, '');
    const nowIso = new Date().toISOString();
    const res = await this.db.execute(
      `
      INSERT INTO call_logs (
        cnpj, accountant_id, outcome, contacted_person, phone_used,
        notes, next_callback_at, created_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
      [
        cnpj,
        input.accountantId ?? null,
        input.outcome,
        input.contactedPerson ?? '',
        input.phoneUsed ?? '',
        input.notes ?? '',
        input.nextCallbackAt ?? null,
        input.createdBy ?? 'operador',
        nowIso,
      ],
    );

    const nextStatus = mapOutcomeToCallStatus(input.outcome);
    await this.db.execute(
      `
      UPDATE estabelecimentos
      SET call_status = ?, last_called_at = ?, next_callback_at = ?, updated_at = ?
      WHERE cnpj = ?
      `,
      [nextStatus, nowIso, input.nextCallbackAt ?? null, nowIso, cnpj],
    );

    return {
      id: res.lastInsertId ?? 0,
      cnpj,
      accountantId: input.accountantId ?? null,
      outcome: input.outcome,
      contactedPerson: input.contactedPerson ?? '',
      phoneUsed: input.phoneUsed ?? '',
      notes: input.notes ?? '',
      nextCallbackAt: input.nextCallbackAt ?? null,
      createdBy: input.createdBy ?? 'operador',
      createdAt: nowIso,
    };
  }

  async getLastIngestionRun(): Promise<{
    referenceMonth: string;
    mode: string;
    estabelecimentosCount: number;
    empresasCount: number;
    accountantsDetected: number;
    createdAt: string;
  } | null> {
    const row = await this.db.queryOne<Record<string, unknown>>(`
      SELECT reference_month, mode, estabelecimentos_count, empresas_count, accountants_detected, created_at
      FROM ingestion_runs
      ORDER BY id DESC
      LIMIT 1
    `);
    if (!row) return null;
    return {
      referenceMonth: String(row.reference_month || ''),
      mode: String(row.mode || ''),
      estabelecimentosCount: Number(row.estabelecimentos_count ?? 0),
      empresasCount: Number(row.empresas_count ?? 0),
      accountantsDetected: Number(row.accountants_detected ?? 0),
      createdAt: String(row.created_at || ''),
    };
  }
}

