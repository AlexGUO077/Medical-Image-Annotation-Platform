import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Inject,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import type { RedisClientType } from 'redis';
import type { DataSource, EntityManager } from 'typeorm';
import type { AuthUser } from '../auth/auth.models';
import { PermissionService } from '../auth/permission.service';
import { DATABASE_SOURCE } from '../database/database.tokens';
import { REDIS_CLIENT } from '../redis/redis.module';
import { accountAvailable } from '../tasks/assignment-release';
import { OrthancService } from '../cases/orthanc.service';
import { FrameRenderCacheService } from '../frames/frame-render-cache.service';
import { AiWorkerService, type WorkerFrame, type WorkerPrompt } from './ai-worker.service';
import { parseSegmentMask, parseSegmentRequest, trackingInterval, type SegmentPrompt, type SegmentRequest, type SegmentResult, type SegmentWindow } from './ai-input';

interface SeriesRow {
  id: string;
  orthanc_id: string;
  series_uid: string;
  frame_count: number;
  default_window: SegmentWindow | null;
  system_code: string;
  source: string;
  status: string;
}

// INCR + first expiry must be atomic, including failures/restarts between commands.
const increment = `local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('PEXPIRE',KEYS[1],ARGV[1]); end; return n`;
const MODEL_INPUT = 512;
const MAX_PROPAGATION_FRAMES = 256;
const RATE_KEYS = ['AI_SEGMENT_RATE_WINDOW_SECONDS', 'AI_SEGMENT_RATE_MAX',
  'AI_SEGMENT_PROPAGATE_RATE_WINDOW_SECONDS', 'AI_SEGMENT_PROPAGATE_RATE_MAX'];

@Injectable()
export class AiSegmentService {
  constructor(
    @Inject(DATABASE_SOURCE) private readonly db: DataSource,
    @Inject(REDIS_CLIENT) private readonly redis: RedisClientType,
    private readonly orthanc: OrthancService,
    private readonly cache: FrameRenderCacheService,
    private readonly worker: AiWorkerService,
  ) {}

  async segment(actor: AuthUser, body: unknown, ip: string): Promise<SegmentResult> {
    if (!this.enabled()) throw new ServiceUnavailableException('AI 分割未启用');
    const input = parseSegmentRequest(body);
    const series = await this.authorize(actor, input.case_id, input.series_id, input.frame_index);
    const propagate = input.propagate.enabled;
    const [frameStart, frameEnd] = trackingInterval(input, series.frame_count, this.maxPropagationFrames());
    await this.admit(actor, input, propagate ? 'propagate' : 'single');

    const window = input.window ?? series.default_window;
    const rendered = await this.renderFrames(input.case_id, series, window, frameStart, frameEnd);
    const direction = propagate ? input.propagate.direction : 'forward';
    const outcome = await this.worker.segment({
      frames: rendered.frames,
      start: input.frame_index - frameStart,
      prompt: this.scalePrompt(input.prompt, rendered.width, rendered.height),
      propagate,
      direction,
    }, this.timeoutMs(frameEnd - frameStart + 1));
    const indexed = outcome.frames.map(f => ({ ...f, frame_index: f.frame_index + frameStart }));
    const mask = parseSegmentMask({ frames: indexed }, frameStart, frameEnd, input.frame_index,
      rendered.width, rendered.height);
    await this.audit(actor, input, series, {
      frame_start: frameStart,
      frame_end: frameEnd,
      generated_frames: outcome.frames.length,
      direction,
      model: this.model(),
      elapsed_ms: outcome.elapsed_ms,
    }, ip);
    return {
      mask,
      frame_start: frameStart,
      frame_end: frameEnd,
      model: this.model(),
      elapsed_ms: outcome.elapsed_ms,
      load_ms: outcome.load_ms,
      inference_ms: outcome.inference_ms,
    };
  }

  // Read by the workbench to decide whether the tool is offered; touches nothing but the configuration.
  available(): boolean {
    return this.enabled() && RATE_KEYS.every(key => {
      const value = Number(process.env[key]);
      return Number.isSafeInteger(value) && value > 0;
    });
  }

  private enabled(): boolean {
    return process.env.AI_SEGMENT_ENABLED === 'true' &&
      Boolean(process.env.AI_SEGMENT_MODEL_DIR) &&
      Boolean(process.env.AI_SEGMENT_CHECKPOINT);
  }

  private model(): string {
    return `efficient-medsam2-${process.env.AI_SEGMENT_VARIANT === 'tiny' ? 'tiny' : 'small'}`;
  }

  private maxPropagationFrames(): number {
    const value = Number(process.env.AI_SEGMENT_PROPAGATE_MAX_FRAMES ?? '64');
    if (!Number.isSafeInteger(value) || value <= 0) return 64;
    return Math.min(value, MAX_PROPAGATION_FRAMES);
  }

  private timeoutMs(frames: number): number {
    const configured = Number(process.env.AI_SEGMENT_TIMEOUT_MS ?? '240000');
    const base = Number.isSafeInteger(configured) && configured >= 30_000 && configured <= 900_000 ? configured : 240_000;
    return Math.max(base, Math.min(900_000, frames * 3_000));
  }

  private scalePrompt(prompt: SegmentPrompt, width: number, height: number): WorkerPrompt {
    const scaleX = MODEL_INPUT / width, scaleY = MODEL_INPUT / height;
    if (prompt.x >= width || prompt.y >= height) throw new BadRequestException('提示超出图像边界');
    if (prompt.type === 'box') {
      if (prompt.x + prompt.w > width || prompt.y + prompt.h > height ||
          prompt.points?.some(p => p.x >= width || p.y >= height)) throw new BadRequestException('提示超出图像边界');
      return { type: 'box', x: prompt.x * scaleX, y: prompt.y * scaleY,
        w: Math.max(1, prompt.w * scaleX), h: Math.max(1, prompt.h * scaleY),
        ...(prompt.points ? { points: prompt.points.map(p => ({ x: p.x * scaleX, y: p.y * scaleY, label: p.label })) } : {}) };
    }
    return { type: 'point', x: prompt.x * scaleX, y: prompt.y * scaleY };
  }

  private async renderFrames(caseId: string, series: SeriesRow, window: SegmentWindow | null,
    frameStart: number, frameEnd: number): Promise<{ frames: WorkerFrame[]; width: number; height: number }> {
    const indices = Array.from({ length: frameEnd - frameStart + 1 }, (_, offset) => frameStart + offset);
    const frames = new Array<WorkerFrame>(indices.length);
    let width = 0, height = 0;
    let cursor = 0;
    const render = async () => {
      while (cursor < indices.length) {
        const slot = cursor++;
        const index = indices[slot]!;
        const resolved = await this.orthanc.resolveSeriesFrame(series.orthanc_id, series.series_uid, index, series.frame_count);
        const png = await this.cache.render({
          case_id: caseId,
          series_uid: series.series_uid,
          instance_id: resolved.instance_id,
          frame_index: resolved.frame_index,
          window,
        });
        const metadata = await sharp(png).metadata();
        if (!metadata.width || !metadata.height) throw new ServiceUnavailableException('AI 分割帧尺寸不可用');
        if (!width) {
          width = metadata.width;
          height = metadata.height;
        } else if (metadata.width !== width || metadata.height !== height) {
          throw new ConflictException('序列帧尺寸不一致，无法生成统一掩膜');
        }
        const data = await sharp(png).resize(MODEL_INPUT, MODEL_INPUT, { fit: 'fill' }).png().toBuffer();
        frames[slot] = { data: data.toString('base64'), width, height };
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, indices.length) }, render));
    return { frames, width, height };
  }

  private async authorize(actor: AuthUser, caseId: string, seriesId: string, frameIndex: number): Promise<SeriesRow> {
    return this.db.transaction(async manager => {
      const current = await this.current(manager, actor);
      const series = await this.loadSeries(manager, caseId, seriesId);
      if (frameIndex >= series.frame_count) throw new BadRequestException('帧号超出序列范围');
      await new PermissionService(manager as unknown as DataSource).assertCaseAssignment(current, caseId, series.system_code, 'annotate');
      return series;
    });
  }

  private async current(manager: EntityManager, actor: AuthUser): Promise<AuthUser> {
    const [current] = await manager.query('SELECT *,expire_at::text FROM users WHERE id=$1 AND deleted_at IS NULL FOR NO KEY UPDATE', [actor.id]) as AuthUser[];
    if (!current || !accountAvailable(current) || current.updated_at.getTime() !== actor.updated_at.getTime()) {
      throw new ForbiddenException('账号或会话已失效');
    }
    return current;
  }

  private async loadSeries(manager: EntityManager, caseId: string, seriesId: string): Promise<SeriesRow> {
    const [series] = await manager.query(`SELECT s.id,s.orthanc_id,s.series_uid,s.frame_count,s.default_window,c.system_code,c.source,c.status
      FROM series s JOIN studies st ON st.id=s.study_id AND st.deleted_at IS NULL
      JOIN cases c ON c.id=st.case_id AND c.deleted_at IS NULL
      WHERE s.id=$1 AND st.case_id=$2 AND s.deleted_at IS NULL`, [seriesId, caseId]) as SeriesRow[];
    if (!series) throw new ForbiddenException('AI 分割资源不可访问');
    if (series.source !== 'synthetic') throw new ForbiddenException('AI 分割仅支持合成病例');
    if (series.status !== '标注中') throw new ForbiddenException('病例当前不可标注');
    const [confirmed] = await manager.query(`SELECT 1 FROM audit_logs WHERE target='cases:'||$1::text
      AND action IN ('case_import.deidentification_confirmed','case_manual.confirmed') LIMIT 1`, [caseId]) as unknown[];
    if (!confirmed) throw new ForbiddenException('病例尚未确认脱敏');
    return series;
  }

  private async admit(actor: AuthUser, input: SegmentRequest, phase: 'single' | 'propagate'): Promise<void> {
    const windowKey = phase === 'single' ? 'AI_SEGMENT_RATE_WINDOW_SECONDS' : 'AI_SEGMENT_PROPAGATE_RATE_WINDOW_SECONDS';
    const limitKey = phase === 'single' ? 'AI_SEGMENT_RATE_MAX' : 'AI_SEGMENT_PROPAGATE_RATE_MAX';
    const window = Number(process.env[windowKey]);
    const limit = Number(process.env[limitKey]);
    if (!Number.isSafeInteger(window) || window <= 0 || !Number.isSafeInteger(limit) || limit <= 0) {
      throw new ServiceUnavailableException('AI 分割限流配置尚未就绪');
    }
    const digest = createHash('sha256').update(JSON.stringify([
      actor.id, input.case_id, actor.updated_at.getTime(), phase,
    ])).digest('hex');
    let counter: unknown;
    try {
      counter = await this.redis.eval(increment, { keys: [`ai:segment:rate:v1:${digest}`], arguments: [String(window * 1000)] });
    } catch {
      throw new ServiceUnavailableException('AI 分割限流服务不可用');
    }
    if (typeof counter !== 'number' || !Number.isSafeInteger(counter) || counter < 1) {
      throw new ServiceUnavailableException('AI 分割限流服务不可用');
    }
    if (counter > limit) throw new HttpException('AI 分割请求过于频繁，请稍后重试', 429);
  }

  private async audit(actor: AuthUser, input: SegmentRequest, series: SeriesRow,
    detail: Record<string, unknown>, ip: string): Promise<void> {
    // Rendering and inference take time. Recheck the live account, assignment and case state
    // before returning pixels to the browser; audit and authority expire together.
    await this.db.transaction(async manager => {
      const current = await this.current(manager, actor);
      const live = await this.loadSeries(manager, input.case_id, series.id);
      if (live.frame_count !== series.frame_count || live.orthanc_id !== series.orthanc_id) {
        throw new ForbiddenException('AI 分割资源已变化');
      }
      await new PermissionService(manager as unknown as DataSource).assertCaseAssignment(current, input.case_id, live.system_code, 'annotate');
      await manager.query('INSERT INTO audit_logs(actor,action,target,detail,ip) VALUES($1,$2,$3,$4::jsonb,$5)', [
        current.id, 'ai.segment_generated', `cases:${input.case_id}`,
        JSON.stringify({ series_id: series.id, frame_index: input.frame_index, prompt: input.prompt, ...detail }), ip,
      ]);
    });
  }
}
