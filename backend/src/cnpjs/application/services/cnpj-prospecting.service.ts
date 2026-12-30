import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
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
import { CreateCallLogInput } from '../../../accountants/domain/entities/accountant.entity';
import { CnpjRepositoryPort } from '../../domain/ports/cnpj-repository.port';
import { CNPJ_REPOSITORY } from '../../../domain/ports/tokens';
import { QueryCacheService } from '../../../infrastructure/cache/query-cache.service';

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









@Injectable()
export class CnpjProspectingService {
  constructor(
    @Inject(CNPJ_REPOSITORY) private readonly cnpjRepo: CnpjRepositoryPort,
    @Optional() private readonly cache?: QueryCacheService,
  ) {}

  



  async searchProspects(filter: Partial<CnpjSearchFilter>): Promise<PaginatedResult<CnpjListItem>> {
    const normalized: CnpjSearchFilter = {
      ...filter,
      page: Math.max(1, Number(filter.page || 1)),
      pageSize: Math.min(100, Math.max(1, Number(filter.pageSize || 25))),
      sortBy: filter.sortBy || 'priority',
      sortDir: filter.sortDir === 'asc' ? 'asc' : 'desc',
    };
    const cacheKey = `cnpjs:${JSON.stringify(normalized)}`;
    const t0 = Date.now();
    try {
      let result: PaginatedResult<CnpjListItem>;
      if (this.cache) {
        let cacheHit = false;
        result = await this.cache.getOrSet('search', cacheKey, async () => {
          cacheHit = false;
          const r = await this.cnpjRepo.searchCnpjs(normalized);
          return r as unknown as Record<string, unknown>;
        }) as unknown as PaginatedResult<CnpjListItem>;
        if (Date.now() - t0 < 5) cacheHit = true;
        console.log(`[CACHE] searchProspects ${cacheHit ? 'HIT' : 'MISS'} ${Date.now() - t0}ms page=${normalized.page} search="${normalized.search || '-'}" uf=${normalized.uf || '-'}`);
      } else {
        result = await this.cnpjRepo.searchCnpjs(normalized);
      }
      return result;
    } catch (error) {
      if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
        throw new ServiceUnavailableException('A consulta excedeu o tempo disponível. Tente restringir os filtros.');
      }
      throw error;
    }
  }

  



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

  



  async getStats(uf: string): Promise<ProspectStats> {
    const normalizedUf = uf.toUpperCase();
    if (this.cache) {
      return this.cache.getOrSet('facets', 'stats:' + normalizedUf, () =>
        this.cnpjRepo.getProspectStats(normalizedUf),
      );
    }
    return this.cnpjRepo.getProspectStats(normalizedUf);
  }

  



  async getFilterOptions(uf?: string): Promise<FilterOptions> {
    const key = `facets:${(uf || 'ALL').toUpperCase()}`;
    if (this.cache) {
      return this.cache.getOrSet('facets', key, () => this.cnpjRepo.getFilterOptions(uf));
    }
    return this.cnpjRepo.getFilterOptions(uf);
  }

  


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
