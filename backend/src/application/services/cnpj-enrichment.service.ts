import {
  BadGatewayException,
  BadRequestException,
  Inject,
  Injectable,
  Optional,
} from '@nestjs/common';
import { CnpjDetail } from '../../domain/entities/cnpj.entity';
import { CnpjRepositoryPort } from '../../domain/ports/cnpj-repository.port';
import {
  ExternalCnpjProviderPort,
  ExternalCnpjSnapshot,
} from '../../domain/ports/external-cnpj.port';
import { CNPJ_REPOSITORY, EXTERNAL_CNPJ_PROVIDERS } from '../../domain/ports/tokens';
import { QueryCacheService } from '../../infrastructure/cache/query-cache.service';

/**
 * Serviço de aplicação responsável pelo enriquecimento/importação ao vivo do Cartão CNPJ
 * completo (atividades principais e secundárias, situação especial, EFR, porte, endereço,
 * contato) e Quadro de Sócios e Administradores (QSA).
 *
 * Implementação:
 * - Executa Chain of Responsibility sobre `EXTERNAL_CNPJ_PROVIDERS` (BrasilAPI -> MinhaReceita -> CNPJ.ws)
 *   com failover automático quando um provedor falha ou retorna rate-limit.
 * - Quando o provedor vencedor omite campos opcionais (ex: e-mail omitido pelo espelho BrasilAPI),
 *   complementa automaticamente com os provedores seguintes da cadeia sem interromper em caso de rate-limit.
 * - Persiste todos os dados normalizados (incluindo CNAEs secundários e QSA) via `CnpjRepositoryPort`.
 */
@Injectable()
export class CnpjEnrichmentService {
  constructor(
    @Inject(CNPJ_REPOSITORY) private readonly cnpjRepo: CnpjRepositoryPort,
    @Inject(EXTERNAL_CNPJ_PROVIDERS)
    private readonly providers: ExternalCnpjProviderPort[],
    @Optional() private readonly cache?: QueryCacheService,
  ) {}

  /**
   * Busca um CNPJ (14 dígitos) nos provedores públicos oficiais, grava/atualiza o Cartão CNPJ
   * completo e o QSA no banco de dados ativo e retorna o dossiê atualizado.
   */
  async enrichOrImportCnpj(
    rawCnpj: string,
  ): Promise<{ provider: string; detail: CnpjDetail }> {
    const clean = (rawCnpj || '').replace(/\D/g, '');
    if (clean.length !== 14) {
      throw new BadRequestException('CNPJ inválido: informe exatamente 14 dígitos numéricos.');
    }

    const errors: string[] = [];
    let primarySnapshot: ExternalCnpjSnapshot | null = null;
    let primaryProviderName = '';
    let primaryIndex = -1;

    for (let i = 0; i < this.providers.length; i += 1) {
      const provider = this.providers[i];
      try {
        primarySnapshot = await provider.fetchByCnpj(clean);
        primaryProviderName = provider.providerName;
        primaryIndex = i;
        break;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        errors.push(`${provider.providerName}: ${msg}`);
      }
    }

    if (!primarySnapshot) {
      throw new BadGatewayException(
        `Não foi possível consultar o CNPJ ${clean} em nenhum provedor público (${errors.join(' | ')}).`,
      );
    }

    const usedProviders = [primaryProviderName];

    // Complemento inteligente: alguns espelhos (ex: BrasilAPI) omitem e-mail por padrão.
    // Se faltar e-mail ou telefone, tentamos complementar nos próximos provedores da cadeia.
    const needsComplement =
      !primarySnapshot.email || (!primarySnapshot.telefone1 && !primarySnapshot.telefone2);
    if (needsComplement && primaryIndex + 1 < this.providers.length) {
      for (let j = primaryIndex + 1; j < this.providers.length; j += 1) {
        const secondary = this.providers[j];
        try {
          const extra = await secondary.fetchByCnpj(clean);
          let complemented = false;
          if (!primarySnapshot.email && extra.email) {
            primarySnapshot.email = extra.email;
            complemented = true;
          }
          if (!primarySnapshot.telefone1 && extra.telefone1) {
            primarySnapshot.ddd1 = extra.ddd1;
            primarySnapshot.telefone1 = extra.telefone1;
            complemented = true;
          }
          if (!primarySnapshot.telefone2 && extra.telefone2) {
            primarySnapshot.ddd2 = extra.ddd2;
            primarySnapshot.telefone2 = extra.telefone2;
            complemented = true;
          }
          if (primarySnapshot.socios.length === 0 && extra.socios.length > 0) {
            primarySnapshot.socios = extra.socios;
            complemented = true;
          }
          if (!primarySnapshot.enteFederativo && extra.enteFederativo) {
            primarySnapshot.enteFederativo = extra.enteFederativo;
            complemented = true;
          }
          if (!primarySnapshot.situacaoEspecial && extra.situacaoEspecial) {
            primarySnapshot.situacaoEspecial = extra.situacaoEspecial;
            primarySnapshot.dataSituacaoEspecial = extra.dataSituacaoEspecial;
            complemented = true;
          }
          if (complemented) {
            usedProviders.push(secondary.providerName);
          }
          if (primarySnapshot.email && (primarySnapshot.telefone1 || primarySnapshot.telefone2)) {
            break;
          }
        } catch {
          // Provedor complementar indisponível ou em rate-limit: segue com o snapshot primário.
        }
      }
    }

    const providerLabel = usedProviders.join('+');
    await this.cnpjRepo.upsertEnrichedSnapshot(primarySnapshot, providerLabel);
    this.cache?.invalidateCnpj(clean);
    const detail = await this.cnpjRepo.findCnpjDetail(clean);
    if (!detail) {
      throw new BadGatewayException('Falha ao reler CNPJ após persistência.');
    }

    return {
      provider: providerLabel,
      detail,
    };
  }
}
