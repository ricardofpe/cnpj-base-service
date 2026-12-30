import { Module } from '@nestjs/common';
import { DigitalPresenceService } from './application/services/digital-presence.service';
import { DigitalPresenceController } from './presentation/digital-presence.controller';

@Module({
  controllers: [DigitalPresenceController],
  providers: [DigitalPresenceService],
  exports: [DigitalPresenceService],
})
export class DigitalPresenceModule {}
