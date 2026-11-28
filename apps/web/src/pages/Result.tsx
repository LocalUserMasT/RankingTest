import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { GameResult } from '@mekiki/shared';
import { api, errorMessage } from '../lib/api';
import { useRoom } from '../lib/hooks';
import { GradeLadder, Layout, Spinner } from '../components/ui';

const CLASS_LABEL = { correct: '正解', wrong: '不正解', severe: '大外れ', timeout: '時間切れ' } as const;

export default function Result() {
  const { gameId } = useParams();
  const navigate = useNavigate();
  const [result, setResult] = useState<GameResult | null>(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState<number | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    api
      .get<GameResult>(`/api/games/${gameId}/result`)
      .then(setResult)
      .catch((e) => setError(errorMessage(e)));
  }, [gameId]);

  const { room } = useRoom(result?.room_id ?? undefined);
  // ホストが再戦を準備したら待機画面へ
  useEffect(() => {
    if (room && room.status === 'WAITING') navigate(`/lobby/${room.room_id}`);
  }, [room?.status, room?.room_id, navigate]);

  if (error)
    return (
      <Layout>
        <section className="panel narrow">
          <p className="error">{error}</p>
          <Link to="/" className="btn">
            トップへ
          </Link>
        </section>
      </Layout>
    );
  if (!result) return <Layout><Spinner /></Layout>;

  const me = result.players.find((p) => p.is_me)!;
  const total = result.rounds.length;
  const shareText = `MEKIKIで目利き診断：格付け「${me.grade}」（${total}問中${me.correct_count}問正解・ペナルティ${me.penalty_total}点）${result.mode === 'friend' ? ` ${me.rank}位/${result.players.length}人` : ''} #MEKIKI`;
  const shareUrl = location.origin;

  const share = async () => {
    if (typeof navigator.share === 'function') {
      await navigator.share({ title: 'MEKIKI', text: shareText, url: shareUrl }).catch(() => {});
    } else {
      await navigator.clipboard?.writeText(`${shareText} ${shareUrl}`);
      setCopied(true);
    }
  };

  const rematch = async () => {
    try {
      await api.post(`/api/rooms/${result.room_id}/rematch`);
      navigate(`/lobby/${result.room_id}`);
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  return (
    <Layout>
      <section className="result-hero">
        <p className="eyebrow">{result.mode === 'friend' ? 'フレンド対戦 結果' : 'ソロモード 結果'}</p>
        <p className="muted">あなたの格付けは</p>
        <p className="final-grade">{me.grade}</p>
        <p className="stats">
          <span>
            正解 <strong>{me.correct_count}</strong> / {total}
          </span>
          <span>
            ペナルティ <strong>{me.penalty_total}</strong> 点
          </span>
          {result.mode === 'friend' && (
            <span>
              順位 <strong>{me.rank}</strong> 位
            </span>
          )}
        </p>
        <GradeLadder current={me.grade} />
        <div className="actions row">
          <button className="btn" onClick={share}>
            {copied ? '結果をコピーしました' : '結果を共有'}
          </button>
          <a
            className="btn ghost"
            href={`https://twitter.com/intent/tweet?text=${encodeURIComponent(shareText)}&url=${encodeURIComponent(shareUrl)}`}
            target="_blank"
            rel="noreferrer"
          >
            Xでポスト
          </a>
          {result.mode === 'solo' ? (
            <Link className="btn primary" to="/solo">
              もう一度遊ぶ
            </Link>
          ) : room?.is_host ? (
            <button className="btn primary" onClick={rematch}>
              同じルームで再戦
            </button>
          ) : (
            <Link className="btn primary" to={`/lobby/${result.room_id}`}>
              ルームに戻る
            </Link>
          )}
        </div>
      </section>

      {result.mode === 'friend' && (
        <section className="panel">
          <h2>最終順位</h2>
          <table className="ranking">
            <thead>
              <tr>
                <th>順位</th>
                <th>プレイヤー</th>
                <th>格付け</th>
                <th>正解</th>
                <th>ペナルティ</th>
              </tr>
            </thead>
            <tbody>
              {result.players.map((p) => (
                <tr key={p.user_id} className={p.is_me ? 'me' : ''}>
                  <td>{p.rank}</td>
                  <td>
                    {p.nickname}
                    {p.status === 'left' && <small className="muted">（途中退出）</small>}
                  </td>
                  <td>{p.grade}</td>
                  <td>{p.correct_count}</td>
                  <td>{p.penalty_total}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="muted small">累積ペナルティ点の少ない順。同点は同順位です。</p>
        </section>
      )}

      <section className="panel">
        <h2>ふりかえり</h2>
        <ol className="review">
          {result.rounds.map((r, i) => (
            <li key={r.round_index} className={r.my_answer_class}>
              <button className="review-head" onClick={() => setOpen(open === i ? null : i)} aria-expanded={open === i}>
                <span className="review-no">Q{r.round_index + 1}</span>
                <span className="review-q">{r.question_text}</span>
                <span className={`pill ${r.my_answer_class}`}>{CLASS_LABEL[r.my_answer_class]}</span>
              </button>
              {open === i && (
                <div className="review-body">
                  <div className="review-options">
                    {r.reveal.options.map((o) => (
                      <div key={o.id} className={`review-option ${o.role} ${r.my_selected_option_id === o.id ? 'mine' : ''}`}>
                        <img src={o.image_url} alt="" />
                        <div>
                          <p className="entity">{o.entity_name}</p>
                          <p className="value">{o.value_display}</p>
                          <p className="small">
                            {o.role === 'correct' ? '正解' : o.role === 'severe' ? '大外れ +2' : '不正解 +1'}
                            {r.my_selected_option_id === o.id && ' ・ あなたの回答'}
                          </p>
                          {o.source_url && (
                            <a href={o.source_url} target="_blank" rel="noreferrer" className="small">
                              情報源
                            </a>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                  <p>{r.reveal.explanation}</p>
                </div>
              )}
            </li>
          ))}
        </ol>
      </section>
    </Layout>
  );
}
