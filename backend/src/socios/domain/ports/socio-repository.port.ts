import { PaginatedResult } from '../../../cnpjs/domain/entities/cnpj.entity';
import { SocioProfileDetail, SocioSearchItem } from '../entities/socio.entity';

export interface SocioRepositoryPort {
  searchSocios(params: {
    search?: string;
    page: number;
    pageSize: number;
  }): Promise<PaginatedResult<SocioSearchItem>>;

  findSocioProfile(
    nomeSocio: string,
    cnpjCpfSocio?: string,
  ): Promise<SocioProfileDetail | null>;
}
