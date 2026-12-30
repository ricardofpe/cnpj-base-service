import { Module } from '@nestjs/common';
import { CnpjRepositoryModule } from '../cnpjs/infrastructure/cnpj-repository.module';
import { ACCOUNTANT_REPOSITORY } from '../domain/ports/tokens';
import { AccountantEnrichmentService } from './application/services/accountant-enrichment.service';
import { SqlAccountantRepository } from './infrastructure/repositories/sql-accountant.repository';
import { AccountantController } from './presentation/accountant.controller';

@Module({
  imports: [CnpjRepositoryModule],
  controllers: [AccountantController],
  providers: [
    AccountantEnrichmentService,
    { provide: ACCOUNTANT_REPOSITORY, useClass: SqlAccountantRepository },
  ],
})
export class AccountantsModule {}
