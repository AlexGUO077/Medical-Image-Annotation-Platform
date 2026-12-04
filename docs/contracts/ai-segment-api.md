# AI 辅助分割接口（MedSAM2 原型）

依据 [D-47](../decisions/D-47-ai-segmentation-medsam2.md)。2026-12-04 按仓库外实验原型入库，未新增分割能力。仅在显式启用且本机配置了模型时开放；演示实例和开发实例的容器化部署不启用。响应 `Cache-Control: no-store, private`。

## 可用性查询

`GET /api/ai/segment/availability`，需要登录，不接受查询参数，返回 `{ "enabled": true }` 或 `{ "enabled": false }`。

`enabled` 为 true 表示本实例已配置开关、模型目录、权重路径和两档限流参数，即 `POST /api/ai/segment` 不会因配置缺失返回 503。它不检查账号权限、病例、Redis 和模型进程。工作台仅在 `enabled` 为 true 且病例 `source` 为 `synthetic` 时显示“AI”入口；查询失败按 false 处理。

## 请求

`POST /api/ai/segment`，需要登录，不接受查询参数。请求体只允许下列字段，出现其他字段按 400 拒绝。

| 字段 | 说明 |
| --- | --- |
| `case_id`、`series_id` | UUID |
| `frame_index` | 代表层，从 0 起 |
| `window` | 可选 `{center,width}`；缺省使用序列默认窗 |
| `prompt` | `{type:"box",x,y,w,h,points?:[{x,y,label}]}` 或 `{type:"point",x,y}`；坐标为原始 DICOM 像素坐标，`label` 1 为前景点、0 为背景点，修正点最多 32 个 |
| `propagate` | 可选 `{enabled,direction:"both"\|"forward",frame_start?,frame_end?}` |

- 单层请求必须传 `propagate.enabled=false`。省略 `propagate` 时按双向追踪处理。
- 追踪范围必须位于本序列内并包含代表层；单向追踪从代表层开始。单次层数不超过 `AI_SEGMENT_PROPAGATE_MAX_FRAMES`（缺省 64，上限 256）。

## 权限与边界

- 开关：`AI_SEGMENT_ENABLED=true` 且 `AI_SEGMENT_MODEL_DIR`、`AI_SEGMENT_CHECKPOINT` 已配置，否则 503。
- 账号：当前账号可用，会话版本与令牌一致；持有该病例、该系统的有效标注分派（annotate）。学生没有生产分派，因此被拒绝。
- 病例：`source` 为 `synthetic`，已有脱敏确认审计（导入确认或手工录入确认），状态为“标注中”；序列属于该病例。
- 限流：按账号、病例、会话版本和阶段（单层或传播）在 Redis 计数。参数缺失返回 503，超限返回 429。参数为 `AI_SEGMENT_RATE_WINDOW_SECONDS`、`AI_SEGMENT_RATE_MAX`、`AI_SEGMENT_PROPAGATE_RATE_WINDOW_SECONDS`、`AI_SEGMENT_PROPAGATE_RATE_MAX`。
- 推理后复核：返回前在事务内重新校验账号、分派、病例状态，以及序列未变化，并写审计 `ai.segment_generated`。审计记录序列、代表层、提示、层范围、方向、模型和耗时，不含影像内容。

## 响应

```json
{
  "mask": { "width": 512, "height": 512, "rle": [], "frames": [{ "frame_index": 0, "width": 512, "height": 512, "rle": [] }] },
  "frame_start": 0, "frame_end": 24, "model": "efficient-medsam2-small",
  "elapsed_ms": 0, "load_ms": 0, "inference_ms": 0
}
```

- `mask.rle` 是代表层的掩膜，`frames` 是其余各层。掩膜为行优先、以背景行程开始的二值 RLE，尺寸必须与渲染帧一致；缺层、重复层或尺寸不一致均按 503 处理。
- 模型输出只是预览。前端“采用”后转成普通画笔对象，走既有 [annotations 契约](annotations-api.md) 的保存、提交和审核。本接口不写标注数据，不改病例版本或状态。

## 运行环境

- Node 以常驻子进程调用 `AI_SEGMENT_PYTHON`（缺省 `python3`）执行 `AI_SEGMENT_SCRIPT`（缺省 `server/workers/segment_worker.py`）。请求串行处理；超过 `AI_SEGMENT_TIMEOUT_MS`（缺省 240000）终止子进程。
- Python 3.11，依赖见 `server/workers/requirements-segment.txt`。`AI_SEGMENT_MODEL_DIR` 为 MedSAM2 源码目录，`AI_SEGMENT_CHECKPOINT` 为权重文件；`AI_SEGMENT_VARIANT` 取 `small` 或 `tiny`；`AI_SEGMENT_THREADS` 为计算线程数（缺省 4）。推理全部在本机 CPU 上进行。
