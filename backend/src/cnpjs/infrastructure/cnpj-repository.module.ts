import { Module } from '@nestjs/common';
import { CNPJ_REPOSITORY } from '../../domain/ports/tokens';
import { SqlCnpjRepository } from './repositories/sql-cnpj.repository';

@Module({
  providers: [{ provide: CNPJ_REPOSITORY, useClass: SqlCnpjRepository }],
  exports: [CNPJ_REPOSITORY],
})
export class CnpjRepositoryModule {}
