import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { RANKED, RANK_TIERS, type LeaderboardEntry, type QueueView } from '@mekiki/shared';
import { api, errorMessage } from '../lib/api';
import { useMe } from '../lib/hooks';
import { useChannel } from '../lib/realtime';
import { Layout, Spinner } from '../components/ui';
import { MemberGate } from './Account';

export function Ranked() {
  return (
    <Layout>
      <MemberGate feature="ランクマッチ">
        <RankedLobby />
      </MemberGate>
    </Layout>
  );
}

function RankedLobby() {
  const navigate = useNavigate();
  const { me } = useMe();
  const [q, setQ] = useState<QueueView | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const waitingRef = useRef(false);

  const refresh = useCallback(async () => {
    try {
      const v = await api.get<QueueView>('/api/ranked/queue');
      setQ(v);
      setError('');
    } catch (e) {
      setError(errorMessage(e));
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  // 待機中は定期的に状態を取得する（サーバーはこれを在席確認にも使う）
  useEffect(() => {
    waitingRef.current = q?.status === 'WAITING';
    if (q?.status !== 'WAITING') return;
    const t = window.setInterval(refresh, 2000);
    return () => window.clearInterval(t);
  }, [q?.status, refresh]);

  // マッチ成立の通知
  useChannel(me ? `user:${me.id}` : null, () => refresh(), 2000);

  useEffect(() => {
    if (q?.status === 'MATCHED' && q.game_id) navigate(`/match/${q.game_id}`);
  }, [q?.status, q?.game_id, navigate]);

  // 画面を離れたら待機を取り消す
  useEffect(
    () => () => {
      if (waitingRef.current) api.del('/api/ranked/queue').catch(() => {});
    },
    [],
  );

  const start = async () => {
    setBusy(true);
    try {
      setQ(await api.post<QueueView>('/api/ranked/queue'));
      setError('');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const cancel = async () => {
    setBusy(true);
    try {
      setQ(await api.del<QueueView>('/api/ranked/queue'));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  if (!q && !error) return <Spinner />;
  const r = q?.rating;

  return (
    <>
      <section className="panel narrow center">
        <p className="eyebrow">ランクマッチ</p>
        {r && (
          <div className="rating-card">
            <span className="tier">{r.tier}</span>
            <strong className="rating-num">{r.rating}</strong>
            <span className="muted">
              {r.wins}勝 {r.losses}敗 {r.draws}分
            </span>
          </div>
        )}

        {q?.status === 'WAITING' ? (
          <div className="queue-box" aria-live="polite">
            <span className="spinner" aria-hidden />
            <p className="preparing-text">対戦相手を探しています…</p>
            <p className="muted">
              待機 {q.waited_sec}秒 ・ 検索範囲 ±{q.range} ・ 待機中 {q.waiting_players}人
            </p>
            {q.waited_sec >= 60 && (
              <p className="notice small">
                相手が見つかりにくい時間帯です。<Link to="/solo">ソロで練習</Link>しながら待つこともできます（画面を離れると待機は取り消されます）。
              </p>
            )}
            <button className="btn" onClick={cancel} disabled={busy}>
              キャンセル
            </button>
          </div>
        ) : (
          <>
            <p>レートの近い相手と1対1。全ジャンルから{RANKED.questionCount}問・1問{RANKED.timeLimitSec}秒で、累積ペナルティ点の少ない方が勝ちです。</p>
            <button className="btn primary large" onClick={start} disabled={busy}>
              {busy ? '準備中…' : 'マッチング開始'}
            </button>
          </>
        )}
        {error && <p className="error">{error}</p>}
      </section>

      <section className="panel narrow">
        <h2>ルール</h2>
        <ul className="bullets">
          <li>マッチング後、双方の準備が完了すると開始します。{RANKED.readyTimeoutSec}秒以内に相手の準備が終わらない場合は無効試合になり、自動で再検索します。</li>
          <li>勝ち・負け・引き分け（同点）の結果だけでレートが変動します（Elo方式・K={RANKED.kFactor}）。大外れでレートが直接減ることはありません。</li>
          <li>回答の速さは勝敗に影響しません。対戦途中で退出すると負けになります。</li>
          <li>出題されるのは競技用に承認された問題のみで、自分が作った問題は出題されません。</li>
        </ul>
        <table className="ranking compact">
          <thead>
            <tr>
              <th>ランク</th>
              <th>レート</th>
            </tr>
          </thead>
          <tbody>
            {RANK_TIERS.map((t, i) => (
              <tr key={t.name} className={r?.tier === t.name ? 'me' : ''}>
                <td>{t.name}</td>
                <td>{i === RANK_TIERS.length - 1 ? `${RANK_TIERS[i - 1].min}未満` : i === 0 ? `${t.min}以上` : `${t.min}〜${RANK_TIERS[i - 1].min - 1}`}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <Link to="/ranking">ランキングを見る</Link>
      </section>
    </>
  );
}

export function Ranking() {
  const [data, setData] = useState<{ entries: LeaderboardEntry[]; me: LeaderboardEntry | null } | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api
      .get<{ entries: LeaderboardEntry[]; me: LeaderboardEntry | null }>('/api/leaderboard')
      .then(setData)
      .catch((e) => setError(errorMessage(e)));
  }, []);
  return (
    <Layout>
      <section className="panel">
        <p className="eyebrow">ランキング</p>
        <h1>競技レート上位</h1>
        {error && <p className="error">{error}</p>}
        {!data && !error && <Spinner />}
        {data?.entries.length === 0 && <p className="muted">まだランクマッチの対戦記録がありません。</p>}
        {data && data.entries.length > 0 && (
          <table className="ranking">
            <thead>
              <tr>
                <th>順位</th>
                <th>プレイヤー</th>
                <th>ランク</th>
                <th>レート</th>
                <th>戦績</th>
              </tr>
            </thead>
            <tbody>
              {data.entries.map((e) => (
                <tr key={e.user_id} className={e.is_me ? 'me' : ''}>
                  <td>{e.rank}</td>
                  <td>{e.nickname}</td>
                  <td>{e.tier}</td>
                  <td>{e.rating}</td>
                  <td>
                    {e.wins}勝{e.losses}敗{e.draws}分
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {data?.me && !data.entries.some((e) => e.is_me) && (
          <p>
            あなたの順位：<strong>{data.me.rank}</strong>位（{data.me.rating}）
          </p>
        )}
        <p className="muted small">正式アカウントでランクマッチを1戦以上行ったプレイヤーが対象です。同じレートは同順位です。</p>
      </section>
    </Layout>
  );
}
