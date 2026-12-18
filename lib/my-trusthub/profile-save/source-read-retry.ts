import { RuntimeError } from './runtime.ts';

/** Move said this continuation read is busy. It is not a parent commit. */
export class SourceBusyError extends Error {
  readonly code = 'busy' as const;
  constructor() { super('busy'); this.name = 'SourceBusyError'; }
}

/** Three reads total. Waits apply before the second and third read. */
export const BUSY_READ_ATTEMPTS = 3;
export const BUSY_READ_BACKOFF_MS = [300, 600, 1200] as const;

/**
 * Retry only a busy continuation read. A non-busy failure is returned at once.
 * The caller must not use this around a commit or an acknowledgement.
 * Sleep stops once `deadline` (the continuation's maximum remaining life) is reached.
 */
export async function retryBusyRead<T>(read: () => Promise<T>, options: {
  sleep: (ms: number) => Promise<void>;
  jitter: (attempt: number) => number;
  now: () => number;
  deadline: number;
}): Promise<T> {
  let last: unknown;
  for (let attempt = 0; attempt < BUSY_READ_ATTEMPTS; attempt++) {
    if (attempt > 0) {
      const wait = BUSY_READ_BACKOFF_MS[attempt - 1] + Math.min(100, Math.max(0, options.jitter(attempt) || 0));
      if (options.now() >= options.deadline || options.now() + wait > options.deadline) break;
      await options.sleep(wait);
      if (options.now() > options.deadline) break;
    } else if (options.now() > options.deadline) break;
    try {
      return await read();
    } catch (error) {
      last = error;
      if (!(error instanceof SourceBusyError)) throw error;
    }
  }
  if (last instanceof Error) throw last;
  throw new SourceBusyError();
}

const ACTIONS = new Set(['source', 'confirmation', 'acknowledge']);

/** One closed line. The request id is a platform id, never a continuation, address, or body. */
export function profileSaveDiagnostic(request: Request, action: string, error: unknown): void {
  const header = request.headers.get('x-vercel-id') ?? '';
  const requestId = /^[A-Za-z0-9_-]{8,80}$/.test(header) ? header : 'none';
  const safeAction = ACTIONS.has(action) ? action : 'other';
  const code = error instanceof SourceBusyError ? 'busy'
    : error instanceof RuntimeError && /^[a-z0-9_]{1,32}$/.test(error.code) ? error.code
    : 'unknown';
  console.warn(JSON.stringify({ event: 'my_trusthub_v23_profile_save_unavailable', requestId, action: safeAction, code }));
}
