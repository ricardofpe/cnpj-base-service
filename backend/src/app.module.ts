import { Module } from '@nestjs/common';
import { AccountantsModule } from './accountants/accountants.module';
import { BackupsModule } from './backups/backups.module';
import { CnpjsModule } from './cnpjs/cnpjs.module';
import { DeveloperWorkspaceModule } from './developer-workspace/developer-workspace.module';
import { QueryCacheModule } from './infrastructure/cache/cache.module';
import { DatabaseModule } from './infrastructure/database/database.module';
import { RfbUpdateModule } from './rfb-update/rfb-update.module';
import { SociosModule } from './socios/socios.module';

@Module({
  imports: [
    QueryCacheModule,
    DatabaseModule,
    CnpjsModule,
    AccountantsModule,
    SociosModule,
    BackupsModule,
    DeveloperWorkspaceModule,
    RfbUpdateModule,
  ],
})
export class AppModule {}
