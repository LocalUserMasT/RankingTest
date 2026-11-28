import type { Me } from '@mekiki/shared';

const TOKEN_KEY = 'mekiki:token';

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

let sessionPromise: Promise<string> | null = null;

/** ゲストセッションを自動発行する（サインイン操作なし） */
export function ensureSession(): Promise<string> {
  const existing = localStorage.getItem(TOKEN_KEY);
  if (existing) return Promise.resolve(existing);
  if (!sessionPromise) {
    sessionPromise = fetch('/api/auth/guest', { method: 'POST' })
      .then(async (r) => {
        if (!r.ok) throw new ApiError(r.status, 'セッションを作成できませんでした');
        const data = (await r.json()) as { token: string; user: Me };
        localStorage.setItem(TOKEN_KEY, data.token);
        return data.token;
      })
      .finally(() => {
        sessionPromise = null;
      });
  }
  return sessionPromise;
}

export function getToken() {
  return localStorage.getItem(TOKEN_KEY);
}

async function request<T>(path: string, init: RequestInit, retry = true): Promise<T> {
  const token = await ensureSession();
  const res = await fetch(path, {
    ...init,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(init.headers ?? {}) },
  });
  if (res.status === 401 && retry) {
    // サーバー側でセッションが失われた場合（DB初期化など）は再発行して1回だけ再試行
    localStorage.removeItem(TOKEN_KEY);
    return request<T>(path, init, false);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, (data as any).error ?? `エラーが発生しました (${res.status})`);
  return data as T;
}

export const api = {
  get: <T>(path: string) => request<T>(path, { method: 'GET' }),
  post: <T>(path: string, body?: unknown) => request<T>(path, { method: 'POST', body: JSON.stringify(body ?? {}) }),
  patch: <T>(path: string, body?: unknown) => request<T>(path, { method: 'PATCH', body: JSON.stringify(body ?? {}) }),
};

export async function adminApi<T>(path: string, token: string, method = 'GET', body?: unknown): Promise<T> {
  const res = await fetch(`/api/admin${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Admin-Token': token },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, (data as any).error ?? `エラー (${res.status})`);
  return data as T;
}

export const inviteTokenKey = (roomId: string) => `mekiki:invite:${roomId}`;

export function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
