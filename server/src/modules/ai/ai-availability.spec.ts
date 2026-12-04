import { BadRequestException } from '@nestjs/common';
import { afterEach, describe, expect, it } from 'vitest';
import { AiSegmentService } from './ai-segment.service';
import { AiController } from './ai.controller';

const KEYS = ['AI_SEGMENT_ENABLED', 'AI_SEGMENT_MODEL_DIR', 'AI_SEGMENT_CHECKPOINT',
  'AI_SEGMENT_RATE_WINDOW_SECONDS', 'AI_SEGMENT_RATE_MAX',
  'AI_SEGMENT_PROPAGATE_RATE_WINDOW_SECONDS', 'AI_SEGMENT_PROPAGATE_RATE_MAX'];
const saved = Object.fromEntries(KEYS.map(key => [key, process.env[key]]));
const READY = {
  AI_SEGMENT_ENABLED: 'true',
  AI_SEGMENT_MODEL_DIR: '/models/MedSAM2',
  AI_SEGMENT_CHECKPOINT: '/models/eff_medsam2_small.pt',
  AI_SEGMENT_RATE_WINDOW_SECONDS: '60',
  AI_SEGMENT_RATE_MAX: '25',
  AI_SEGMENT_PROPAGATE_RATE_WINDOW_SECONDS: '300',
  AI_SEGMENT_PROPAGATE_RATE_MAX: '4',
};
function configure(values: Record<string, string | undefined>) {
  for (const key of KEYS) {
    if (values[key] === undefined) delete process.env[key];
    else process.env[key] = values[key];
  }
}

// The availability check reads configuration only, so the injected dependencies stay unused.
const service: AiSegmentService = Object.create(AiSegmentService.prototype);
const controller = new AiController(service);

afterEach(() => configure(saved));

describe('AI segment availability', () => {
  it('is offered only when the switch, the model paths and both rate limits are configured', () => {
    configure(READY);
    expect(service.available()).toBe(true);
    for (const key of KEYS) {
      configure({ ...READY, [key]: '' });
      expect(service.available(), key).toBe(false);
    }
    configure({ ...READY, AI_SEGMENT_ENABLED: 'false' });
    expect(service.available()).toBe(false);
    configure({ ...READY, AI_SEGMENT_RATE_MAX: '0', AI_SEGMENT_PROPAGATE_RATE_MAX: '2.5' });
    expect(service.available()).toBe(false);
  });

  it('reports the configuration to a signed-in caller and rejects query parameters', () => {
    configure(READY);
    expect(controller.availability({})).toEqual({ enabled: true });
    configure({});
    expect(controller.availability({})).toEqual({ enabled: false });
    expect(() => controller.availability({ case_id: '10000000-0000-4000-8000-000000000001' })).toThrow(BadRequestException);
  });
});
