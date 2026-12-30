import { Test } from '@nestjs/testing';
import { AppModule } from './app.module';
import { AccountantController } from './accountants/presentation/accountant.controller';
import { BackupController } from './backups/presentation/backup.controller';
import { CnpjController } from './cnpjs/presentation/cnpj.controller';
import { DATABASE_ADAPTER } from './domain/ports/tokens';
import { DeveloperWorkspaceController } from './developer-workspace/presentation/developer-workspace.controller';
import { DigitalPresenceController } from './digital-presence/presentation/digital-presence.controller';
import { RfbUpdateController } from './rfb-update/presentation/rfb-update.controller';
import { SocioController } from './socios/presentation/socio.controller';

describe('AppModule', () => {
  it('resolves and initializes the feature modules', async () => {
    const database = {
      driver: 'sqlite',
      targetSummary: ':memory:',
      query: async () => [],
      queryOne: async () => null,
      execute: async () => ({ changes: 0 }),
      ping: async () => true,
      close: async () => undefined,
    };
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DATABASE_ADAPTER)
      .useValue(database)
      .compile();

    try {
      await module.init();
      for (const controller of [
        CnpjController,
        AccountantController,
        SocioController,
        BackupController,
        DeveloperWorkspaceController,
        DigitalPresenceController,
        RfbUpdateController,
      ]) {
        expect(module.get(controller)).toBeDefined();
      }
    } finally {
      await module.close();
    }
  });
});
