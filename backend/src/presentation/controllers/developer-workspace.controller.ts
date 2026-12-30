import { Body, Controller, Delete, Get, Param, Post, Put } from '@nestjs/common';
import { DeveloperWorkspaceService } from '../../application/services/developer-workspace.service';

@Controller('api/developer-workspace')
export class DeveloperWorkspaceController {
  constructor(private readonly workspace: DeveloperWorkspaceService) {}
  @Get()
  get() { return this.workspace.getWorkspace(); }
  @Put('profile')
  profile(@Body() body: { name?: unknown; services?: unknown; portfolio?: unknown }) { return this.workspace.saveProfile(body); }
  @Put('tracking/:cnpj')
  tracking(@Param('cnpj') cnpj: string, @Body() body: { stage?: unknown; notes?: unknown }) { return this.workspace.saveTracking(cnpj, body); }
  @Delete('tracking/:cnpj')
  deleteTracking(@Param('cnpj') cnpj: string) { return this.workspace.deleteTracking(cnpj); }
  @Post('contacts/:cnpj')
  contact(@Param('cnpj') cnpj: string, @Body() body: { channel?: unknown; note?: unknown }) { return this.workspace.logContact(cnpj, body); }
}

