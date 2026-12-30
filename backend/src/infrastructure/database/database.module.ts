import { Global, Inject, Module, OnModuleDestroy } from '@nestjs/common';
import { APP_CONFIG, DATABASE_ADAPTER } from '../../domain/ports/tokens';
import { DatabaseAdapterPort } from '../../domain/ports/database.port';
import { AppConfig, loadAppConfig } from '../config/app-config';
import { SqliteDatabaseAdapter } from './sqlite/sqlite-database.adapter';
import { recoverRfbSwap } from '../../rfb-update/infrastructure/rfb-update-files';
import { PostgresDatabaseAdapter } from './postgres/postgres-database.adapter';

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
  ],
  exports: [APP_CONFIG, DATABASE_ADAPTER],
})
export class DatabaseModule implements OnModuleDestroy {
  constructor(@Inject(DATABASE_ADAPTER) private readonly adapter: DatabaseAdapterPort) {}

  async onModuleDestroy(): Promise<void> {
    await this.adapter.close();
  }
}
