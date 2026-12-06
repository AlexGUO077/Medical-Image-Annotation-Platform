export interface AiFrameMask {
  frame_index: number;
  width: number;
  height: number;
  rle: number[];
}

export interface AiMask {
  width: number;
  height: number;
  rle: number[];
  frames: AiFrameMask[];
}

export interface AiPoint { x: number; y: number; label: 0 | 1 }
export interface AiBox { x: number; y: number; w: number; h: number }

export interface AiSegmentRequest {
  case_id: string;
  series_id: string;
  frame_index: number;
  window: { center: number; width: number } | null;
  prompt: ({ type: 'box'; points?: AiPoint[] } & AiBox) |
    { type: 'point'; x: number; y: number };
  propagate?: { enabled: boolean; direction: 'both' | 'forward'; frame_start?: number; frame_end?: number };
}

export interface AiSegmentResult {
  mask: AiMask;
  frame_start: number;
  frame_end: number;
  model: string;
  elapsed_ms: number;
}
