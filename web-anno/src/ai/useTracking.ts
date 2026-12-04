import { useEffect, useRef, useState } from 'react';
import type { Annotation } from '../annotations/types';
import type { RleMask } from '../annotations/rle';
import type { FrameWindow, Series } from '../viewer/api';
import { aiApi } from './api';
import type { AiBox, AiPoint } from './types';

type Mode = 'off' | 'box' | 'inspect' | 'exclude' | 'include';
type Seed = { frame: number; box: AiBox; points: AiPoint[] };
export type LayerRange = [number, number];

export function useTracking(token: string, caseId: string, series: Series | undefined,
  window: FrameWindow | null, editable: boolean, supported: boolean) {
  const [mode, setMode] = useState<Mode>('off');
  const [available, setAvailable] = useState(false);
  const [pending, setPending] = useState<'single' | 'tracking'>();
  const [preview, setPreview] = useState<Annotation>();
  const [seed, setSeed] = useState<Seed>();
  const [range, setRange] = useState<LayerRange>([1, 1]); // Layer numbers displayed to the annotator
  const [visible, setVisible] = useState(true);
  const [error, setError] = useState('');
  const request = useRef<AbortController>();

  function clear() {
    request.current?.abort();
    request.current = undefined;
    setMode('off');
    setSeed(undefined);
    setPreview(undefined);
    setPending(undefined);
    setVisible(true);
    setError('');
  }

  useEffect(() => {
    clear();
    return () => request.current?.abort();
  }, [token, caseId, series?.id, window?.center, window?.width, editable]);

  // The toolbar offers the tool only after the server reports it as configured; a failed check leaves it unavailable.
  useEffect(() => {
    setAvailable(false);
    if (!supported) return;
    const controller = new AbortController();
    aiApi.availability(token, controller.signal).then(
      value => { if (!controller.signal.aborted) setAvailable(value); },
      () => { if (!controller.signal.aborted) setAvailable(false); },
    );
    return () => controller.abort();
  }, [token, supported]);

  async function predict(next: Seed, tracking?: LayerRange) {
    if (!editable || !series || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(tracking ? 'tracking' : 'single');
    setError('');
    try {
      const result = await aiApi.segment(token, controller.signal, {
        case_id: caseId, series_id: series.id, frame_index: next.frame, window,
        prompt: { type: 'box', ...next.box, points: next.points },
        propagate: tracking ? { enabled: true, direction: 'both', frame_start: tracking[0] - 1, frame_end: tracking[1] - 1 }
          : { enabled: false, direction: 'forward' },
      });
      if (controller.signal.aborted) return;
      if (!seed) {
        const last = series.frame_count;
        const first = Math.max(1, Math.min(next.frame + 1 - 31, last - 63));
        setRange([first, Math.min(last, first + 63)]);
        setMode('inspect');
      }
      setSeed(next);
      setVisible(true);
      setPreview({
        id: 'ai-preview', series_id: series.id, tool: 'brush', geometry: result.mask,
        frame_start: result.frame_start, frame_end: result.frame_end, key_frame_index: next.frame,
        window_preset: series.modality === 'CT' ? JSON.stringify(window ?? series.default_window) : null,
        part_id: null, sign_tag_ids: [], confidence: null, report_sent_ids: [],
      });
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : '分割失败，请重试');
    } finally {
      if (request.current === controller) {
        request.current = undefined;
        setPending(undefined);
      }
    }
  }

  function placePoint(frame: number, x: number, y: number) {
    if (!seed || seed.frame !== frame || (mode !== 'include' && mode !== 'exclude')) return;
    if (seed.points.length >= 32) { setError('每次框选最多支持 32 个修正点'); return; }
    void predict({ ...seed, points: [...seed.points, { x, y, label: mode === 'include' ? 1 : 0 }] });
  }

  return {
    mode, setMode, available, pending, preview, seed, range, setRange, visible, setVisible, error, clear,
    box(frame: number, box: AiBox) { if (mode === 'box') void predict({ frame, box, points: [] }); },
    placePoint,
    undoPoint() { if (seed?.points.length) void predict({ ...seed, points: seed.points.slice(0, -1) }); },
    track() { if (seed) void predict(seed, range); },
  };
}

export function canUpdateBrush(object: Annotation | undefined, preview: Annotation): object is Annotation {
  if (!object || object.tool !== 'brush' || object.series_id !== preview.series_id ||
      object.window_preset !== preview.window_preset || object.frame_end < preview.frame_start ||
      object.frame_start > preview.frame_end) return false;
  const before = object.geometry, after = preview.geometry;
  return 'rle' in before && 'rle' in after && before.width === after.width && before.height === after.height;
}

/** Replace the reviewed interval, retaining the object's identity, representative layer and semantic fields. */
export function updateTrackedBrush(object: Annotation, preview: Annotation): Annotation {
  const before = object.geometry, after = preview.geometry;
  if (!canUpdateBrush(object, preview) || !('rle' in before) || !('rle' in after)) throw new Error('无法更新所选画笔');
  const frames = new Map<number, RleMask & { frame_index: number }>();
  for (const [g, key] of [[before, object.key_frame_index], [after, preview.key_frame_index]] as const) {
    frames.set(key, { frame_index: key, width: g.width, height: g.height, rle: g.rle });
    for (const f of g.frames ?? []) frames.set(f.frame_index, f);
  }
  const key = frames.get(object.key_frame_index)!;
  frames.delete(object.key_frame_index);
  return { ...object, frame_start: Math.min(object.frame_start, preview.frame_start), frame_end: Math.max(object.frame_end, preview.frame_end),
    geometry: { width: key.width, height: key.height, rle: key.rle, frames: [...frames.values()].sort((a, b) => a.frame_index - b.frame_index) } };
}
