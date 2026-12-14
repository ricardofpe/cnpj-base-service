import { Module } from '@nestjs/common';
import { EXTERNAL_CNPJ_PROVIDERS } from '../../domain/ports/tokens';
import { ExternalCnpjProviderPort } from '../../domain/ports/external-cnpj.port';
import { BrasilApiCnpjProvider } from './brasil-api-cnpj.provider';
import { MinhaReceitaCnpjProvider } from './minha-receita-cnpj.provider';
import { PublicaCnpjWsProvider } from './publica-cnpjws.provider';

/**
 * Módulo que registra a cadeia multi-provedor (Chain of Responsibility) para consulta
 * e enriquecimento completo do Cartão CNPJ + QSA sem CAPTCHA:
 * BrasilAPI -> MinhaReceita -> Publica CNPJ.ws.
 */
@Module({
  providers: [
    {
      provide: EXTERNAL_CNPJ_PROVIDERS,
      useFactory: (): ExternalCnpjProviderPort[] => [
        new BrasilApiCnpjProvider(),
        new MinhaReceitaCnpjProvider(),
        new PublicaCnpjWsProvider(),
      ],
    },
  ],
  exports: [EXTERNAL_CNPJ_PROVIDERS],
})
export class ExternalCnpjModule {}
