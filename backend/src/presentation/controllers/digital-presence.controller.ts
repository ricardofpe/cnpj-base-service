import { BadRequestException, Body, Controller, Get, Param, Post, Put, Query } from '@nestjs/common';
import { DigitalPresenceService } from '../../application/services/digital-presence.service';

@Controller('api/digital-presence')
export class DigitalPresenceController {
  constructor(private readonly presence: DigitalPresenceService) {}

  @Get()
  get(@Query('cnpjs') cnpjs?: string) {
    if (cnpjs !== undefined && typeof cnpjs !== 'string') throw new BadRequestException('CNPJs inválidos.');
    return this.presence.get(cnpjs ? cnpjs.split(',') : []);
  }

  @Post('verify')
  verify(@Body() body: { cnpjs?: unknown }) { return this.presence.verifySelected(body?.cnpjs); }

  @Post('verify-direct')
  verifyDirect(@Body() body: { cnpjs?: unknown }) { return this.presence.verify(body?.cnpjs, "fast"); }

  @Get('selection')
  selection() { return this.presence.getSelection(); }

  @Put('selection')
  selectMany(@Body() body: { cnpjs?: unknown; selected?: unknown }) { return this.presence.selectManyForContact(body?.cnpjs, body?.selected); }

  @Put('selection/:cnpj')
  select(@Param('cnpj') cnpj: string, @Body() body: { selected?: unknown }) { return this.presence.selectForContact(cnpj, body?.selected); }

  @Post('jobs')
  createJob(@Body() body: { recheck?: unknown; filters?: unknown }) {
    if (body?.filters !== undefined || (body?.recheck !== undefined && typeof body.recheck !== 'boolean')) throw new BadRequestException('Lote inválido.');
    return this.presence.createSelectedJob(body?.recheck === true);
  }

  @Get('jobs/:id')
  getJob(@Param('id') id: string) { return this.presence.getJob(id); }

  @Post('jobs/:id/start')
  startJob(@Param('id') id: string) { return this.presence.startJob(id); }

  @Post('jobs/:id/cancel')
  cancelJob(@Param('id') id: string) { return this.presence.cancelJob(id); }

  @Put(':cnpj')
  manual(@Param('cnpj') cnpj: string, @Body() body: { status?: unknown; url?: unknown; channels?: unknown }) { return this.presence.setManual(cnpj, body); }
}
