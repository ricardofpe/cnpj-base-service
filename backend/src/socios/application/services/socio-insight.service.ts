import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { PaginatedResult } from '../../../cnpjs/domain/entities/cnpj.entity';
import { SocioProfileDetail, SocioSearchItem } from '../../domain/entities/socio.entity';
import { SocioRepositoryPort } from '../../domain/ports/socio-repository.port';
import { SOCIO_REPOSITORY } from '../../../domain/ports/tokens';
import { QueryCacheService } from '../../../infrastructure/cache/query-cache.service';






@Injectable()
export class SocioInsightService {
  constructor(
    @Inject(SOCIO_REPOSITORY) private readonly socioRepo: SocioRepositoryPort,
    @Optional() private readonly cache?: QueryCacheService,
  ) {}

  


  async searchSocios(params: {
    search?: string;
    page?: number;
    pageSize?: number;
  }): Promise<PaginatedResult<SocioSearchItem>> {
    const normalized = {
      search: (params.search || '').trim(),
      page: Math.max(1, Number(params.page || 1)),
      pageSize: Math.min(50, Math.max(1, Number(params.pageSize || 20))),
    };
    if (this.cache) {
      return this.cache.getOrSet('search', `socios:${JSON.stringify(normalized)}`, () =>
        this.socioRepo.searchSocios(normalized),
      );
    }
    return this.socioRepo.searchSocios(normalized);
  }

  



  async getSocioProfile(nomeSocio: string, cnpjCpfSocio?: string): Promise<SocioProfileDetail> {
    const cleanName = (nomeSocio || '').trim();
    if (cleanName.length < 2) {
      throw new BadRequestException('Informe o nome do sócio para consultar o perfil.');
    }
    const cleanCpf = (cnpjCpfSocio || '').trim();
    const cacheKey = `socio:${cleanName.toUpperCase()}|${cleanCpf}`;

    const loader = async () => {
      const profile = await this.socioRepo.findSocioProfile(cleanName, cleanCpf || undefined);
      if (!profile) {
        throw new NotFoundException(`Sócio "${cleanName}" não encontrado na base QSA.`);
      }
      return profile;
    };

    if (this.cache) {
      return this.cache.getOrSet('detail', cacheKey, loader);
    }
    return loader();
  }
}
