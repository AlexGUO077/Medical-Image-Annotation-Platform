#!/usr/bin/env python3
"""Efficient MedSAM2 segmentation worker.

Reads one JSON request per line from stdin and writes exactly one JSON response
per line to stdout. The model loads lazily on the first request so that a
disabled endpoint never pays the import cost.

Request shape:
    {"frames":[{"data": <base64 png 512x512>, "width": <orig>, "height": <orig>}],
     "start": <index into frames>, "propagate": <bool>, "direction": "both"|"forward",
     "prompt": {"type":"box","x":..,"y":..,"w":..,"h":..} | {"type":"point","x":..,"y":..}}

Prompt coordinates are already scaled to the 512x512 model input by the server.
"""
from contextlib import redirect_stdout
import base64
import io
import json
import os
import sys
import time
import traceback

os.environ.setdefault('CUDA_VISIBLE_DEVICES', '')
os.environ.setdefault('OMP_NUM_THREADS', '4')

MODEL_INPUT = 512
MEAN = (0.485, 0.456, 0.406)
STD = (0.229, 0.224, 0.225)

_predictor = None


def respond(payload):
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + '\n')
    sys.stdout.flush()


def fail(message):
    respond({'ok': False, 'error': {'code': 'AI_SEGMENT_FAILED', 'message': message}})


def load_predictor():
    global _predictor
    if _predictor is not None:
        return _predictor
    model_dir = os.environ.get('AI_SEGMENT_MODEL_DIR', '')
    checkpoint = os.environ.get('AI_SEGMENT_CHECKPOINT', '')
    if not model_dir or not os.path.isdir(model_dir):
        raise RuntimeError('AI_SEGMENT_MODEL_DIR is not a directory')
    if not checkpoint or not os.path.isfile(checkpoint):
        raise RuntimeError('AI_SEGMENT_CHECKPOINT is not a file')
    if model_dir not in sys.path:
        sys.path.insert(0, model_dir)

    import torch
    torch.set_num_threads(int(os.environ.get('AI_SEGMENT_THREADS', '4')))

    from efficient_track_anything.build_efficienttam import build_efficienttam_video_predictor_npz

    variant = os.environ.get('AI_SEGMENT_VARIANT', 'small')
    config_file = {'small': 'efficienttam_s_512x512.yaml', 'tiny': 'efficienttam_ti_512x512.yaml'}[variant]
    _predictor = build_efficienttam_video_predictor_npz('configs/' + config_file, checkpoint, device='cpu')
    return _predictor


def encode_rle(mask):
    """COCO-style RLE starting from the background run."""
    import numpy as np
    flat = (mask.reshape(-1) != 0).astype(np.uint8)
    if flat.size == 0:
        return []
    change = np.flatnonzero(flat[1:] != flat[:-1]) + 1
    bounds = np.concatenate(([0], change, [flat.size]))
    runs = np.diff(bounds).tolist()
    if flat[0] == 1:
        runs = [0] + runs
    return [int(value) for value in runs]


def mask_from_logits(logits, width, height):
    import numpy as np
    from PIL import Image
    value = logits
    if hasattr(value, 'detach'):
        value = value.detach().cpu().float().numpy()
    value = np.asarray(value)
    while value.ndim > 2:
        value = value[0]
    mask = (value > 0).astype(np.uint8) * 255
    if (mask.shape[1], mask.shape[0]) != (width, height):
        mask = np.asarray(Image.fromarray(mask).resize((width, height), Image.NEAREST))
    return encode_rle(mask > 0)


def segment(request, predictor):
    import numpy as np
    import torch
    from PIL import Image

    frames = request.get('frames')
    if not isinstance(frames, list) or not frames:
        raise ValueError('frames is empty')
    start = int(request.get('start', -1))
    if start < 0 or start >= len(frames):
        raise ValueError('start is out of range')
    width = int(frames[start]['width'])
    height = int(frames[start]['height'])
    if width <= 0 or height <= 0:
        raise ValueError('invalid frame size')

    video = []
    for item in frames:
        if int(item['width']) != width or int(item['height']) != height:
            raise ValueError('frame sizes differ')
        raw = base64.b64decode(item['data'], validate=True)
        image = Image.open(io.BytesIO(raw)).convert('RGB').resize((MODEL_INPUT, MODEL_INPUT), Image.BILINEAR)
        array = np.asarray(image, dtype=np.float32) / 255.0
        array = (array - np.array(MEAN, dtype=np.float32)) / np.array(STD, dtype=np.float32)
        video.append(array.transpose(2, 0, 1))
    tensor = torch.from_numpy(np.stack(video)).float()

    state = predictor.init_state(tensor, MODEL_INPUT, MODEL_INPUT)
    prompt = request.get('prompt') or {}
    if prompt.get('type') == 'box':
        box = np.array([prompt['x'], prompt['y'], prompt['x'] + prompt['w'], prompt['y'] + prompt['h']],
                       dtype=np.float32)
        corrections = prompt.get('points', [])
        points = np.array([[p['x'], p['y']] for p in corrections], dtype=np.float32) if corrections else None
        labels = np.array([p['label'] for p in corrections], dtype=np.int32) if corrections else None
        _, _, logits = predictor.add_new_points_or_box(state, frame_idx=start, obj_id=1, box=box,
                                                       points=points, labels=labels)
    elif prompt.get('type') == 'point':
        points = np.array([[prompt['x'], prompt['y']]], dtype=np.float32)
        labels = np.array([1], dtype=np.int32)
        _, _, logits = predictor.add_new_points_or_box(state, frame_idx=start, obj_id=1, points=points, labels=labels)
    else:
        raise ValueError('unsupported prompt')

    masks = {start: mask_from_logits(logits, width, height)}
    if request.get('propagate'):
        seed = logits[0, 0] > 0
        both = request.get('direction') == 'both'
        directions = ([False] if start < len(frames) - 1 else []) + ([True] if both and start > 0 else [])
        for reverse in directions:
            # Start each pass with exactly the mask the annotator previewed.
            predictor.reset_state(state)
            state = predictor.init_state(tensor, MODEL_INPUT, MODEL_INPUT)
            predictor.add_new_mask(state, frame_idx=start, obj_id=1, mask=seed)
            for index, _obj, out in predictor.propagate_in_video(state, start_frame_idx=start, reverse=reverse):
                if index != start:
                    masks[int(index)] = mask_from_logits(out, width, height)
        if set(masks) != set(range(0 if both else start, len(frames))):
            raise RuntimeError('Tracking did not return every requested slice')
    return [{'frame_index': index, 'width': width, 'height': height, 'rle': masks[index]}
            for index in sorted(masks)]


def main():
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        started = time.perf_counter()
        try:
            request = json.loads(line)
            with redirect_stdout(sys.stderr):
                predictor = load_predictor()
                ready = time.perf_counter()
                import torch
                with torch.inference_mode():
                    frames = segment(request, predictor)
            finished = time.perf_counter()
            respond({'ok': True, 'result': {
                'frames': frames,
                'load_ms': round((ready - started) * 1000),
                'inference_ms': round((finished - ready) * 1000),
                'elapsed_ms': round((finished - started) * 1000),
            }})
        except Exception:
            # Detail stays on stderr for operators; the browser only sees a generic message.
            traceback.print_exc(file=sys.stderr)
            sys.stderr.flush()
            fail('AI 分割失败')


if __name__ == '__main__':
    main()
