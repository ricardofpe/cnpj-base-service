import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  AccountantDetail,
  AccountantRecord,
  UpsertCnpjAccountantInput,
} from '../../domain/entities/accountant.entity';
import { PaginatedResult } from '../../domain/entities/cnpj.entity';
import { AccountantRepositoryPort } from '../../domain/ports/accountant-repository.port';
import { CnpjRepositoryPort } from '../../domain/ports/cnpj-repository.port';
import { ACCOUNTANT_REPOSITORY, CNPJ_REPOSITORY } from '../../domain/ports/tokens';
import { QueryCacheService } from '../../infrastructure/cache/query-cache.service';

/**
 * Serviço de aplicação responsável pelo enriquecimento explícito de CNPJs com dados
 * do Contador, visualização relacional de carteiras contábeis e importação CSV.
 */
@Injectable()
export class AccountantEnrichmentService {
  constructor(
    @Inject(ACCOUNTANT_REPOSITORY) private readonly accountantRepo: AccountantRepositoryPort,
    @Inject(CNPJ_REPOSITORY) private readonly cnpjRepo: CnpjRepositoryPort,
    @Optional() private readonly cache?: QueryCacheService,
  ) {}

  async listAccountants(params: {
    search?: string;
    uf?: string;
    origem?: string;
    page?: number;
    pageSize?: number;
  }): Promise<PaginatedResult<AccountantRecord>> {
    const normalized = {
      search: params.search,
      uf: params.uf,
      origem: params.origem,
      page: Math.max(1, Number(params.page || 1)),
      pageSize: Math.min(100, Math.max(1, Number(params.pageSize || 25))),
    };
    if (this.cache) {
      return this.cache.getOrSet('search', `acc:${JSON.stringify(normalized)}`, () =>
        this.accountantRepo.listAccountants(normalized),
      );
    }
    return this.accountantRepo.listAccountants(normalized);
  }

  /**
   * Retorna o perfil relacional completo do contador com insights da carteira e CNPJs vinculados.
   */
  async getAccountantDetail(accountantId: number): Promise<AccountantDetail> {
    if (!Number.isFinite(accountantId) || accountantId <= 0) {
      throw new BadRequestException('ID de contador inválido.');
    }
    const loader = async () => {
      const detail = await this.accountantRepo.findAccountantDetail(accountantId);
      if (!detail) {
        throw new NotFoundException(`Contador #${accountantId} não encontrado.`);
      }
      return detail;
    };
    if (this.cache) {
      return this.cache.getOrSet('detail', `accountant:${accountantId}`, loader);
    }
    return loader();
  }

  /**
   * Cria ou atualiza explicitamente o contador vinculado ao CNPJ sem alterar prioridades implícitas.
   */
  async upsertAccountantForCnpj(
    rawCnpj: string,
    input: UpsertCnpjAccountantInput,
  ): Promise<AccountantRecord> {
    const cleanCnpj = (rawCnpj || '').replace(/\D/g, '');
    if (cleanCnpj.length !== 14) {
      throw new BadRequestException('CNPJ inválido: informe 14 dígitos numéricos.');
    }
    if (!input.nome || input.nome.trim().length < 2) {
      throw new BadRequestException('Informe o nome do contador ou escritório contábil.');
    }
    const existingCnpj = await this.cnpjRepo.findCnpjDetail(cleanCnpj);
    if (!existingCnpj) {
      throw new NotFoundException(`CNPJ ${cleanCnpj} não encontrado na base.`);
    }
    const saved = await this.accountantRepo.upsertAndLinkToCnpj(cleanCnpj, {
      ...input,
      nome: input.nome.trim(),
    });
    this.cache?.invalidateCnpj(cleanCnpj);
    this.cache?.invalidateAccountant(saved.id);
    return saved;
  }

  async unlinkAccountantFromCnpj(
    rawCnpj: string,
    accountantId: number,
  ): Promise<{ removed: boolean }> {
    const cleanCnpj = (rawCnpj || '').replace(/\D/g, '');
    if (cleanCnpj.length !== 14) {
      throw new BadRequestException('CNPJ inválido.');
    }
    const removed = await this.accountantRepo.unlinkFromCnpj(cleanCnpj, accountantId);
    this.cache?.invalidateCnpj(cleanCnpj);
    this.cache?.invalidateAccountant(accountantId);
    return { removed };
  }

  async importCsv(csvText: string): Promise<{ imported: number; skipped: number }> {
    if (!csvText || !csvText.trim()) {
      throw new BadRequestException('Conteúdo CSV vazio.');
    }
    const lines = csvText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);

    if (lines.length === 0) {
      return { imported: 0, skipped: 0 };
    }

    const startIndex = lines[0].toLowerCase().includes('cnpj') ? 1 : 0;
    const parsedRows: Array<{ cnpj: string; input: UpsertCnpjAccountantInput }> = [];

    for (let i = startIndex; i < lines.length; i += 1) {
      const cols = lines[i].split(';').map((c) => c.trim().replace(/^"|"$/g, ''));
      const [cnpj, nome, escritorio, crc, telefone, whatsapp, email, observacoes] = cols;
      parsedRows.push({
        cnpj: cnpj || '',
        input: {
          nome: nome || '',
          escritorio: escritorio || '',
          crc: crc || '',
          telefone: telefone || '',
          whatsapp: whatsapp || telefone || '',
          email: email || '',
          observacoes: observacoes || '',
          origem: 'csv_import',
          confianca: 100,
        },
      });
    }

    const result = await this.accountantRepo.importCsvRows(parsedRows);
    this.cache?.invalidateAll();
    return result;
  }
}
