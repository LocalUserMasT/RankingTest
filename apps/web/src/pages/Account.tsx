import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import type { RankedHistoryEntry } from '@mekiki/shared';
import { api, errorMessage, signIn, signOut } from '../lib/api';
import { useMe } from '../lib/hooks';
import { Layout, Spinner } from '../components/ui';

/** 正式ログインが必要な画面の入口。ゲストにはログイン・登録への導線を出す。 */
export function MemberGate({ feature, children }: { feature: string; children: ReactNode }) {
  const { me } = useMe();
  const location = useLocation();
  if (!me) return <Spinner />;
  if (me.kind === 'member') return <>{children}</>;
  const next = encodeURIComponent(location.pathname + location.search);
  return (
    <section className="panel narrow">
      <p className="eyebrow">{feature}</p>
      <h1>正式ログインが必要です</h1>
      <p>{feature}は公平性と不正防止のため、正式アカウントでのみ利用できます。ゲストのまま登録すると、これまでのニックネームとソロ・フレンド対戦の履歴を引き継げます。</p>
      <div className="row">
        <Link to={`/login?mode=register&next=${next}`} className="btn primary">
          新規登録
        </Link>
        <Link to={`/login?next=${next}`} className="btn">
          ログイン
        </Link>
      </div>
    </section>
  );
}

export function Login() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { me } = useMe();
  const [mode, setMode] = useState<'login' | 'register'>(params.get('mode') === 'register' ? 'register' : 'login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [nickname, setNickname] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const raw = params.get('next') ?? '/profile';
  // オープンリダイレクト防止：同一サイト内のパスのみ
  const next = raw.startsWith('/') && !raw.startsWith('//') ? raw : '/profile';

  useEffect(() => {
    if (me?.kind === 'guest' && !nickname) setNickname(me.nickname);
  }, [me, nickname]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      if (mode === 'login') await signIn('/api/auth/login', { username, password });
      else await signIn('/api/auth/register', { username, password, nickname });
      navigate(next, { replace: true });
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  if (me?.kind === 'member') {
    return (
      <Layout>
        <section className="panel narrow">
          <h1>ログイン済みです</h1>
          <p>
            {me.nickname}（@{me.username}）としてログインしています。
          </p>
          <Link to="/profile" className="btn primary">
            マイページへ
          </Link>
        </section>
      </Layout>
    );
  }

  return (
    <Layout>
      <section className="panel narrow">
        <div className="tabs" role="tablist">
          <button role="tab" aria-selected={mode === 'login'} className={mode === 'login' ? 'on' : ''} onClick={() => setMode('login')}>
            ログイン
          </button>
          <button role="tab" aria-selected={mode === 'register'} className={mode === 'register' ? 'on' : ''} onClick={() => setMode('register')}>
            新規登録
          </button>
        </div>
        <h1>{mode === 'login' ? 'ログイン' : '正式アカウントを作成'}</h1>
        {mode === 'register' && (
          <p className="muted small">
            ランクマッチ・ランキング・作問には正式アカウントが必要です。今のゲストのまま登録すると、ソロ・フレンド対戦の履歴を引き継ぎます。
          </p>
        )}
        <form className="form" onSubmit={submit}>
          <label>
            ユーザー名
            <input
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              required
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              maxLength={20}
              pattern={mode === 'register' ? '[A-Za-z0-9_.\\-]{3,20}' : undefined}
              title="半角英数字と _ . - の3〜20文字"
            />
            {mode === 'register' && <small className="muted">ログインに使います。半角英数字と _ . - の3〜20文字（大文字小文字は区別しません）</small>}
          </label>
          <label>
            パスワード
            <input
              type="password"
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              required
              minLength={mode === 'register' ? 8 : undefined}
              maxLength={128}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            {mode === 'register' && <small className="muted">8文字以上・英字と数字を含める</small>}
          </label>
          {mode === 'register' && (
            <label>
              ニックネーム
              <input value={nickname} maxLength={16} onChange={(e) => setNickname(e.target.value)} placeholder="対戦やランキングで表示される名前（1〜16文字）" />
            </label>
          )}
          {error && <p className="error">{error}</p>}
          <button className="btn primary large block" disabled={busy}>
            {busy ? '送信中…' : mode === 'login' ? 'ログイン' : '登録してはじめる'}
          </button>
        </form>
        <p className="muted small">パスワードは安全な方式（scrypt）でハッシュ化して保存します。パスワードを忘れた場合の再設定機能はまだありません。</p>
      </section>
    </Layout>
  );
}

const OUTCOME = { win: '勝ち', loss: '負け', draw: '引き分け' } as const;

export function Profile() {
  const { me, rename, reload } = useMe();
  const navigate = useNavigate();
  const [history, setHistory] = useState<RankedHistoryEntry[] | null>(null);
  const [nick, setNick] = useState('');
  const [msg, setMsg] = useState('');
  const [pw, setPw] = useState({ current: '', next: '' });
  const [pwMsg, setPwMsg] = useState('');

  useEffect(() => {
    if (me?.kind !== 'member') return;
    setNick(me.nickname);
    api.get<{ history: RankedHistoryEntry[] }>('/api/ranked/history').then((r) => setHistory(r.history)).catch(() => setHistory([]));
  }, [me?.kind, me?.nickname]);

  return (
    <Layout>
      <MemberGate feature="マイページ">
        {me && me.kind === 'member' && (
          <>
            <section className="panel">
              <p className="eyebrow">マイページ</p>
              <h1>{me.nickname}</h1>
              <p className="muted">@{me.username}</p>
              {me.rating && (
                <div className="rating-card">
                  <span className="tier">{me.rating.tier}</span>
                  <strong className="rating-num">{me.rating.rating}</strong>
                  <span className="muted">
                    {me.rating.wins}勝 {me.rating.losses}敗 {me.rating.draws}分（{me.rating.match_count}戦）
                  </span>
                </div>
              )}
              <div className="row">
                <Link to="/ranked" className="btn primary">
                  ランクマッチ
                </Link>
                <Link to="/my/questions" className="btn">
                  作成した問題
                </Link>
                <Link to="/ranking" className="btn ghost">
                  ランキング
                </Link>
              </div>
            </section>

            <section className="panel">
              <h2>ランクマッチ履歴</h2>
              {!history && <Spinner />}
              {history?.length === 0 && <p className="muted">まだ対戦していません。</p>}
              {history && history.length > 0 && (
                <table className="ranking">
                  <thead>
                    <tr>
                      <th>日時</th>
                      <th>相手</th>
                      <th>結果</th>
                      <th>レート</th>
                    </tr>
                  </thead>
                  <tbody>
                    {history.map((h) => (
                      <tr key={h.game_id}>
                        <td>
                          <Link to={`/result/${h.game_id}`}>{h.finished_at ? new Date(h.finished_at).toLocaleString('ja-JP') : '—'}</Link>
                        </td>
                        <td>{h.opponent}</td>
                        <td>{OUTCOME[h.outcome]}</td>
                        <td>
                          {h.after}（<span className={h.delta >= 0 ? 'plus' : 'minus'}>{h.delta >= 0 ? `+${h.delta}` : h.delta}</span>）
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>

            <section className="panel">
              <h2>アカウント設定</h2>
              <form
                className="form inline"
                onSubmit={async (e) => {
                  e.preventDefault();
                  try {
                    await rename(nick);
                    setMsg('ニックネームを変更しました');
                  } catch (err) {
                    setMsg(errorMessage(err));
                  }
                }}
              >
                <label>
                  ニックネーム
                  <input value={nick} maxLength={16} onChange={(e) => setNick(e.target.value)} />
                </label>
                <button className="btn">変更</button>
              </form>
              {msg && <p className="muted small">{msg}</p>}

              <form
                className="form"
                onSubmit={async (e) => {
                  e.preventDefault();
                  try {
                    await api.post('/api/auth/password', { current_password: pw.current, new_password: pw.next });
                    setPw({ current: '', next: '' });
                    setPwMsg('パスワードを変更しました（他の端末はログアウトされます）');
                  } catch (err) {
                    setPwMsg(errorMessage(err));
                  }
                }}
              >
                <h3>パスワード変更</h3>
                <label>
                  現在のパスワード
                  <input type="password" autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} />
                </label>
                <label>
                  新しいパスワード
                  <input type="password" autoComplete="new-password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} />
                </label>
                <button className="btn" disabled={!pw.current || !pw.next}>
                  変更する
                </button>
                {pwMsg && <p className="muted small">{pwMsg}</p>}
              </form>

              <button
                className="btn ghost"
                onClick={async () => {
                  await signOut();
                  reload();
                  navigate('/');
                }}
              >
                ログアウト
              </button>
            </section>
          </>
        )}
      </MemberGate>
    </Layout>
  );
}
