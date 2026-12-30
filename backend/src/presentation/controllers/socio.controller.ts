import { Controller, Get, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { PaginatedResult } from '../../domain/entities/cnpj.entity';
import { SocioProfileDetail, SocioSearchItem } from '../../domain/entities/socio.entity';
import { SocioInsightService } from '../../application/services/socio-insight.service';




@ApiTags('Sócios')
@Controller('api/socios')
export class SocioController {
  constructor(private readonly socioService: SocioInsightService) {}

  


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

  



  @Get('profile')
  async getSocioProfile(
    @Query('nome') nome: string,
    @Query('cpf') cpf?: string,
  ): Promise<SocioProfileDetail> {
    return this.socioService.getSocioProfile(nome, cpf);
  }
}
