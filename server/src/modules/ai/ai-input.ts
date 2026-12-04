import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';

export interface SegmentWindow {
  center: number;
  width: number;
}

export interface CorrectionPoint { x: number; y: number; label: 0 | 1 }

export type SegmentPrompt =
  | { type: 'box'; x: number; y: number; w: number; h: number; points?: CorrectionPoint[] }
  | { type: 'point'; x: number; y: number };

export interface SegmentRequest {
  case_id: string;
  series_id: string;
  frame_index: number;
  window: SegmentWindow | null;
  prompt: SegmentPrompt;
  propagate: { enabled: boolean; direction: 'both' | 'forward'; max_frames: number; frame_start?: number; frame_end?: number };
}

export interface SegmentFrameMask {
  frame_index: number;
  width: number;
  height: number;
  rle: number[];
}

export interface SegmentMask {
  width: number;
  height: number;
  rle: number[];
  frames: SegmentFrameMask[];
}

export interface SegmentResult {
  mask: SegmentMask;
  frame_start: number;
  frame_end: number;
  model: string;
  elapsed_ms: number;
  load_ms: number;
  inference_ms: number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function invalid(message: string): never {
  throw new BadRequestException(message);
}

function record(value: unknown, keys: readonly string[], message: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => !keys.includes(key))) invalid(message);
  return value as Record<string, unknown>;
}

function integer(value: unknown, message: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 2147483647) invalid(message);
  return value;
}

function coordinate(value: unknown, message: string, positive = false): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || (positive && value === 0)) invalid(message);
  return value;
}

function window(value: unknown): SegmentWindow | null {
  if (value === undefined || value === null) return null;
  const item = record(value, ['center', 'width'], '窗参数无效');
  if (typeof item.center !== 'number' || !Number.isFinite(item.center) ||
      typeof item.width !== 'number' || !Number.isFinite(item.width) || item.width <= 0) invalid('窗参数无效');
  return { center: item.center, width: item.width };
}

function prompt(value: unknown): SegmentPrompt {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('AI 分割提示无效');
  const item = value as Record<string, unknown>;
  if (item.type === 'box') {
    record(item, ['type', 'x', 'y', 'w', 'h', 'points'], 'AI 分割提示无效');
    let points: CorrectionPoint[] | undefined;
    if (item.points !== undefined) {
      if (!Array.isArray(item.points) || item.points.length > 32) invalid('修正点数量无效');
      points = item.points.map(value => {
        const p = record(value, ['x', 'y', 'label'], '修正点无效');
        if (p.label !== 0 && p.label !== 1) invalid('修正点类型无效');
        return { x: coordinate(p.x, '修正点无效'), y: coordinate(p.y, '修正点无效'), label: p.label };
      });
    }
    return { type: 'box', x: coordinate(item.x, 'AI 分割提示无效'), y: coordinate(item.y, 'AI 分割提示无效'),
      w: coordinate(item.w, 'AI 分割提示无效', true), h: coordinate(item.h, 'AI 分割提示无效', true),
      ...(points ? { points } : {}) };
  }
  if (item.type === 'point') {
    record(item, ['type', 'x', 'y'], 'AI 分割提示无效');
    return { type: 'point', x: coordinate(item.x, 'AI 分割提示无效'), y: coordinate(item.y, 'AI 分割提示无效') };
  }
  return invalid('AI 分割提示无效');
}

function propagation(value: unknown) {
  if (value === undefined) return { enabled: true, direction: 'both' as const, max_frames: 0 };
  const item = record(value, ['enabled', 'direction', 'max_frames', 'frame_start', 'frame_end'], '传播参数无效');
  const enabled = item.enabled;
  if (typeof enabled !== 'boolean') invalid('传播参数无效');
  if (item.direction !== undefined && item.direction !== 'both' && item.direction !== 'forward') invalid('传播方向无效');
  const direction: 'both' | 'forward' = item.direction === 'forward' ? 'forward' : 'both';
  const maxFrames = item.max_frames === undefined ? 0 : integer(item.max_frames, '传播帧数上限无效');
  // The concrete cap lives in AI_SEGMENT_PROPAGATE_MAX_FRAMES so one request cannot
  // widen it; accepting other values would silently ignore what the caller asked for.
  if (maxFrames !== 0) invalid('传播帧数上限由服务端配置决定');
  if (item.frame_start !== undefined || item.frame_end !== undefined) {
    const start = integer(item.frame_start, '追踪范围无效');
    const end = integer(item.frame_end, '追踪范围无效');
    if (!enabled || start > end) invalid('追踪范围无效');
    return { enabled, direction, max_frames: maxFrames, frame_start: start, frame_end: end };
  }
  return { enabled, direction, max_frames: maxFrames };
}

export function trackingInterval(input: SegmentRequest, count: number, cap: number): [number, number] {
  const key = input.frame_index, p = input.propagate;
  if (!p.enabled) return [key, key];
  const start = p.frame_start ?? (p.direction === 'forward' ? key : 0);
  const end = p.frame_end ?? count - 1;
  if (start > key || end < key || end >= count || (p.direction === 'forward' && start !== key)) {
    invalid('追踪范围必须位于本序列内并包含代表层，向后续层追踪时应从代表层开始');
  }
  if (end - start + 1 > cap) invalid(`所选范围超过单次传播上限 ${cap} 帧`);
  return [start, end];
}

export function parseSegmentRequest(body: unknown): SegmentRequest {
  const item = record(body, ['case_id', 'series_id', 'frame_index', 'window', 'prompt', 'propagate'], 'AI 分割参数无效');
  if (typeof item.case_id !== 'string' || !UUID.test(item.case_id)) invalid('AI 分割参数无效');
  if (typeof item.series_id !== 'string' || !UUID.test(item.series_id)) invalid('AI 分割参数无效');
  return {
    case_id: item.case_id.toLowerCase(),
    series_id: item.series_id.toLowerCase(),
    frame_index: integer(item.frame_index, 'AI 分割参数无效'),
    window: window(item.window),
    prompt: prompt(item.prompt),
    propagate: propagation(item.propagate),
  };
}

function rle(value: unknown, count: number): number[] {
  if (!Array.isArray(value) || !value.length) throw new ServiceUnavailableException('AI 分割返回掩膜无效');
  let total = 0;
  const runs = value.map((run, index) => {
    if (typeof run !== 'number' || !Number.isSafeInteger(run) || run < 0 || (index > 0 && run === 0) ||
        run > count - total) throw new ServiceUnavailableException('AI 分割返回掩膜无效');
    total += run;
    return run;
  });
  if (total !== count) throw new ServiceUnavailableException('AI 分割返回掩膜无效');
  return runs;
}

function frameMask(value: unknown, frameStart: number, frameEnd: number, width: number, height: number): SegmentFrameMask {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ServiceUnavailableException('AI 分割返回掩膜无效');
  const item = value as Record<string, unknown>;
  const index = item.frame_index;
  if (typeof index !== 'number' || !Number.isInteger(index) || index < frameStart || index > frameEnd) {
    throw new ServiceUnavailableException('AI 分割返回帧号无效');
  }
  if (item.width !== width || item.height !== height) throw new ServiceUnavailableException('AI 分割返回掩膜尺寸不一致');
  const count = width * height;
  if (!Number.isSafeInteger(count)) throw new ServiceUnavailableException('AI 分割返回掩膜无效');
  return { frame_index: index, width, height, rle: rle(item.rle, count) };
}

export function parseSegmentMask(value: unknown, frameStart: number, frameEnd: number, keyFrame: number,
  width: number, height: number): SegmentMask {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ServiceUnavailableException('AI 分割返回无效');
  const item = value as Record<string, unknown>;
  if (!Array.isArray(item.frames) || !item.frames.length) throw new ServiceUnavailableException('AI 分割返回无效');
  const frames = item.frames.map(entry => frameMask(entry, frameStart, frameEnd, width, height));
  if (new Set(frames.map(frame => frame.frame_index)).size !== frames.length) throw new ServiceUnavailableException('AI 分割返回重复帧');
  const key = frames.find(frame => frame.frame_index === keyFrame);
  if (!key) throw new ServiceUnavailableException('AI 分割未返回标注帧掩膜');
  if (frames.length !== frameEnd - frameStart + 1) throw new ServiceUnavailableException('AI 追踪缺少部分层，请重试');
  return {
    width, height, rle: key.rle,
    frames: frames.filter(frame => frame.frame_index !== keyFrame)
      .sort((a, b) => a.frame_index - b.frame_index),
  };
}
