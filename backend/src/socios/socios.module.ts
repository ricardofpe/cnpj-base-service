import { Module } from '@nestjs/common';
import { SOCIO_REPOSITORY } from '../domain/ports/tokens';
import { SocioInsightService } from './application/services/socio-insight.service';
import { SqlSocioRepository } from './infrastructure/repositories/sql-socio.repository';
import { SocioController } from './presentation/socio.controller';

@Module({
  controllers: [SocioController],
  providers: [SocioInsightService, { provide: SOCIO_REPOSITORY, useClass: SqlSocioRepository }],
})
export class SociosModule {}
