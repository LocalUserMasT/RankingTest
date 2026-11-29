import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { FRIEND_TIME_LIMITS, QUESTION_COUNTS, ROOM_LIMITS, type RoomSettings } from '@mekiki/shared';
import { api, errorMessage, inviteTokenKey } from '../lib/api';
import { useGame, useMe, useRoom } from '../lib/hooks';
import { CopyButton, Layout, QrCode, Spinner } from '../components/ui';
import { GamePlay } from '../components/GamePlay';
import { useCategories } from './Solo';

function SettingsForm({
  value,
  onChange,
  disabled,
}: {
  value: RoomSettings;
  onChange: (s: RoomSettings) => void;
  disabled?: boolean;
}) {
  const cats = useCategories();
  return (
    <div className="settings-grid">
      <label>
        ジャンル
        <select
          value={value.category ?? ''}
          disabled={disabled}
          onChange={(e) => onChange({ ...value, category: e.target.value || null })}
        >
          <option value="">全ジャンル</option>
          {cats?.categories.map((c) => (
            <option key={c.slug} value={c.slug} disabled={c.question_count === 0}>
              {c.name}（{c.question_count}問）
            </option>
          ))}
        </select>
      </label>
      <label>
        問題数
        <select value={value.count} disabled={disabled} onChange={(e) => onChange({ ...value, count: Number(e.target.value) })}>
          {QUESTION_COUNTS.map((n) => (
            <option key={n} value={n}>
              {n}問
            </option>
          ))}
        </select>
      </label>
      <label>
        制限時間
        <select
          value={value.time_limit_sec}
          disabled={disabled}
          onChange={(e) => onChange({ ...value, time_limit_sec: Number(e.target.value) })}
        >
          {FRIEND_TIME_LIMITS.map((n) => (
            <option key={n} value={n}>
              {n}秒
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}

export function FriendsEntry() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [settings, setSettings] = useState<RoomSettings>({ category: null, count: 10, time_limit_sec: 20 });
  const [code, setCode] = useState(params.get('code') ?? '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const create = async () => {
    setBusy(true);
    setError('');
    try {
      const r = await api.post<{ room_id: string; invite_token: string }>('/api/rooms', { settings });
      localStorage.setItem(inviteTokenKey(r.room_id), r.invite_token);
      navigate(`/lobby/${r.room_id}`);
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };

  const join = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const r = await api.post<{ room_id: string }>('/api/rooms/join', { code });
      navigate(`/lobby/${r.room_id}`);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <Layout>
      <div className="two-col">
        <section className="panel">
          <p className="eyebrow">ホストになる</p>
          <h1>ルームを作成</h1>
          <p className="muted">
            {ROOM_LIMITS.minPlayers}〜{ROOM_LIMITS.maxPlayers}人で対戦できます。作成後に招待URL・QRコードが表示されます。
          </p>
          <SettingsForm value={settings} onChange={setSettings} />
          <button className="btn primary large block" onClick={create} disabled={busy}>
            ルームを作成する
          </button>
        </section>
        <section className="panel">
          <p className="eyebrow">招待された人</p>
          <h1>ルームに参加</h1>
          <p className="muted">ホストから受け取った6桁のコードを入力してください。登録は不要です。</p>
          <form onSubmit={join} className="code-form">
            <input
              className="code-input"
              aria-label="ルームコード"
              placeholder="ABC123"
              value={code}
              maxLength={6}
              autoFocus={!!params.get('code')}
              onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))}
            />
            <button className="btn primary large block" disabled={busy || code.length !== 6}>
              参加する
            </button>
          </form>
        </section>
      </div>
      {error && <p className="error center">{error}</p>}
    </Layout>
  );
}

/** 招待URL `/room/:inviteToken`：開くだけでゲストとして参加し、待機画面へ */
export function RoomInvite() {
  const { inviteToken } = useParams();
  const navigate = useNavigate();
  const [error, setError] = useState('');
  const done = useRef(false);
  useEffect(() => {
    if (done.current || !inviteToken) return;
    done.current = true;
    api
      .post<{ room_id: string }>('/api/rooms/join', { invite_token: inviteToken })
      .then((r) => {
        localStorage.setItem(inviteTokenKey(r.room_id), inviteToken);
        navigate(`/lobby/${r.room_id}`, { replace: true });
      })
      .catch((e) => setError(errorMessage(e)));
  }, [inviteToken, navigate]);
  return (
    <Layout>
      <section className="panel narrow center">
        {error ? (
          <>
            <p className="error">{error}</p>
            <Link to="/friends" className="btn">
              コードで参加する
            </Link>
          </>
        ) : (
          <Spinner label="ルームに参加しています…" />
        )}
      </section>
    </Layout>
  );
}

export function Lobby() {
  const { roomId } = useParams();
  const navigate = useNavigate();
  const { room, error, refresh } = useRoom(roomId);
  const { me, rename } = useMe();
  const [nick, setNick] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (me) setNick(me.nickname);
  }, [me?.nickname]);

  // 対戦が始まったら全員を対戦画面へ
  useEffect(() => {
    if (room?.status === 'IN_GAME' && room.current_game_id && room.current_game_state !== 'FINISHED') {
      navigate(`/match/${room.current_game_id}`);
    }
  }, [room?.status, room?.current_game_id, room?.current_game_state, navigate]);

  if (error)
    return (
      <Layout>
        <section className="panel narrow">
          <p className="error">{error.message}</p>
          <Link to="/friends" className="btn">
            フレンド対戦に戻る
          </Link>
        </section>
      </Layout>
    );
  if (!room) return <Layout><Spinner /></Layout>;

  const token = localStorage.getItem(inviteTokenKey(room.room_id));
  const inviteUrl = token
    ? `${location.origin}/room/${token}`
    : `${location.origin}/friends?code=${room.join_code}`;
  const isLocalhost = ['localhost', '127.0.0.1'].includes(location.hostname);

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setMsg('');
    try {
      await fn();
      await refresh();
    } catch (e) {
      setMsg(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const finishedGame = room.status === 'IN_GAME' && room.current_game_state === 'FINISHED';

  return (
    <Layout>
      <div className="lobby">
        <section className="panel invite">
          <p className="eyebrow">ルームコード</p>
          <p className="room-code" aria-label={`ルームコード ${room.join_code.split('').join(' ')}`}>
            {room.join_code}
          </p>
          <QrCode value={inviteUrl} />
          <div className="url-row">
            <input readOnly value={inviteUrl} aria-label="招待URL" onFocus={(e) => e.target.select()} />
            <CopyButton text={inviteUrl} />
          </div>
          {typeof navigator.share === 'function' && (
            <button
              className="btn ghost small"
              onClick={() => navigator.share({ title: 'MEKIKI フレンド対戦', text: '目利き対戦しよう！', url: inviteUrl }).catch(() => {})}
            >
              共有する
            </button>
          )}
          {isLocalhost && (
            <p className="muted small">
              ※ localhost のURLは他の端末から開けません。スマホで参加する場合は、PCのLAN内IPアドレス（例: http://192.168.x.x:5173）でこのページを開き直してください。
            </p>
          )}
        </section>

        <section className="panel">
          <p className="eyebrow">待機中</p>
          <h1>参加者 {room.members.length}/{ROOM_LIMITS.maxPlayers}</h1>
          <ul className="members">
            {room.members.map((m) => (
              <li key={m.user_id} className={m.is_me ? 'me' : ''}>
                {m.is_host && <span className="host-mark" title="ホスト">★</span>}
                {m.nickname}
                {m.is_me && <small>（あなた）</small>}
              </li>
            ))}
          </ul>

          <form
            className="nick-form"
            onSubmit={(e) => {
              e.preventDefault();
              act(() => rename(nick));
            }}
          >
            <label>
              ニックネーム
              <input value={nick} maxLength={16} onChange={(e) => setNick(e.target.value)} />
            </label>
            <button className="btn ghost small" disabled={busy || !nick.trim() || nick === me?.nickname}>
              変更
            </button>
          </form>

          <h2>設定</h2>
          <SettingsForm
            value={room.settings}
            disabled={!room.is_host || room.status !== 'WAITING' || busy}
            onChange={(s) => act(() => api.patch(`/api/rooms/${room.room_id}/settings`, { settings: s }))}
          />

          {msg && <p className="error">{msg}</p>}

          {finishedGame ? (
            <div className="actions">
              <Link className="btn" to={`/result/${room.current_game_id}`}>
                前回の結果を見る
              </Link>
              {room.is_host ? (
                <button className="btn primary" disabled={busy} onClick={() => act(() => api.post(`/api/rooms/${room.room_id}/rematch`))}>
                  再戦の準備をする
                </button>
              ) : (
                <p className="waiting">ホストが再戦を準備するのを待っています</p>
              )}
            </div>
          ) : room.is_host ? (
            <button
              className="btn primary large block"
              disabled={busy || room.members.length < ROOM_LIMITS.minPlayers}
              onClick={() => act(() => api.post(`/api/rooms/${room.room_id}/start`))}
            >
              {room.members.length < ROOM_LIMITS.minPlayers ? `あと${ROOM_LIMITS.minPlayers - room.members.length}人で開始できます` : 'ゲーム開始'}
            </button>
          ) : (
            <p className="waiting">ホストの開始を待っています…</p>
          )}

          <button
            className="link-btn"
            onClick={() =>
              act(async () => {
                await api.post(`/api/rooms/${room.room_id}/leave`);
                navigate('/friends');
              })
            }
          >
            ルームから退出する
          </button>
        </section>
      </div>
    </Layout>
  );
}

export function Match() {
  const { matchId } = useParams();
  const { view, error, refresh } = useGame(matchId);
  return (
    <Layout wide>
      {error && !view && (
        <div className="panel narrow">
          <p className="error">{error.status === 403 ? 'この対戦には参加していません。' : error.message}</p>
          <div className="row">
            <Link to="/friends" className="btn">
              フレンド対戦へ
            </Link>
            <Link to="/ranked" className="btn ghost">
              ランクマッチへ
            </Link>
          </div>
        </div>
      )}
      {!view && !error && <Spinner />}
      {view && <GamePlay view={view} refresh={refresh} />}
    </Layout>
  );
}
