import { useCallback, useEffect, useRef, useState } from 'react';
import type { GameView, Me, RoomView } from '@mekiki/shared';
import { api, ApiError, AUTH_EVENT } from './api';
import { useChannel } from './realtime';

/** サーバー時刻とのずれ（ms）。カウントダウンはサーバーの締切時刻を表示するだけ。 */
let clockOffset = 0;
export const serverNow = () => Date.now() + clockOffset;

export function useGame(gameId: string | undefined) {
  const [view, setView] = useState<GameView | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const latest = useRef(0);
  const inflight = useRef(false);
  const again = useRef(false);

  const refresh = useCallback(async () => {
    if (!gameId) return;
    if (inflight.current) {
      again.current = true;
      return;
    }
    inflight.current = true;
    try {
      const t0 = Date.now();
      const v = await api.get<GameView>(`/api/games/${gameId}`);
      const rtt = Date.now() - t0;
      clockOffset = new Date(v.server_now).getTime() + rtt / 2 - Date.now();
      // 古い状態を適用しない（state_version 比較）
      if (v.state_version >= latest.current) {
        latest.current = v.state_version;
        setView(v);
      }
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e : new ApiError(0, String(e)));
    } finally {
      inflight.current = false;
      if (again.current) {
        again.current = false;
        refresh();
      }
    }
  }, [gameId]);

  useEffect(() => {
    latest.current = 0;
    setView(null);
    refresh();
  }, [refresh]);

  useChannel(gameId ? `game:${gameId}` : null, () => refresh());

  // 通知を取りこぼしてもフェーズ締切の直後に再取得して進行に追従する
  useEffect(() => {
    if (!view?.phase_deadline_at) return;
    const ms = new Date(view.phase_deadline_at).getTime() - serverNow() + 300;
    const t = window.setTimeout(refresh, Math.max(200, ms));
    return () => window.clearTimeout(t);
  }, [view?.phase_deadline_at, view?.state_version, refresh]);

  return { view, error, refresh };
}

export function useRoom(roomId: string | undefined) {
  const [room, setRoom] = useState<RoomView | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const refresh = useCallback(async () => {
    if (!roomId) return;
    try {
      setRoom(await api.get<RoomView>(`/api/rooms/${roomId}`));
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e : new ApiError(0, String(e)));
    }
  }, [roomId]);
  useEffect(() => {
    refresh();
  }, [refresh]);
  useChannel(roomId ? `room:${roomId}` : null, () => refresh());
  return { room, error, refresh, setRoom };
}

export function useCountdown(deadlineIso: string | null | undefined): number | null {
  const [left, setLeft] = useState<number | null>(null);
  useEffect(() => {
    if (!deadlineIso) {
      setLeft(null);
      return;
    }
    const deadline = new Date(deadlineIso).getTime();
    const tick = () => setLeft(Math.max(0, deadline - serverNow()));
    tick();
    const t = window.setInterval(tick, 100);
    return () => window.clearInterval(t);
  }, [deadlineIso]);
  return left;
}

let meCache: Me | null = null;
export function useMe() {
  const [me, setMe] = useState<Me | null>(meCache);
  const reload = useCallback(() => {
    api
      .get<Me>('/api/me')
      .then((m) => {
        meCache = m;
        setMe(m);
      })
      .catch(() => {});
  }, []);
  useEffect(() => {
    reload();
    // ログイン・ログアウト時に再取得
    window.addEventListener(AUTH_EVENT, reload);
    return () => window.removeEventListener(AUTH_EVENT, reload);
  }, [reload]);
  const rename = async (nickname: string) => {
    const m = await api.patch<Me>('/api/me', { nickname });
    meCache = m;
    setMe(m);
    return m;
  };
  return { me, rename, reload };
}
