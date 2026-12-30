import { Module } from '@nestjs/common';
import { DeveloperWorkspaceService } from './application/services/developer-workspace.service';
import { DeveloperWorkspaceController } from './presentation/developer-workspace.controller';

@Module({
  controllers: [DeveloperWorkspaceController],
  providers: [DeveloperWorkspaceService],
})
export class DeveloperWorkspaceModule {}
