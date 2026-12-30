import {
  AccountantDetail,
  AccountantRecord,
  UpsertCnpjAccountantInput,
} from '../entities/accountant.entity';
import { PaginatedResult } from '../../../cnpjs/domain/entities/cnpj.entity';





export interface AccountantRepositoryPort {
  listAccountants(params: {
    search?: string;
    uf?: string;
    origem?: string;
    page: number;
    pageSize: number;
  }): Promise<PaginatedResult<AccountantRecord>>;

  findAccountantDetail(accountantId: number): Promise<AccountantDetail | null>;

  upsertAndLinkToCnpj(
    cnpj: string,
    input: UpsertCnpjAccountantInput,
  ): Promise<AccountantRecord>;

  unlinkFromCnpj(cnpj: string, accountantId: number): Promise<boolean>;

  importCsvRows(
    rows: Array<{ cnpj: string; input: UpsertCnpjAccountantInput }>,
  ): Promise<{ imported: number; skipped: number }>;
}
