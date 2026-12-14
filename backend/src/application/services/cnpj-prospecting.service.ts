import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  CallLogRecord,
  CnpjDetail,
  CnpjListItem,
  CnpjSearchFilter,
  FilterOptions,
  PaginatedResult,
  ProspectStats,
} from '../../domain/entities/cnpj.entity';
import { CreateCallLogInput } from '../../domain/entities/accountant.entity';
import { CnpjRepositoryPort } from '../../domain/ports/cnpj-repository.port';
import { CNPJ_REPOSITORY } from '../../domain/ports/tokens';
import { QueryCacheService } from '../../infrastructure/cache/query-cache.service';

const VALID_OUTCOMES = new Set([
  'nao_atendeu',
  'caixa_postal',
  'contato_contador',
  'contato_socio',
  'interessado',
  'callback',
  'descartado',
  'convertido',
]);

/**
 * Serviço de aplicação responsável pela prospecção produtiva de CNPJs ("quem ligar").
 *
 * Implementação:
 * - Depende exclusivamente do port `CnpjRepositoryPort` (injetado via token `CNPJ_REPOSITORY`).
 * - Normaliza filtros numéricos, paginação (máx. 100 itens/página) e validação de CNPJ (14 dígitos).
 * - Registra histórico de ligações atualizando automaticamente o `call_status` e agendamento de retorno.
 */
@Injectable()
export class CnpjProspectingService {
  constructor(
    @Inject(CNPJ_REPOSITORY) private readonly cnpjRepo: CnpjRepositoryPort,
    @Optional() private readonly cache?: QueryCacheService,
  ) {}

  /**
   * Consulta CNPJs aplicando presets produtivos, busca estruturada/fuzzy e filtros combinados,
   * com cache LRU + deduplicação in-flight para resposta instantânea.
   */
  async searchProspects(filter: Partial<CnpjSearchFilter>): Promise<PaginatedResult<CnpjListItem>> {
    const normalized: CnpjSearchFilter = {
      ...filter,
      page: Math.max(1, Number(filter.page || 1)),
      pageSize: Math.min(100, Math.max(1, Number(filter.pageSize || 25))),
      sortBy: filter.sortBy || 'priority',
      sortDir: filter.sortDir === 'asc' ? 'asc' : 'desc',
    };
    const cacheKey = `cnpjs:${JSON.stringify(normalized)}`;
    if (this.cache) {
      return this.cache.getOrSet('search', cacheKey, () => this.cnpjRepo.searchCnpjs(normalized));
    }
    return this.cnpjRepo.searchCnpjs(normalized);
  }

  /**
   * Retorna o dossiê completo de um CNPJ (14 dígitos): dados cadastrais, endereço,
   * sócios (QSA), contadores vinculados e histórico de ligações.
   */
  async getCnpjDetail(rawCnpj: string): Promise<CnpjDetail> {
    const clean = (rawCnpj || '').replace(/\D/g, '');
    if (clean.length !== 14) {
      throw new BadRequestException('CNPJ inválido: informe exatamente 14 dígitos numéricos.');
    }
    const loader = async () => {
      const detail = await this.cnpjRepo.findCnpjDetail(clean);
      if (!detail) {
        throw new NotFoundException(`CNPJ ${clean} não encontrado na base carregada.`);
      }
      return detail;
    };
    if (this.cache) {
      return this.cache.getOrSet('detail', `cnpj:${clean}`, loader);
    }
    return loader();
  }

  /**
   * Agrega KPIs de produtividade comercial (prontos para ligar, com contador, callbacks,
   * interessados, convertidos e distribuição por UF).
   */
  async getStats(): Promise<ProspectStats> {
    if (this.cache) {
      return this.cache.getOrSet('facets', 'stats:global', () =>
        this.cnpjRepo.getProspectStats(),
      );
    }
    return this.cnpjRepo.getProspectStats();
  }

  /**
   * Retorna opções dinâmicas de filtro (UFs, top CNAEs, municípios e status de ligação)
   * cacheadas em LRU (TTL 15 min) sobre as facetas pré-computadas.
   */
  async getFilterOptions(uf?: string): Promise<FilterOptions> {
    const key = `facets:${(uf || 'ALL').toUpperCase()}`;
    if (this.cache) {
      return this.cache.getOrSet('facets', key, () => this.cnpjRepo.getFilterOptions(uf));
    }
    return this.cnpjRepo.getFilterOptions(uf);
  }

  /**
   * Registra uma ligação realizada para a empresa ou seu contador e invalida caches afetados.
   */
  async logCall(input: CreateCallLogInput): Promise<CallLogRecord> {
    const cleanCnpj = (input.cnpj || '').replace(/\D/g, '');
    if (cleanCnpj.length !== 14) {
      throw new BadRequestException('CNPJ inválido para registro de ligação.');
    }
    if (!VALID_OUTCOMES.has(input.outcome)) {
      throw new BadRequestException(`Resultado de ligação inválido: ${input.outcome}`);
    }
    const exists = await this.cnpjRepo.findCnpjDetail(cleanCnpj);
    if (!exists) {
      throw new NotFoundException(`CNPJ ${cleanCnpj} não encontrado.`);
    }
    const record = await this.cnpjRepo.recordCallLog({
      ...input,
      cnpj: cleanCnpj,
    });
    this.cache?.invalidateCnpj(cleanCnpj);
    return record;
  }
}
