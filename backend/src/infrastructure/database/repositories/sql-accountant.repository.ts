import { Inject, Injectable } from '@nestjs/common';
import {
  AccountantCompanySocioPreview,
  AccountantDetail,
  AccountantRecord,
  AccountantSocioInsight,
  UpsertCnpjAccountantInput,
} from '../../../domain/entities/accountant.entity';
import { CallStatus, CnpjListItem, PaginatedResult } from '../../../domain/entities/cnpj.entity';
import { CommercialInsightSignal } from '../../../domain/entities/socio.entity';
import { AccountantRepositoryPort } from '../../../domain/ports/accountant-repository.port';
import { DatabaseAdapterPort } from '../../../domain/ports/database.port';
import { DATABASE_ADAPTER } from '../../../domain/ports/tokens';
import { classifyCompanyLifecycle, computeDateWindows } from './sql-cnpj.repository';
import { formatFaixaEtariaLabel } from './sql-socio.repository';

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

/**
 * Repositório SQL portável (SQLite + PostgreSQL) para gestão de Contadores,
 * enriquecimento explícito de CNPJs (sem alterações implícitas de prioridade)
 * e visualização relacional completa da carteira de clientes de cada contador.
 */
@Injectable()
export class SqlAccountantRepository implements AccountantRepositoryPort {
  constructor(
    @Inject(DATABASE_ADAPTER) private readonly db: DatabaseAdapterPort,
  ) {}

  async listAccountants(params: {
    search?: string;
    uf?: string;
    origem?: string;
    page: number;
    pageSize: number;
  }): Promise<PaginatedResult<AccountantRecord>> {
    const page = Math.max(1, params.page || 1);
    const pageSize = Math.min(100, Math.max(1, params.pageSize || 25));
    const offset = (page - 1) * pageSize;

    const clauses: string[] = [];
    const values: unknown[] = [];

    if (params.search && params.search.trim().length > 0) {
      const like = `%${params.search.trim().toLowerCase()}%`;
      clauses.push(
        `(LOWER(a.nome) LIKE ? OR LOWER(a.escritorio) LIKE ? OR LOWER(a.email) LIKE ? OR LOWER(a.crc) LIKE ?)`,
      );
      values.push(like, like, like, like);
    }
    if (params.uf) {
      clauses.push(`a.uf = ?`);
      values.push(params.uf.toUpperCase());
    }
    if (params.origem) {
      clauses.push(`a.origem = ?`);
      values.push(params.origem);
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';

    const countRow = await this.db.queryOne<{ total: number }>(
      `SELECT COUNT(*) AS total FROM accountants a ${whereSql}`,
      values,
    );
    const total = Number(countRow?.total ?? 0);

    const rows = await this.db.query<Record<string, unknown>>(
      `
      SELECT
        a.*,
        (SELECT COUNT(*) FROM cnpj_accountants ca WHERE ca.accountant_id = a.id) AS linked_cnpj_count
      FROM accountants a
      ${whereSql}
      ORDER BY linked_cnpj_count DESC, a.confianca DESC, a.id DESC
      LIMIT ? OFFSET ?
      `,
      [...values, pageSize, offset],
    );

    const items: AccountantRecord[] = rows.map((r) => ({
      id: Number(r.id),
      nome: String(r.nome || ''),
      escritorio: String(r.escritorio || ''),
      crc: String(r.crc || ''),
      cnpjEscritorio: String(r.cnpj_escritorio || ''),
      telefone: String(r.telefone || ''),
      whatsapp: String(r.whatsapp || ''),
      email: String(r.email || ''),
      uf: String(r.uf || ''),
      municipio: String(r.municipio || ''),
      origem: String(r.origem || 'manual'),
      confianca: Number(r.confianca ?? 50),
      observacoes: String(r.observacoes || ''),
      linkedCnpjCount: Number(r.linked_cnpj_count ?? 0),
      createdAt: String(r.created_at || ''),
      updatedAt: String(r.updated_at || ''),
    }));

    return {
      items,
      total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    };
  }

  /**
   * Retorna o perfil relacional completo de um contador com insights agregados da sua
   * carteira de CNPJs (ativos, renovação 1 ano, < 1 ano, distribuição por UF, top CNAEs,
   * status de contato e lista de empresas vinculadas).
   */
  async findAccountantDetail(accountantId: number): Promise<AccountantDetail | null> {
    const row = await this.db.queryOne<Record<string, unknown>>(
      `
      SELECT
        a.*,
        (SELECT COUNT(*) FROM cnpj_accountants ca WHERE ca.accountant_id = a.id) AS linked_cnpj_count
      FROM accountants a
      WHERE a.id = ?
      `,
      [accountantId],
    );
    if (!row) return null;

    const accSummary = {
      id: Number(row.id),
      nome: String(row.nome || ''),
      escritorio: String(row.escritorio || ''),
      crc: String(row.crc || ''),
      telefone: String(row.telefone || ''),
      whatsapp: String(row.whatsapp || ''),
      email: String(row.email || ''),
      origem: String(row.origem || 'manual'),
      confianca: Number(row.confianca ?? 50),
      observacoes: String(row.observacoes || ''),
    };

    const linkedRows = await this.db.query<Record<string, unknown>>(
      `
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
      FROM cnpj_accountants ca
      JOIN estabelecimentos e ON e.cnpj = ca.cnpj
      JOIN empresas emp ON emp.cnpj_basico = e.cnpj_basico
      LEFT JOIN simples s ON s.cnpj_basico = e.cnpj_basico
      LEFT JOIN rfb_cnaes cnae ON cnae.codigo = e.cnae_fiscal_principal
      LEFT JOIN rfb_municipios mun ON mun.codigo = e.municipio_codigo
      WHERE ca.accountant_id = ?
      ORDER BY e.data_inicio_atividade DESC, emp.capital_social DESC
      LIMIT 100
      `,
      [accountantId],
    );

    const windows = computeDateWindows();
    const enrichmentStatus =
      accSummary.origem === 'manual' || accSummary.origem === 'csv_import'
        ? ('enriquecido_manual' as const)
        : ('detectado_rfb' as const);

    const linkedCnpjs: CnpjListItem[] = linkedRows.map((r) => {
      const sit = String(r.situacao_cadastral || '');
      const porte = String(r.porte_empresa || '');
      const dataInicio = String(r.data_inicio_atividade || '');
      const lifecycle = classifyCompanyLifecycle(dataInicio, windows);
      return {
        cnpj: String(r.cnpj),
        cnpjBasico: String(r.cnpj_basico || ''),
        razaoSocial: String(r.razao_social || ''),
        nomeFantasia: String(r.nome_fantasia || ''),
        situacaoCadastral: sit,
        situacaoLabel: SITUACAO_LABELS[sit] || sit || 'Desconhecida',
        dataInicioAtividade: dataInicio,
        ageMonths: lifecycle.ageMonths,
        lifecycleStage: lifecycle.lifecycleStage,
        salesTriggerLabel: lifecycle.salesTriggerLabel,
        cnaePrincipal: String(r.cnae_fiscal_principal || ''),
        cnaeDescricao: String(r.cnae_descricao || ''),
        uf: String(r.uf || ''),
        municipio: String(r.municipio_nome || ''),
        bairro: String(r.bairro || ''),
        cep: String(r.cep || ''),
        capitalSocial: Number(r.capital_social ?? 0),
        porteEmpresa: porte,
        porteLabel: PORTE_LABELS[porte] || porte || 'Não informado',
        opcaoSimples: String(r.opcao_simples || 'N'),
        opcaoMei: String(r.opcao_mei || 'N'),
        telefonePrincipal: formatPhone(String(r.ddd1 || ''), String(r.telefone1 || '')),
        telefoneSecundario: formatPhone(String(r.ddd2 || ''), String(r.telefone2 || '')),
        email: String(r.correio_eletronico || ''),
        hasPhone: Number(r.has_phone) === 1,
        hasEmail: Number(r.has_email) === 1,
        callStatus: String(r.call_status || 'nao_contatado') as CallStatus,
        callPriorityScore: Number(r.call_priority_score ?? 0),
        enrichmentStatus,
        lastCalledAt: r.last_called_at ? String(r.last_called_at) : null,
        nextCallbackAt: r.next_callback_at ? String(r.next_callback_at) : null,
        accountant: accSummary,
      };
    });

    const stateMap = new Map<string, number>();
    const cnaeMap = new Map<string, { descricao: string; count: number }>();
    const statusMap = new Map<string, number>();
    const porteMap = new Map<string, number>();
    const seenCapitalBasicos = new Set<string>();

    let activeCnpjs = 0;
    let nearing1YearCount = 0;
    let under1YearCount = 0;
    let anniversary45dCount = 0;
    let calledCnpjsCount = 0;
    let totalCapitalSocial = 0;
    let simplesCount = 0;
    let meiCount = 0;
    let presumidoRealCount = 0;

    for (const item of linkedCnpjs) {
      if (item.situacaoCadastral === '02') activeCnpjs += 1;
      if (item.lifecycleStage === 'nearing_1y') nearing1YearCount += 1;
      if (
        item.lifecycleStage === 'brand_new_90d' ||
        item.lifecycleStage === 'nearing_1y' ||
        item.lifecycleStage === 'under_1y'
      ) {
        under1YearCount += 1;
      }
      if (item.lifecycleStage === 'anniversary_window') anniversary45dCount += 1;
      if (item.callStatus !== 'nao_contatado') calledCnpjsCount += 1;
      if (!seenCapitalBasicos.has(item.cnpjBasico)) {
        seenCapitalBasicos.add(item.cnpjBasico);
        totalCapitalSocial += item.capitalSocial;
      }
      if (item.opcaoMei === 'S') meiCount += 1;
      else if (item.opcaoSimples === 'S') simplesCount += 1;
      else presumidoRealCount += 1;

      if (item.uf) {
        stateMap.set(item.uf, (stateMap.get(item.uf) || 0) + 1);
      }
      if (item.cnaePrincipal) {
        const cur = cnaeMap.get(item.cnaePrincipal);
        cnaeMap.set(item.cnaePrincipal, {
          descricao: item.cnaeDescricao || item.cnaePrincipal,
          count: (cur?.count || 0) + 1,
        });
      }
      statusMap.set(item.callStatus, (statusMap.get(item.callStatus) || 0) + 1);
      const pLabel = item.porteLabel || 'Não informado';
      porteMap.set(pLabel, (porteMap.get(pLabel) || 0) + 1);
    }

    // Carrega sócios (QSA) do próprio escritório contábil (quando cnpj_escritorio existir)
    const cnpjEscritorio = String(row.cnpj_escritorio || '').trim();
    const officeBasico = cnpjEscritorio.replace(/\D/g, '').slice(0, 8);
    let officeSocios: AccountantSocioInsight[] = [];

    if (officeBasico.length === 8) {
      const officeRows = await this.db.query<Record<string, unknown>>(
        `
        SELECT
          s.nome_socio,
          s.cnpj_cpf_socio,
          s.identificador_socio,
          s.faixa_etaria,
          COALESCE(q.descricao, s.qualificacao_socio, '') AS qualificacao_descricao
        FROM socios s
        LEFT JOIN rfb_qualificacoes q ON q.codigo = s.qualificacao_socio
        WHERE s.cnpj_basico = ?
          AND s.nome_socio IS NOT NULL
          AND TRIM(s.nome_socio) <> ''
        LIMIT 30
        `,
        [officeBasico],
      );
      const officeMap = new Map<string, AccountantSocioInsight>();
      for (const sr of officeRows) {
        const name = String(sr.nome_socio || '').trim();
        const cpf = String(sr.cnpj_cpf_socio || '').trim();
        const key = `${name.toUpperCase()}|${cpf}`;
        const qual = String(sr.qualificacao_descricao || '').trim();
        const existing = officeMap.get(key);
        if (existing) {
          if (qual && !existing.qualificacoes.includes(qual)) existing.qualificacoes.push(qual);
        } else {
          officeMap.set(key, {
            nomeSocio: name,
            cnpjCpfSocio: cpf,
            identificadorSocio: String(sr.identificador_socio || '2'),
            faixaEtaria: String(sr.faixa_etaria || ''),
            faixaEtariaLabel: formatFaixaEtariaLabel(String(sr.faixa_etaria || '')),
            qualificacoes: qual ? [qual] : [],
            companiesInPortfolio: 1,
            totalCapitalInPortfolio: 0,
            sampleCompanyNames: [accSummary.escritorio || accSummary.nome],
          });
        }
      }
      officeSocios = Array.from(officeMap.values());
    }

    // Carrega sócios (QSA) presentes nas empresas da carteira desse contador
    const portfolioBasicos = Array.from(
      new Set(linkedCnpjs.map((c) => c.cnpjBasico).filter(Boolean)),
    ).slice(0, 100);
    const companyMetaByBasico = new Map<string, { razaoSocial: string; capitalSocial: number }>();
    for (const c of linkedCnpjs) {
      if (!companyMetaByBasico.has(c.cnpjBasico)) {
        companyMetaByBasico.set(c.cnpjBasico, {
          razaoSocial: c.razaoSocial,
          capitalSocial: c.capitalSocial,
        });
      }
    }

    const companySocios: Record<string, AccountantCompanySocioPreview[]> = {};
    const portfolioSocioMap = new Map<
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

    if (portfolioBasicos.length > 0) {
      const ph = portfolioBasicos.map(() => '?').join(',');
      const socioRows = await this.db.query<Record<string, unknown>>(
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
        WHERE s.cnpj_basico IN (${ph})
          AND s.nome_socio IS NOT NULL
          AND TRIM(s.nome_socio) <> ''
        LIMIT 800
        `,
        portfolioBasicos,
      );

      for (const sr of socioRows) {
        const basico = String(sr.cnpj_basico || '').trim();
        const name = String(sr.nome_socio || '').trim();
        if (!name || !basico) continue;
        const cpf = String(sr.cnpj_cpf_socio || '').trim();
        const qual = String(sr.qualificacao_descricao || '').trim();

        if (!companySocios[basico]) companySocios[basico] = [];
        if (
          companySocios[basico].length < 6 &&
          !companySocios[basico].some((x) => x.nomeSocio === name && x.cnpjCpfSocio === cpf)
        ) {
          companySocios[basico].push({
            nomeSocio: name,
            cnpjCpfSocio: cpf,
            qualificacaoDescricao: qual,
          });
        }

        const key = `${name.toUpperCase()}|${cpf}`;
        let entry = portfolioSocioMap.get(key);
        if (!entry) {
          entry = {
            nomeSocio: name,
            cnpjCpfSocio: cpf,
            identificadorSocio: String(sr.identificador_socio || '2'),
            faixaEtaria: String(sr.faixa_etaria || ''),
            qualificacoes: new Set<string>(),
            basicos: new Set<string>(),
          };
          portfolioSocioMap.set(key, entry);
        }
        if (qual) entry.qualificacoes.add(qual);
        entry.basicos.add(basico);
      }
    }

    const portfolioSocios: AccountantSocioInsight[] = Array.from(portfolioSocioMap.values())
      .map((s) => {
        let cap = 0;
        const names: string[] = [];
        for (const b of s.basicos) {
          const meta = companyMetaByBasico.get(b);
          if (meta) {
            cap += meta.capitalSocial;
            if (names.length < 4) names.push(meta.razaoSocial);
          }
        }
        return {
          nomeSocio: s.nomeSocio,
          cnpjCpfSocio: s.cnpjCpfSocio,
          identificadorSocio: s.identificadorSocio,
          faixaEtaria: s.faixaEtaria,
          faixaEtariaLabel: formatFaixaEtariaLabel(s.faixaEtaria),
          qualificacoes: Array.from(s.qualificacoes).slice(0, 3),
          companiesInPortfolio: s.basicos.size,
          totalCapitalInPortfolio: cap,
          sampleCompanyNames: names,
        };
      })
      .sort(
        (a, b) =>
          b.companiesInPortfolio - a.companiesInPortfolio ||
          b.totalCapitalInPortfolio - a.totalCapitalInPortfolio ||
          a.nomeSocio.localeCompare(b.nomeSocio),
      )
      .slice(0, 60);

    // Sinais comerciais práticos para parceria Notorium com o contador
    const commercialSignals: CommercialInsightSignal[] = [];
    const totalLinked = Number(row.linked_cnpj_count ?? linkedCnpjs.length);
    const renewalCount = nearing1YearCount + anniversary45dCount;
    if (renewalCount > 0 || under1YearCount > 0) {
      commercialSignals.push({
        kind: 'opportunity',
        title: `Potencial de Parceria e-CNPJ A1/A3`,
        detail: `${nearing1YearCount} empresas prestes a 1 ano, ${under1YearCount} com menos de 1 ano e ${anniversary45dCount} em aniversário (±45d) nesta carteira.`,
      });
    }
    if (portfolioSocios.length > 0 || officeSocios.length > 0) {
      commercialSignals.push({
        kind: 'network',
        title: `${portfolioSocios.length} Decisores (QSA) Mapeados na Carteira`,
        detail:
          officeSocios.length > 0
            ? `Inclui ${officeSocios.length} sócio(s) do próprio escritório contábil — clique em qualquer pessoa para abrir o dossiê societário completo.`
            : `Clique em qualquer sócio abaixo para expandir todas as empresas e co-sócios ligados a ele no Brasil.`,
      });
    }
    if (totalLinked >= 5) {
      commercialSignals.push({
        kind: 'profile',
        title: `Carteira Relevante (${totalLinked} CNPJs vinculados)`,
        detail: `${activeCnpjs} ativos na amostra (${simplesCount} Simples · ${presumidoRealCount} Presumido/Real · ${meiCount} MEI).`,
      });
    }

    return {
      ...accSummary,
      cnpjEscritorio,
      uf: String(row.uf || ''),
      municipio: String(row.municipio || ''),
      linkedCnpjCount: totalLinked,
      createdAt: String(row.created_at || ''),
      updatedAt: String(row.updated_at || ''),
      insights: {
        totalLinkedCnpjs: totalLinked,
        activeCnpjs,
        nearing1YearCount,
        under1YearCount,
        anniversary45dCount,
        calledCnpjsCount,
        totalCapitalSocial,
        totalUniqueSocios: portfolioSocioMap.size,
        simplesCount,
        meiCount,
        presumidoRealCount,
        statesBreakdown: Array.from(stateMap.entries())
          .map(([uf, count]) => ({ uf, count }))
          .sort((a, b) => b.count - a.count),
        topCnaes: Array.from(cnaeMap.entries())
          .map(([codigo, v]) => ({ codigo, descricao: v.descricao, count: v.count }))
          .sort((a, b) => b.count - a.count)
          .slice(0, 6),
        callStatusBreakdown: Array.from(statusMap.entries())
          .map(([status, count]) => ({ status, count }))
          .sort((a, b) => b.count - a.count),
        porteBreakdown: Array.from(porteMap.entries())
          .map(([porte, count]) => ({ porte, count }))
          .sort((a, b) => b.count - a.count),
        commercialSignals,
      },
      officeSocios,
      portfolioSocios,
      companySocios,
      linkedCnpjs,
    };
  }

  /**
   * Realiza enriquecimento explícito do CNPJ com os dados do contador informado,
   * registrando origem (`manual` ou `csv_import`) e confiança sem alterar pontuações implícitas.
   */
  async upsertAndLinkToCnpj(
    rawCnpj: string,
    input: UpsertCnpjAccountantInput,
  ): Promise<AccountantRecord> {
    const cnpj = rawCnpj.replace(/\D/g, '');
    const nowIso = new Date().toISOString();
    const origem = input.origem || 'manual';
    const confianca = typeof input.confianca === 'number' ? input.confianca : 100;

    let accountantId = input.accountantId;

    if (accountantId) {
      await this.db.execute(
        `
        UPDATE accountants
        SET nome = ?, escritorio = ?, crc = ?, cnpj_escritorio = ?,
            telefone = ?, whatsapp = ?, email = ?, uf = ?, municipio = ?,
            origem = ?, confianca = ?, observacoes = ?, updated_at = ?
        WHERE id = ?
        `,
        [
          input.nome,
          input.escritorio ?? '',
          input.crc ?? '',
          input.cnpjEscritorio ?? '',
          input.telefone ?? '',
          input.whatsapp ?? input.telefone ?? '',
          input.email ?? '',
          input.uf ?? '',
          input.municipio ?? '',
          origem,
          confianca,
          input.observacoes ?? '',
          nowIso,
          accountantId,
        ],
      );
    } else {
      const inserted = await this.db.execute(
        `
        INSERT INTO accountants (
          nome, escritorio, crc, cnpj_escritorio, telefone, whatsapp, email,
          uf, municipio, origem, confianca, observacoes, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `,
        [
          input.nome,
          input.escritorio ?? '',
          input.crc ?? '',
          input.cnpjEscritorio ?? '',
          input.telefone ?? '',
          input.whatsapp ?? input.telefone ?? '',
          input.email ?? '',
          input.uf ?? '',
          input.municipio ?? '',
          origem,
          confianca,
          input.observacoes ?? '',
          nowIso,
          nowIso,
        ],
      );
      accountantId = inserted.lastInsertId ?? 0;
    }

    await this.db.execute(
      `UPDATE cnpj_accountants SET is_primary = 0 WHERE cnpj = ? AND accountant_id <> ?`,
      [cnpj, accountantId],
    );

    const existingLink = await this.db.queryOne<{ cnpj: string }>(
      `SELECT cnpj FROM cnpj_accountants WHERE cnpj = ? AND accountant_id = ?`,
      [cnpj, accountantId],
    );

    if (existingLink) {
      await this.db.execute(
        `
        UPDATE cnpj_accountants
        SET is_primary = 1, relationship_source = ?, confidence = ?, notes = ?, linked_at = ?
        WHERE cnpj = ? AND accountant_id = ?
        `,
        [origem, confianca, input.observacoes ?? '', nowIso, cnpj, accountantId],
      );
    } else {
      await this.db.execute(
        `
        INSERT INTO cnpj_accountants (
          cnpj, accountant_id, is_primary, relationship_source, confidence, notes, linked_at
        ) VALUES (?, ?, 1, ?, ?, ?, ?)
        `,
        [cnpj, accountantId, origem, confianca, input.observacoes ?? '', nowIso],
      );
    }

    // Atualiza apenas o timestamp de auditoria (sem alterar prioridade implicitamente)
    await this.db.execute(
      `UPDATE estabelecimentos SET updated_at = ? WHERE cnpj = ?`,
      [nowIso, cnpj],
    );

    const saved = await this.db.queryOne<Record<string, unknown>>(
      `
      SELECT a.*,
             (SELECT COUNT(*) FROM cnpj_accountants ca WHERE ca.accountant_id = a.id) AS linked_cnpj_count
      FROM accountants a
      WHERE a.id = ?
      `,
      [accountantId],
    );

    return {
      id: Number(saved?.id ?? accountantId),
      nome: String(saved?.nome ?? input.nome),
      escritorio: String(saved?.escritorio ?? input.escritorio ?? ''),
      crc: String(saved?.crc ?? input.crc ?? ''),
      cnpjEscritorio: String(saved?.cnpj_escritorio ?? input.cnpjEscritorio ?? ''),
      telefone: String(saved?.telefone ?? input.telefone ?? ''),
      whatsapp: String(saved?.whatsapp ?? input.whatsapp ?? ''),
      email: String(saved?.email ?? input.email ?? ''),
      uf: String(saved?.uf ?? input.uf ?? ''),
      municipio: String(saved?.municipio ?? input.municipio ?? ''),
      origem: String(saved?.origem ?? origem),
      confianca: Number(saved?.confianca ?? confianca),
      observacoes: String(saved?.observacoes ?? input.observacoes ?? ''),
      linkedCnpjCount: Number(saved?.linked_cnpj_count ?? 1),
      createdAt: String(saved?.created_at ?? nowIso),
      updatedAt: String(saved?.updated_at ?? nowIso),
    };
  }

  async unlinkFromCnpj(rawCnpj: string, accountantId: number): Promise<boolean> {
    const cnpj = rawCnpj.replace(/\D/g, '');
    const res = await this.db.execute(
      `DELETE FROM cnpj_accountants WHERE cnpj = ? AND accountant_id = ?`,
      [cnpj, accountantId],
    );
    return res.changes > 0;
  }

  async importCsvRows(
    rows: Array<{ cnpj: string; input: UpsertCnpjAccountantInput }>,
  ): Promise<{ imported: number; skipped: number }> {
    let imported = 0;
    let skipped = 0;
    for (const row of rows) {
      const cnpj = row.cnpj.replace(/\D/g, '');
      if (cnpj.length !== 14 || !row.input.nome?.trim()) {
        skipped += 1;
        continue;
      }
      const exists = await this.db.queryOne<{ cnpj: string }>(
        `SELECT cnpj FROM estabelecimentos WHERE cnpj = ?`,
        [cnpj],
      );
      if (!exists) {
        skipped += 1;
        continue;
      }
      await this.upsertAndLinkToCnpj(cnpj, {
        ...row.input,
        origem: 'csv_import',
        confianca: 100,
      });
      imported += 1;
    }
    return { imported, skipped };
  }
}
