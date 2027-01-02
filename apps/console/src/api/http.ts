export interface ApiEnvelope<T> {
  code: number;
  message: string;
  data: T;
  timestamp: number;
  requestId?: string;
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

type UnauthorizedHandler = () => void | Promise<void>;
let unauthorizedHandler: UnauthorizedHandler | null = null;
let handlingUnauthorized = false;

export function registerUnauthorizedHandler(handler: UnauthorizedHandler) {
  unauthorizedHandler = handler;
}

function triggerUnauthorized() {
  if (!unauthorizedHandler || handlingUnauthorized) return;
  handlingUnauthorized = true;
  Promise.resolve(unauthorizedHandler()).finally(() => {
    setTimeout(() => {
      handlingUnauthorized = false;
    }, 1500);
  });
}

export async function apiRequest<T>(
  path: string,
  init?: { method?: string; body?: unknown; skipUnauthorizedHandler?: boolean },
): Promise<T> {
  const isFormData = typeof FormData !== 'undefined' && init?.body instanceof FormData;
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (init?.body !== undefined && !isFormData) {
    headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(path, {
    method: init?.method ?? 'GET',
    credentials: 'include',
    headers,
    body:
      init?.body === undefined
        ? undefined
        : isFormData
          ? (init.body as FormData)
          : JSON.stringify(init.body),
  });

  if (res.status === 401) {
    if (!init?.skipUnauthorizedHandler) {
      triggerUnauthorized();
    }
    throw new ApiError(401, '未登录或会话已失效（401）');
  }

  const text = await res.text();
  let parsed: unknown;
  try {
    parsed = text ? JSON.parse(text) : undefined;
  } catch {
    parsed = text;
  }

  if (!res.ok) {
    const msg =
      typeof parsed === 'object' && parsed && 'message' in parsed
        ? String((parsed as { message: unknown }).message)
        : `请求失败 (${res.status})`;
    throw new ApiError(res.status, msg);
  }

  if (
    typeof parsed === 'object' &&
    parsed !== null &&
    'code' in parsed &&
    'data' in parsed &&
    'timestamp' in parsed
  ) {
    return (parsed as ApiEnvelope<T>).data;
  }

  return parsed as T;
}

export async function apiDownloadBlob(
  path: string,
  init?: { skipUnauthorizedHandler?: boolean },
): Promise<{ blob: Blob; filename?: string }> {
  const res = await fetch(path, {
    method: 'GET',
    credentials: 'include',
  });

  if (res.status === 401) {
    if (!init?.skipUnauthorizedHandler) {
      triggerUnauthorized();
    }
    throw new ApiError(401, '未登录或会话已失效（401）');
  }

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    let msg = `请求失败 (${res.status})`;
    if (text) {
      try {
        const parsed = JSON.parse(text) as { message?: unknown; error?: unknown };
        if (parsed.message) msg = String(parsed.message);
        else if (parsed.error) msg = String(parsed.error);
      } catch {
        msg = text.slice(0, 300);
      }
    }
    throw new ApiError(res.status, msg);
  }

  const disposition = res.headers.get('content-disposition') ?? '';
  const filenameMatch = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(disposition);
  const filename = filenameMatch?.[1] ? decodeURIComponent(filenameMatch[1]) : undefined;
  return { blob: await res.blob(), filename };
}

export interface AgUiEvent {
  type: string;
  [key: string]: unknown;
}

export async function streamAgUiChat(
  payload: Record<string, unknown>,
  onEvent: (event: AgUiEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch('/api/platform/chat/stream', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify(payload),
    signal,
  });

  if (res.status === 401) {
    triggerUnauthorized();
    throw new ApiError(401, '会话已过期（401），正在退出登录');
  }

  if (!res.ok || !res.body) {
    const text = await res.text().catch(() => '');
    throw new ApiError(res.status, text || `SSE 连接失败 (${res.status})`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  const flushLines = (rawLines: string[]) => {
    for (const line of rawLines) {
      const trimmed = line.trim();
      if (!trimmed || !trimmed.startsWith('data:')) continue;
      const dataStr = trimmed.slice(5).trim();
      if (!dataStr || dataStr === '[DONE]') continue;
      try {
        onEvent(JSON.parse(dataStr) as AgUiEvent);
      } catch {
        // 忽略非 JSON 心跳帧
      }
    }
  };

  while (true) {
    // oxlint-disable-next-line no-await-in-loop
    const { done, value } = await reader.read();
    if (done) {
      buffer += decoder.decode();
      if (buffer.trim()) {
        flushLines(buffer.split(/\r?\n/));
      }
      break;
    }
    buffer += decoder.decode(value, { stream: true });

    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';
    flushLines(lines);
  }
}
