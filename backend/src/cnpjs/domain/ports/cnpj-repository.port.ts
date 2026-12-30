import {
  CallLogRecord,
  CnpjDetail,
  CnpjListItem,
  CnpjSearchFilter,
  FilterOptions,
  PaginatedResult,
  ProspectStats,
} from '../entities/cnpj.entity';
import { CreateCallLogInput } from '../../../accountants/domain/entities/accountant.entity';
import { ExternalCnpjSnapshot } from './external-cnpj.port';





export interface CnpjRepositoryPort {
  searchCnpjs(filter: CnpjSearchFilter): Promise<PaginatedResult<CnpjListItem>>;
  findCnpjDetail(cnpj: string): Promise<CnpjDetail | null>;
  upsertEnrichedSnapshot(snapshot: ExternalCnpjSnapshot, providerName: string): Promise<void>;
  getProspectStats(uf: string): Promise<ProspectStats>;
  getFilterOptions(uf?: string): Promise<FilterOptions>;
  recordCallLog(input: CreateCallLogInput): Promise<CallLogRecord>;
  getLastIngestionRun(): Promise<{
    referenceMonth: string;
    mode: string;
    estabelecimentosCount: number;
    empresasCount: number;
    accountantsDetected: number;
    createdAt: string;
  } | null>;
}
