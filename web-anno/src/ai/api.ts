import type { AiFrameMask, AiSegmentRequest, AiSegmentResult } from './types';

export class AiRequestError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

function integer(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function rle(value: unknown, width: number, height: number): number[] | undefined {
  if (!Array.isArray(value) || !value.length) return undefined;
  const total = width * height;
  let sum = 0;
  for (const [index, run] of value.entries()) {
    if (typeof run !== 'number' || !Number.isSafeInteger(run) || run < 0 || (index > 0 && run === 0) || run > total - sum) return undefined;
    sum += run;
  }
  return sum === total ? value as number[] : undefined;
}

function frameMask(value: unknown, width: number, height: number): AiFrameMask | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const item = value as Record<string, unknown>;
  const index = integer(item.frame_index);
  const runs = rle(item.rle, width, height);
  if (index === undefined || item.width !== width || item.height !== height || !runs) return undefined;
  return { frame_index: index, width, height, rle: runs };
}

function result(value: unknown): AiSegmentResult | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const item = value as Record<string, unknown>;
  const mask = item.mask as Record<string, unknown> | undefined;
  const width = integer(mask?.width), height = integer(mask?.height);
  const frameStart = integer(item.frame_start), frameEnd = integer(item.frame_end);
  if (!mask || !width || !height || frameStart === undefined || frameEnd === undefined || frameStart > frameEnd) return undefined;
  const runs = rle(mask.rle, width, height);
  if (!runs || !Array.isArray(mask.frames)) return undefined;
  const frames = mask.frames.map(entry => frameMask(entry, width, height));
  if (frames.some(entry => !entry)) return undefined;
  return {
    mask: { width, height, rle: runs, frames: frames as AiFrameMask[] },
    frame_start: frameStart,
    frame_end: frameEnd,
    model: typeof item.model === 'string' ? item.model : 'efficient-medsam2',
    elapsed_ms: integer(item.elapsed_ms) ?? 0,
  };
}

export const aiApi = {
  async availability(token: string, signal: AbortSignal): Promise<boolean> {
    const response = await fetch('/api/ai/segment/availability', {
      method: 'GET',
      signal,
      cache: 'no-store',
      redirect: 'error',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!response.headers.get('content-type')?.includes('application/json')) {
      throw new AiRequestError(response.status, 'AI 分割响应格式无效');
    }
    const data = await response.json();
    if (!response.ok) throw new AiRequestError(response.status, typeof data.message === 'string' ? data.message : 'AI 分割状态查询失败');
    return data.enabled === true;
  },
  async segment(token: string, signal: AbortSignal, body: AiSegmentRequest): Promise<AiSegmentResult> {
    const response = await fetch('/api/ai/segment', {
      method: 'POST',
      signal,
      cache: 'no-store',
      redirect: 'error',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!response.headers.get('content-type')?.includes('application/json')) {
      throw new AiRequestError(response.status, 'AI 分割响应格式无效');
    }
    const data = await response.json();
    if (!response.ok) throw new AiRequestError(response.status, typeof data.message === 'string' ? data.message : 'AI 分割失败');
    const parsed = result(data);
    if (!parsed) throw new AiRequestError(502, 'AI 分割响应结构无效');
    const ids = [body.frame_index, ...parsed.mask.frames.map(f => f.frame_index)];
    const expectedStart = body.propagate?.enabled === false ? body.frame_index : body.propagate?.frame_start;
    const expectedEnd = body.propagate?.enabled === false ? body.frame_index : body.propagate?.frame_end;
    if ((expectedStart !== undefined && parsed.frame_start !== expectedStart) ||
        (expectedEnd !== undefined && parsed.frame_end !== expectedEnd) ||
        ids.length !== parsed.frame_end - parsed.frame_start + 1 || new Set(ids).size !== ids.length ||
        ids.some(i => i < parsed.frame_start || i > parsed.frame_end)) throw new AiRequestError(502, '追踪结果层号不完整');
    return parsed;
  },
};
