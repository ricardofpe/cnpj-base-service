import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { BackupArtifact, DatabaseRuntimeInfo } from '../../domain/entities/backup.entity';
import { BackupOrchestratorService } from '../../application/services/backup-orchestrator.service';








@ApiTags('Sistema e banco')
@Controller('api/system')
export class BackupController {
  constructor(private readonly backupService: BackupOrchestratorService) {}

  


  @Get('database')
  async getDatabaseRuntime(): Promise<DatabaseRuntimeInfo> {
    return this.backupService.getDatabaseRuntimeInfo();
  }

  


  @Get('backups')
  async listBackups(): Promise<BackupArtifact[]> {
    return this.backupService.listBackups();
  }

  


  @Post('backups')
  async createBackup(
    @Body() body?: { label?: string },
  ): Promise<{ artifact: BackupArtifact; prunedCount: number }> {
    return this.backupService.createBackup(body?.label);
  }

  


  @Post('backups/:id/restore')
  async restoreBackup(@Param('id') id: string): Promise<{ restored: BackupArtifact }> {
    return this.backupService.restoreBackup(id);
  }
}
