import { renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { canUpdateBrush, updateTrackedBrush, useTracking } from './useTracking';
import { aiApi } from './api';
import { frameMask } from '../annotations/drawing';
import type { Annotation } from '../annotations/types';
import { data } from '../../../test/fixtures/synthetic/viewer-interactions';

vi.mock('./api', () => ({ aiApi: { availability: vi.fn(), segment: vi.fn() } }));

function brush(id: string, key: number, start: number, end: number, rle: number[]): Annotation {
  return { id, series_id:'axial', tool:'brush', frame_start:start, frame_end:end, key_frame_index:key,
    window_preset:'{"center":55,"width":350}', part_id:'part', sign_tag_ids:['sign'], confidence:'typical', report_sent_ids:[3],
    geometry:{ width:2, height:2, rle, frames:Array.from({length:end-start+1},(_,i)=>i+start).filter(i=>i!==key)
      .map(frame_index=>({frame_index,width:2,height:2,rle})) } };
}
describe('updating a reviewed tracking interval', () => {
  it('can revise a nonrepresentative slice without changing the other masks or labels', () => {
    const old=brush('lesion',5,0,10,[1,2,1]), patch=brush('preview',1,1,1,[2,1,1]);
    const updated=updateTrackedBrush(old,patch);
    expect(updated).toMatchObject({id:'lesion',key_frame_index:5,frame_start:0,frame_end:10,sign_tag_ids:['sign'],report_sent_ids:[3]});
    for(let i=0;i<=10;i++) expect(frameMask(updated,i)?.rle).toEqual(i===1?[2,1,1]:[1,2,1]);
    expect(frameMask(old,1)?.rle).toEqual([1,2,1]);
  });
  it('merges overlapping intervals with different seeds and replaces an old representative when covered', () => {
    const old=brush('lesion',4,2,7,[4]), patch=brush('preview',6,4,9,[0,4]);
    const merged=updateTrackedBrush(old,patch);
    expect(merged).toMatchObject({frame_start:2,frame_end:9,key_frame_index:4});
    for(let i=2;i<=9;i++) expect(frameMask(merged,i)?.rle).toEqual(i<4?[4]:[0,4]);
    expect(canUpdateBrush(old,{...patch,series_id:'other'})).toBe(false);
    expect(canUpdateBrush(old,{...patch,window_preset:null})).toBe(false);
    expect(canUpdateBrush(old,brush('preview',9,8,10,[0,4]))).toBe(false);
  });
});

describe('offering the tool on the workbench', () => {
  const track = (supported: boolean) => renderHook(() => useTracking('token', 'case', data.series[0], null, true, supported));

  it('offers the tool only for a supported case and only after the server reports it as enabled', async () => {
    vi.mocked(aiApi.availability).mockResolvedValue(true);
    const { result, unmount } = track(true);
    expect(result.current.available).toBe(false);
    await waitFor(() => expect(result.current.available).toBe(true));
    expect(aiApi.availability).toHaveBeenCalledExactlyOnceWith('token', expect.any(AbortSignal));
    unmount();
    vi.mocked(aiApi.availability).mockClear();
    expect(track(false).result.current.available).toBe(false);
    expect(aiApi.availability).not.toHaveBeenCalled();
  });

  it('keeps the tool unavailable when the check fails', async () => {
    vi.mocked(aiApi.availability).mockRejectedValue(new Error('登录已失效'));
    const { result } = track(true);
    await waitFor(() => expect(aiApi.availability).toHaveBeenCalledOnce());
    expect(result.current.available).toBe(false);
  });
});
