import {
  ExternalCnpjProviderPort,
  ExternalCnpjSnapshot,
} from '../../domain/ports/external-cnpj.port';
import { normalizeBrasilApiPayload } from './brasil-api-cnpj.provider';

/**
 * Provedor público open-source MinhaReceita (`https://minhareceita.org/:cnpj`).
 *
 * Implementação:
 * - Espelho independente e gratuito dos Dados Abertos CNPJ da Receita Federal (zero CAPTCHA).
 * - Reaproveita `normalizeBrasilApiPayload` pois expõe o mesmo contrato oficial da RFB.
 */
export class MinhaReceitaCnpjProvider implements ExternalCnpjProviderPort {
  readonly providerName = 'minhareceita';

  async fetchByCnpj(cnpj: string): Promise<ExternalCnpjSnapshot> {
    const clean = cnpj.replace(/\D/g, '');
    const res = await fetch(`https://minhareceita.org/${clean}`, {
      headers: { Accept: 'application/json', 'User-Agent': 'NotoriumCnpjIntelligence/1.0' },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      throw new Error(`MinhaReceita retornou HTTP ${res.status} para ${clean}`);
    }
    const payload = (await res.json()) as Record<string, unknown>;
    return normalizeBrasilApiPayload(payload, clean);
  }
}
