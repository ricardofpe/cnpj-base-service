import { Controller, Get, Query } from '@nestjs/common';
import { PaginatedResult } from '../../domain/entities/cnpj.entity';
import { SocioProfileDetail, SocioSearchItem } from '../../domain/entities/socio.entity';
import { SocioInsightService } from '../../application/services/socio-insight.service';

/**
 * Controller REST de Inteligência de Sócios / Pessoas (QSA) (`/api/socios`).
 */
@Controller('api/socios')
export class SocioController {
  constructor(private readonly socioService: SocioInsightService) {}

  /**
   * GET /api/socios — Busca e lista sócios (QSA) na base nacional de 14,8M registros.
   */
  @Get()
  async searchSocios(
    @Query('search') search?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ): Promise<PaginatedResult<SocioSearchItem>> {
    return this.socioService.searchSocios({
      search,
      page: page ? Number(page) : 1,
      pageSize: pageSize ? Number(pageSize) : 20,
    });
  }

  /**
   * GET /api/socios/profile — Retorna visão completa de um sócio/decisor do QSA
   * (todas as empresas vinculadas, rede de co-sócios, contadores, contatos e sinais e-CNPJ).
   */
  @Get('profile')
  async getSocioProfile(
    @Query('nome') nome: string,
    @Query('cpf') cpf?: string,
  ): Promise<SocioProfileDetail> {
    return this.socioService.getSocioProfile(nome, cpf);
  }
}
