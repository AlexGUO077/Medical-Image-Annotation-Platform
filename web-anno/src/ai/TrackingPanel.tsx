import { Button } from 'antd';
import type { useTracking } from './useTracking';

interface Props {
  ai: ReturnType<typeof useTracking>; frame: number; count: number; updateNumber?: number;
  onFrame(frame: number): void; onAdopt(update: boolean): void; onClose(): void;
}

export function TrackingPanel({ ai, frame, count, updateNumber, onFrame, onAdopt, onClose }: Props) {
  if (ai.mode === 'off') return null;
  const { seed, preview, pending, range } = ai;
  const atSeed = frame === seed?.frame;
  const inside = preview && frame >= preview.frame_start && frame <= preview.frame_end;
  const invalid = !seed || !range.every(Number.isInteger) || range[0] < 1 || range[1] > count ||
    range[0] > seed.frame + 1 || range[1] < seed.frame + 1 || range[0] === range[1];
  const description = pending === 'tracking' ? '正在双向追踪…' : pending ? '正在生成代表层预览…'
    : preview ? (inside ? `第 ${frame + 1} 层 · 掩膜预览` : `第 ${frame + 1} 层 · 在预览范围外`) : '在代表层拖出矩形框';
  return <section className="ai-trial-bar ai-tracking-panel" aria-label="AI 追踪预览" aria-busy={!!pending} onWheel={e => e.stopPropagation()}>
    <div className="ai-tracking-row"><strong role="status">{description}</strong>
      {preview && <span>已生成第 {preview.frame_start + 1}–{preview.frame_end + 1} 层</span>}
      {preview && <label><input type="checkbox" checked={ai.visible} onChange={e => ai.setVisible(e.target.checked)}/> 显示预览</label>}
      <Button size="small" onClick={onClose}>放弃</Button>
    </div>
    {ai.error && <span role="alert">{ai.error}</span>}
    {seed && preview && <>
      <div className="ai-tracking-row">
        {atSeed ? <>
          <Button size="small" type={ai.mode === 'exclude' ? 'primary' : 'default'} onClick={() => ai.setMode('exclude')} disabled={!!pending}>排除外扩</Button>
          <Button size="small" type={ai.mode === 'include' ? 'primary' : 'default'} onClick={() => ai.setMode('include')} disabled={!!pending}>补入目标</Button>
          {seed.points.length > 0 && <Button size="small" onClick={ai.undoPoint} disabled={!!pending}>撤回一点</Button>}
          <span>{ai.mode === 'exclude' ? '点在多圈进来的组织上' : ai.mode === 'include' ? '点在漏掉的目标内' : '可点击修正代表层'} · {seed.points.length} 点</span>
        </> : <Button size="small" onClick={() => onFrame(seed.frame)}>返回代表层 {seed.frame + 1}</Button>}
      </div>
      <div className="ai-tracking-row">
        {count > 1 && <>
          <label>追踪层 <input aria-label="追踪起始层" type="number" min={1} max={seed.frame + 1} value={range[0] || ''} disabled={!!pending} onChange={e => ai.setRange([Number(e.target.value), range[1]])}/></label>
          <label>至 <input aria-label="追踪结束层" type="number" min={seed.frame + 1} max={count} value={range[1] || ''} disabled={!!pending} onChange={e => ai.setRange([range[0], Number(e.target.value)])}/></label>
          <Button size="small" disabled={invalid || !!pending} onClick={ai.track}>追踪所选层</Button>
        </>}
        <Button size="small" type={updateNumber === undefined ? 'primary' : 'default'} disabled={!!pending} onClick={() => onAdopt(false)}>{updateNumber === undefined ? '采用' : '新增为画笔'}</Button>
        {updateNumber !== undefined && <Button size="small" type="primary" disabled={!!pending} onClick={() => onAdopt(true)}>更新对象 {updateNumber}</Button>}
      </div>
    </>}
  </section>;
}
