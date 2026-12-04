import { Injectable, Logger, OnModuleDestroy, ServiceUnavailableException } from '@nestjs/common';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { resolve } from 'node:path';

export interface WorkerFrame {
  data: string;
  width: number;
  height: number;
}

export interface WorkerPrompt {
  type: 'box' | 'point';
  x: number;
  y: number;
  w?: number;
  h?: number;
  points?: { x: number; y: number; label: 0 | 1 }[];
}

export interface WorkerRequest {
  frames: WorkerFrame[];
  start: number;
  prompt: WorkerPrompt;
  propagate: boolean;
  direction: 'both' | 'forward';
}

export interface WorkerFrameMask {
  frame_index: number;
  width: number;
  height: number;
  rle: number[];
}

export interface WorkerResult {
  frames: WorkerFrameMask[];
  elapsed_ms: number;
  load_ms: number;
  inference_ms: number;
}

// One long-lived CPU worker keeps model loading out of the request path. Requests are
// serialized so a 64-frame propagation cannot fight another inference for the same cores.
@Injectable()
export class AiWorkerService implements OnModuleDestroy {
  private readonly logger = new Logger(AiWorkerService.name);
  private child?: ChildProcessWithoutNullStreams;
  private buffer = '';
  private stderr = '';
  private queue: Promise<unknown> = Promise.resolve();
  private pending?: { resolve: (value: WorkerResult) => void; reject: (error: unknown) => void; timer: NodeJS.Timeout };

  segment(request: WorkerRequest, timeoutMs: number): Promise<WorkerResult> {
    const run = this.queue.then(() => this.execute(request, timeoutMs));
    this.queue = run.catch(() => undefined);
    return run;
  }

  onModuleDestroy(): void {
    this.terminate();
  }

  private execute(request: WorkerRequest, timeoutMs: number): Promise<WorkerResult> {
    return new Promise<WorkerResult>((resolveResult, reject) => {
      let child: ChildProcessWithoutNullStreams;
      try {
        child = this.ensureChild();
      } catch (error) {
        reject(error instanceof Error ? new ServiceUnavailableException('AI 分割进程不可用') : error);
        return;
      }
      if (this.pending) {
        reject(new ServiceUnavailableException('AI 分割进程状态无效'));
        return;
      }
      const timer = setTimeout(() => this.fail(new ServiceUnavailableException('AI 分割超时')), timeoutMs);
      this.pending = { resolve: resolveResult, reject, timer };
      this.buffer = '';
      child.stdin.write(`${JSON.stringify(request)}\n`, error => {
        if (error) this.fail(new ServiceUnavailableException('AI 分割进程不可用'));
      });
    });
  }

  private ensureChild(): ChildProcessWithoutNullStreams {
    if (this.child && this.child.exitCode === null && !this.child.killed) return this.child;
    // `.env.example` ships empty placeholders; treat blank as "use the default"
    // so a copied file cannot turn into spawn('').
    const python = process.env.AI_SEGMENT_PYTHON?.trim() || 'python3';
    const script = process.env.AI_SEGMENT_SCRIPT?.trim() || resolve(__dirname, '../../../workers/segment_worker.py');
    const child = spawn(python, [script], {
      env: this.environment(),
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => this.onData(chunk));
    child.stderr.on('data', (chunk: string) => {
      if (this.stderr.length < 4000) this.stderr += chunk;
    });
    child.on('error', () => this.fail(new ServiceUnavailableException('AI 分割进程不可用')));
    child.on('exit', code => {
      if (this.child === child) this.child = undefined;
      this.buffer = '';
      if (this.pending) this.fail(new ServiceUnavailableException(`AI 分割进程退出（${code ?? '信号'}）`));
    });
    this.stderr = '';
    this.child = child;
    return child;
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    if (this.buffer.length > 8_000_000) {
      this.fail(new ServiceUnavailableException('AI 分割进程输出过大'));
      return;
    }
    const index = this.buffer.indexOf('\n');
    if (index < 0) return;
    const line = this.buffer.slice(0, index);
    this.buffer = this.buffer.slice(index + 1);
    let response: { ok?: boolean; result?: WorkerResult; error?: { code?: string; message?: string } };
    try {
      response = JSON.parse(line) as typeof response;
    } catch {
      this.fail(new ServiceUnavailableException('AI 分割返回无效'));
      return;
    }
    if (response.ok !== true || !response.result) {
      this.fail(new ServiceUnavailableException(response.error?.message ?? 'AI 分割失败'));
      return;
    }
    this.finish(response.result);
  }

  private finish(value: WorkerResult): void {
    const pending = this.pending;
    if (!pending) return;
    this.pending = undefined;
    clearTimeout(pending.timer);
    pending.resolve(value);
  }

  private fail(error: unknown): void {
    const pending = this.pending;
    this.pending = undefined;
    if (pending) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    if (this.stderr) this.logger.warn(`AI 分割进程输出：${this.stderr.slice(0, 2000)}`);
    this.terminate();
  }

  private terminate(): void {
    const child = this.child;
    this.child = undefined;
    this.buffer = '';
    if (!child) return;
    try {
      if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGKILL');
      else child.kill('SIGKILL');
    } catch { /* The worker may already have exited. */ }
  }

  private environment(): NodeJS.ProcessEnv {
    const keep = ['PATH', 'PYTHONPATH', 'PYTHONHOME', 'HOME', 'TMPDIR', 'TEMP', 'TMP', 'SYSTEMROOT',
      'HF_HOME', 'TORCH_HOME', 'LANG', 'LC_ALL'];
    const env: NodeJS.ProcessEnv = {};
    for (const key of keep) if (process.env[key] !== undefined) env[key] = process.env[key];
    for (const [key, value] of Object.entries(process.env)) {
      if (key.startsWith('AI_SEGMENT_') && value !== undefined) env[key] = value;
    }
    env.PYTHONUNBUFFERED = '1';
    env.CUDA_VISIBLE_DEVICES = '';
    env.OMP_NUM_THREADS = process.env.AI_SEGMENT_THREADS?.trim() || '4';
    env.MKL_NUM_THREADS = env.OMP_NUM_THREADS;
    return env;
  }
}
