import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { OrthancService } from '../cases/orthanc.service';
import { FrameRenderCacheService } from '../frames/frame-render-cache.service';
import { AiController } from './ai.controller';
import { AiSegmentService } from './ai-segment.service';
import { AiWorkerService } from './ai-worker.service';

@Module({
  imports: [AuthModule],
  controllers: [AiController],
  providers: [AiSegmentService, AiWorkerService, FrameRenderCacheService, OrthancService],
})
export class AiModule {}
