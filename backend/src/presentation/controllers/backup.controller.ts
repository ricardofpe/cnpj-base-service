import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { BackupArtifact, DatabaseRuntimeInfo } from '../../domain/entities/backup.entity';
import { BackupOrchestratorService } from '../../application/services/backup-orchestrator.service';

/**
 * Controller REST de Backups e Configuração de Migração de Banco (`/api/system`).
 *
 * Implementação:
 * - Expõe diagnóstico do adapter de banco ativo (`SQLite` vs `PostgreSQL`), listagem de
 *   snapshots com checksum SHA-256, disparo de backup sob demanda e restauração validada.
 */
@Controller('api/system')
export class BackupController {
  constructor(private readonly backupService: BackupOrchestratorService) {}

  /**
   * GET /api/system/database — Status do adapter de banco ativo, último ETL e roteiro de migração.
   */
  @Get('database')
  async getDatabaseRuntime(): Promise<DatabaseRuntimeInfo> {
    return this.backupService.getDatabaseRuntimeInfo();
  }

  /**
   * GET /api/system/backups — Lista todos os snapshots disponíveis no storage configurado.
   */
  @Get('backups')
  async listBackups(): Promise<BackupArtifact[]> {
    return this.backupService.listBackups();
  }

  /**
   * POST /api/system/backups — Gera backup atômico comprimido + SHA-256 e aplica rotação.
   */
  @Post('backups')
  async createBackup(
    @Body() body?: { label?: string },
  ): Promise<{ artifact: BackupArtifact; prunedCount: number }> {
    return this.backupService.createBackup(body?.label);
  }

  /**
   * POST /api/system/backups/:id/restore — Valida integridade SHA-256 e restaura o snapshot.
   */
  @Post('backups/:id/restore')
  async restoreBackup(@Param('id') id: string): Promise<{ restored: BackupArtifact }> {
    return this.backupService.restoreBackup(id);
  }
}
