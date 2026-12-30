import { Controller, Get } from '@nestjs/common';
import { RfbAutoUpdateService } from '../../application/services/rfb-auto-update.service';

@Controller('api/rfb-update')
export class RfbUpdateController {
  constructor(private readonly updates: RfbAutoUpdateService) {}
  @Get('status')
  status() { return this.updates.status(); }
}
