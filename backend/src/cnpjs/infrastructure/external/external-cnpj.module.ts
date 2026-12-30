import { Module } from '@nestjs/common';
import { EXTERNAL_CNPJ_PROVIDERS } from '../../../domain/ports/tokens';
import { ExternalCnpjProviderPort } from '../../domain/ports/external-cnpj.port';
import { BrasilApiCnpjProvider } from './brasil-api-cnpj.provider';
import { MinhaReceitaCnpjProvider } from './minha-receita-cnpj.provider';
import { PublicaCnpjWsProvider } from './publica-cnpjws.provider';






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
