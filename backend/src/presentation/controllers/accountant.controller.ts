import { Body, Controller, Delete, Get, Param, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  AccountantDetail,
  AccountantRecord,
  UpsertCnpjAccountantInput,
} from '../../domain/entities/accountant.entity';
import { PaginatedResult } from '../../domain/entities/cnpj.entity';
import { AccountantEnrichmentService } from '../../application/services/accountant-enrichment.service';




@ApiTags('Contadores')
@Controller('api/accountants')
export class AccountantController {
  constructor(private readonly enrichmentService: AccountantEnrichmentService) {}

  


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

  



  @Get(':id')
  async getAccountantDetail(@Param('id') id: string): Promise<AccountantDetail> {
    return this.enrichmentService.getAccountantDetail(Number(id));
  }

  


  @Put('cnpj/:cnpj')
  async upsertForCnpj(
    @Param('cnpj') cnpj: string,
    @Body() body: UpsertCnpjAccountantInput,
  ): Promise<AccountantRecord> {
    return this.enrichmentService.upsertAccountantForCnpj(cnpj, body);
  }

  


  @Delete('cnpj/:cnpj/:accountantId')
  async unlinkFromCnpj(
    @Param('cnpj') cnpj: string,
    @Param('accountantId') accountantId: string,
  ): Promise<{ removed: boolean }> {
    return this.enrichmentService.unlinkAccountantFromCnpj(cnpj, Number(accountantId));
  }

  


  @Post('import-csv')
  async importCsv(
    @Body() body: { csv: string },
  ): Promise<{ imported: number; skipped: number }> {
    return this.enrichmentService.importCsv(body?.csv || '');
  }
}
