import { Module } from '@nestjs/common';
import { DigitalPresenceModule } from '../digital-presence/digital-presence.module';
import { RfbAutoUpdateService } from './application/services/rfb-auto-update.service';
import { RfbUpdateController } from './presentation/rfb-update.controller';

@Module({
  imports: [DigitalPresenceModule],
  controllers: [RfbUpdateController],
  providers: [RfbAutoUpdateService],
  exports: [RfbAutoUpdateService],
})
export class RfbUpdateModule {}
