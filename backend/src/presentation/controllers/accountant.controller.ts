import { Body, Controller, Delete, Get, Param, Post, Put, Query } from '@nestjs/common';
import {
  AccountantDetail,
  AccountantRecord,
  UpsertCnpjAccountantInput,
} from '../../domain/entities/accountant.entity';
import { PaginatedResult } from '../../domain/entities/cnpj.entity';
import { AccountantEnrichmentService } from '../../application/services/accountant-enrichment.service';

/**
 * Controller REST de Contadores, Relacionamento de Carteira e Enriquecimento (`/api/accountants`).
 */
@Controller('api/accountants')
export class AccountantController {
  constructor(private readonly enrichmentService: AccountantEnrichmentService) {}

  /**
   * GET /api/accountants — Lista contadores/escritórios ordenados pelo tamanho da carteira.
   */
  @Get()
  async listAccountants(
    @Query('search') search?: string,
    @Query('uf') uf?: string,
    @Query('origem') origem?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ): Promise<PaginatedResult<AccountantRecord>> {
    return this.enrichmentService.listAccountants({
      search,
      uf,
      origem,
      page: page ? Number(page) : 1,
      pageSize: pageSize ? Number(pageSize) : 25,
    });
  }

  /**
   * GET /api/accountants/:id — Visão relacional completa do contador com insights da carteira
   * (CNPJs ativos, prestes a 1 ano, < 1 ano, UFs, top CNAEs e lista de CNPJs vinculados).
   */
  @Get(':id')
  async getAccountantDetail(@Param('id') id: string): Promise<AccountantDetail> {
    return this.enrichmentService.getAccountantDetail(Number(id));
  }

  /**
   * PUT /api/accountants/cnpj/:cnpj — Enriquecimento explícito do CNPJ com o contador informado.
   */
  @Put('cnpj/:cnpj')
  async upsertForCnpj(
    @Param('cnpj') cnpj: string,
    @Body() body: UpsertCnpjAccountantInput,
  ): Promise<AccountantRecord> {
    return this.enrichmentService.upsertAccountantForCnpj(cnpj, body);
  }

  /**
   * DELETE /api/accountants/cnpj/:cnpj/:accountantId — Remove vínculo entre CNPJ e contador.
   */
  @Delete('cnpj/:cnpj/:accountantId')
  async unlinkFromCnpj(
    @Param('cnpj') cnpj: string,
    @Param('accountantId') accountantId: string,
  ): Promise<{ removed: boolean }> {
    return this.enrichmentService.unlinkAccountantFromCnpj(cnpj, Number(accountantId));
  }

  /**
   * POST /api/accountants/import-csv — Importa lote CSV (`;`) enriquecendo CNPJs com contadores.
   */
  @Post('import-csv')
  async importCsv(
    @Body() body: { csv: string },
  ): Promise<{ imported: number; skipped: number }> {
    return this.enrichmentService.importCsv(body?.csv || '');
  }
}
