import { BadRequestException, Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  CallLogRecord,
  CallStatus,
  CnpjDetail,
  CnpjListItem,
  EnrichmentStatus,
  FilterOptions,
  PaginatedResult,
  ProspectPreset,
  ProspectStats,
} from '../domain/entities/cnpj.entity';
import { presenceStatuses, PresenceStatus } from '../../digital-presence/application/services/digital-presence.service';
import { CreateCallLogInput } from '../../accountants/domain/entities/accountant.entity';
import { CnpjProspectingService } from '../application/services/cnpj-prospecting.service';
import { CnpjEnrichmentService } from '../application/services/cnpj-enrichment.service';

function parseOptionalBool(val?: string): boolean | undefined {
  if (val === 'true' || val === '1') return true;
  if (val === 'false' || val === '0') return false;
  return undefined;
}

function parseOptionalNumber(val?: string): number | undefined {
  if (!val) return undefined;
  const n = Number(val);
  return Number.isFinite(n) ? n : undefined;
}




@ApiTags('CNPJs')
@Controller('api/cnpjs')
export class CnpjController {
  constructor(
    private readonly prospectingService: CnpjProspectingService,
    private readonly enrichmentService: CnpjEnrichmentService,
  ) {}

  





  @Get()
  async searchCnpjs(
    @Query('presence') presence?: PresenceStatus,
    @Query('quickBrowse') quickBrowse?: string,
    @Query('search') search?: string,
    @Query('preset') preset?: ProspectPreset,
    @Query('uf') uf?: string,
    @Query('municipioCodigo') municipioCodigo?: string,
    @Query('bairro') bairro?: string,
    @Query('cepPrefix') cepPrefix?: string,
    @Query('cnae') cnae?: string,
    @Query('situacao') situacao?: string,
    @Query('porte') porte?: string,
    @Query('simples') simples?: 'S' | 'N',
    @Query('mei') mei?: 'S' | 'N',
    @Query('excludeMei') excludeMei?: string,
    @Query('matrizOnly') matrizOnly?: string,
    @Query('minCapital') minCapital?: string,
    @Query('maxCapital') maxCapital?: string,
    @Query('hasPhone') hasPhone?: string,
    @Query('hasEmail') hasEmail?: string,
    @Query('hasAccountant') hasAccountant?: string,
    @Query('accountantId') accountantId?: string,
    @Query('enrichmentStatus') enrichmentStatus?: EnrichmentStatus,
    @Query('callStatus') callStatus?: CallStatus,
    @Query('openedAfter') openedAfter?: string,
    @Query('openedBefore') openedBefore?: string,
    @Query('sortBy') sortBy?: 'priority' | 'capital' | 'opened' | 'razao',
    @Query('sortDir') sortDir?: 'asc' | 'desc',
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ): Promise<PaginatedResult<CnpjListItem>> {
    if (presence !== undefined && !presenceStatuses.includes(presence)) throw new BadRequestException('Presença digital inválida.');
    return this.prospectingService.searchProspects({
      presence,
      quickBrowse: parseOptionalBool(quickBrowse),
      search,
      preset,
      uf,
      municipioCodigo,
      bairro,
      cepPrefix,
      cnae,
      situacao,
      porte,
      simples,
      mei,
      excludeMei: parseOptionalBool(excludeMei),
      matrizOnly: parseOptionalBool(matrizOnly),
      minCapital: parseOptionalNumber(minCapital),
      maxCapital: parseOptionalNumber(maxCapital),
      hasPhone: parseOptionalBool(hasPhone),
      hasEmail: parseOptionalBool(hasEmail),
      hasAccountant: parseOptionalBool(hasAccountant),
      accountantId: parseOptionalNumber(accountantId),
      enrichmentStatus,
      callStatus,
      openedAfter,
      openedBefore,
      sortBy: sortBy || 'opened',
      sortDir,
      page: parseOptionalNumber(page) ?? 1,
      pageSize: parseOptionalNumber(pageSize) ?? 25,
    });
  }

  @Get('stats')
  async getStats(@Query('uf') uf?: string): Promise<ProspectStats> {
    const normalizedUf = (uf || '').trim().toUpperCase();
    const validUfs = new Set([
      'AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MT', 'MS',
      'MG', 'PA', 'PB', 'PR', 'PE', 'PI', 'RJ', 'RN', 'RS', 'RO', 'RR', 'SC',
      'SP', 'SE', 'TO',
    ]);
    if (!validUfs.has(normalizedUf)) {
      throw new BadRequestException('Informe uma UF válida para carregar as estatísticas.');
    }
    return this.prospectingService.getStats(normalizedUf);
  }

  @Get('filter-options')
  async getFilterOptions(@Query('uf') uf?: string): Promise<FilterOptions> {
    return this.prospectingService.getFilterOptions(uf);
  }

  @Get(':cnpj')
  async getDetail(@Param('cnpj') cnpj: string): Promise<CnpjDetail> {
    return this.prospectingService.getCnpjDetail(cnpj);
  }

  @Post(':cnpj/enrich')
  async enrichCnpj(
    @Param('cnpj') cnpj: string,
  ): Promise<{ provider: string; detail: CnpjDetail }> {
    return this.enrichmentService.enrichOrImportCnpj(cnpj);
  }

  @Post(':cnpj/calls')
  async recordCall(
    @Param('cnpj') cnpj: string,
    @Body() body: Omit<CreateCallLogInput, 'cnpj'>,
  ): Promise<CallLogRecord> {
    return this.prospectingService.logCall({
      ...body,
      cnpj,
    });
  }
}
