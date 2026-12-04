import { describe, expect, it } from 'vitest';
import { parseSegmentMask, parseSegmentRequest, trackingInterval } from './ai-input';

const caseId = '10000000-0000-4000-8000-000000000001';
const seriesId = '20000000-0000-4000-8000-000000000002';
const box = { type: 'box', x: 10, y: 20, w: 100, h: 80 };
const base = { case_id: caseId, series_id: seriesId, frame_index: 3, prompt: box };
const parse = (changes: Record<string, unknown> = {}) => parseSegmentRequest({ ...base, ...changes });
const frame = (frame_index: number, rle: number[]) => ({ frame_index, width: 2, height: 2, rle });
const mask = (frames: unknown[]) => ({ frames });

describe('AI segment request', () => {
  it('normalizes ids and defaults to both-direction propagation at the server cap', () => {
    expect(parse({ case_id: caseId.toUpperCase() })).toEqual({
      case_id: caseId, series_id: seriesId, frame_index: 3, window: null, prompt: box,
      propagate: { enabled: true, direction: 'both', max_frames: 0 },
    });
  });

  it('accepts point prompts, explicit windows and single-frame requests', () => {
    expect(parse({ prompt: { type: 'point', x: 1.5, y: 2 }, window: { center: 40, width: 400 },
      propagate: { enabled: false } }).prompt).toEqual({ type: 'point', x: 1.5, y: 2 });
    expect(parse({ propagate: { enabled: true, direction: 'forward' } }).propagate)
      .toEqual({ enabled: true, direction: 'forward', max_frames: 0 });
    expect(parse({ window: null }).window).toBeNull();
  });

  it('accepts signed corrections and caps the selected interval on a long series', () => {
    const points = [{ x: 4.5, y: 1, label: 0 }, { x: 1, y: 2, label: 1 }];
    const request = parse({ prompt: { ...box, points }, frame_index: 97,
      propagate: { enabled: true, frame_start: 80, frame_end: 110 } });
    expect(request.prompt).toEqual({ ...box, points });
    expect(trackingInterval(request, 600, 64)).toEqual([80, 110]);
    expect(() => trackingInterval(request, 100, 64)).toThrow();
    expect(() => trackingInterval(request, 600, 30)).toThrow();
    expect(() => trackingInterval({ ...request, frame_index: 12 }, 600, 64)).toThrow();
    expect(trackingInterval(parse({ propagate: { enabled: true, direction: 'forward' } }), 10, 7)).toEqual([3, 9]);
  });

  it.each([
    { propagate: { enabled: true, frame_start: 2 } }, { propagate: { enabled: false, frame_start: 2, frame_end: 3 } },
    { prompt: { ...box, points: [{ x: 2, y: 2, label: 2 }] } },
    { prompt: { ...box, points: Array(33).fill({ x: 2, y: 2, label: 0 }) } },
    { case_id: 'x' }, { series_id: 'x' }, { frame_index: -1 }, { frame_index: 1.5 },
    { prompt: { type: 'mask', x: 0, y: 0 } },
    { prompt: { type: 'box', x: 0, y: 0, w: 0, h: 1 } },
    { prompt: { type: 'box', x: 0, y: 0, w: 1, h: 1, extra: 1 } },
    { prompt: { type: 'point', x: 0, y: 0, w: 2 } },
    { prompt: { type: 'point', x: Number.NaN, y: 0 } },
    { prompt: null },
    { window: { center: 1, width: 0 } }, { window: { center: 1, width: 2, extra: 1 } },
    { window: { center: '1', width: 2 } },
    { propagate: { enabled: 'yes' } }, { propagate: { enabled: true, direction: 'backward' } },
    { propagate: { enabled: true, max_frames: -1 } }, { propagate: { enabled: true, max_frames: 1.5 } },
    { propagate: { enabled: true, max_frames: 8 } },
    { propagate: { enabled: true, extra: 1 } },
    { extra: 1 },
  ])('rejects invalid request %j', changes => {
    expect(() => parse(changes)).toThrow();
  });
});

describe('AI segment mask', () => {
  it('keeps the key frame as the representative mask and sorts the other frames', () => {
    const result = parseSegmentMask(mask([frame(4, [0, 4]), frame(3, [1, 2, 1]), frame(2, [0, 4])]), 2, 4, 3, 2, 2);
    expect(result).toEqual({ width: 2, height: 2, rle: [1, 2, 1], frames: [frame(2, [0, 4]), frame(4, [0, 4])] });
  });

  it('requires the key frame and unique frame numbers', () => {
    expect(() => parseSegmentMask(mask([frame(2, [0, 4]), frame(3, [0, 4])]), 2, 4, 3, 2, 2)).toThrow('缺少');
    expect(() => parseSegmentMask(mask([frame(2, [0, 4])]), 2, 4, 3, 2, 2)).toThrow('标注帧');
    expect(() => parseSegmentMask(mask([frame(3, [0, 4]), frame(3, [0, 4])]), 3, 4, 3, 2, 2)).toThrow('重复帧');
    expect(() => parseSegmentMask({ frames: [] }, 2, 4, 3, 2, 2)).toThrow();
    expect(() => parseSegmentMask({}, 2, 4, 3, 2, 2)).toThrow();
  });

  it('rejects out-of-range frames, mismatched sizes and malformed RLE', () => {
    expect(() => parseSegmentMask(mask([frame(5, [0, 4])]), 2, 4, 5, 2, 2)).toThrow();
    expect(() => parseSegmentMask(mask([{ frame_index: 3, width: 4, height: 1, rle: [0, 4] }]), 2, 4, 3, 2, 2))
      .toThrow('尺寸');
    for (const rle of [[], [5], [3], [1, 2], [0, 0, 4], [1, 0, 3], [-1, 5], [0, 4, 0]]) {
      expect(() => parseSegmentMask(mask([{ frame_index: 3, width: 2, height: 2, rle }]), 2, 4, 3, 2, 2))
        .toThrow();
    }
    expect(() => parseSegmentMask(mask([{ frame_index: 3.5, width: 2, height: 2, rle: [0, 4] }]), 2, 4, 3, 2, 2))
      .toThrow();
  });
});
