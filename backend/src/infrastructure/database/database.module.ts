import { Global, Module, OnModuleDestroy, Inject } from '@nestjs/common';
import {
  ACCOUNTANT_REPOSITORY,
  APP_CONFIG,
  CNPJ_REPOSITORY,
  DATABASE_ADAPTER,
  SOCIO_REPOSITORY,
} from '../../domain/ports/tokens';
import { DatabaseAdapterPort } from '../../domain/ports/database.port';
import { AppConfig, loadAppConfig } from '../config/app-config';
import { SqliteDatabaseAdapter } from './sqlite/sqlite-database.adapter';
import { recoverRfbSwap } from './sqlite/rfb-update-files';
import { PostgresDatabaseAdapter } from './postgres/postgres-database.adapter';
import { SqlCnpjRepository } from './repositories/sql-cnpj.repository';
import { SqlAccountantRepository } from './repositories/sql-accountant.repository';
import { SqlSocioRepository } from './repositories/sql-socio.repository';








@Global()
@Module({
  providers: [
    {
      provide: APP_CONFIG,
      useFactory: () => loadAppConfig(),
    },
    {
      provide: DATABASE_ADAPTER,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig): DatabaseAdapterPort => {
        if (config.databaseDriver === 'postgres') {
          return new PostgresDatabaseAdapter(config.postgresUrl, config.postgresSsl);
        }
        recoverRfbSwap(config.sqliteDbPath);
        return new SqliteDatabaseAdapter(config.sqliteDbPath);
      },
    },
    {
      provide: CNPJ_REPOSITORY,
      useClass: SqlCnpjRepository,
    },
    {
      provide: ACCOUNTANT_REPOSITORY,
      useClass: SqlAccountantRepository,
    },
    {
      provide: SOCIO_REPOSITORY,
      useClass: SqlSocioRepository,
    },
  ],
  exports: [
    APP_CONFIG,
    DATABASE_ADAPTER,
    CNPJ_REPOSITORY,
    ACCOUNTANT_REPOSITORY,
    SOCIO_REPOSITORY,
  ],
})
export class DatabaseModule implements OnModuleDestroy {
  constructor(
    @Inject(DATABASE_ADAPTER) private readonly adapter: DatabaseAdapterPort,
  ) {}

  async onModuleDestroy(): Promise<void> {
    await this.adapter.close();
  }
}
