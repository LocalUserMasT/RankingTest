import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { gradeFromPenalty, type AnswerClass, type GameView, type RevealOption } from '@mekiki/shared';
import { api, errorMessage } from '../lib/api';
import { useCountdown } from '../lib/hooks';
import { CreditsModal, Modal, Spinner } from './ui';

const LABELS = ['A', 'B', 'C'];
const ROLE_LABEL = { correct: '正解', wrong: '不正解', severe: '大外れ' } as const;
const RESULT_TEXT: Record<AnswerClass, { title: string; sub: string }> = {
  correct: { title: '正解', sub: 'ペナルティなし' },
  wrong: { title: '不正解', sub: 'ペナルティ +1' },
  severe: { title: '大外れ', sub: 'ペナルティ +2 ・ 格付け2段階ダウン' },
  timeout: { title: '時間切れ', sub: 'ペナルティ +1' },
};

export function GamePlay({ view, refresh }: { view: GameView; refresh: () => Promise<void> }) {
  const navigate = useNavigate();
  const [selected, setSelected] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [credits, setCredits] = useState(false);
  const [zoom, setZoom] = useState<string | null>(null);

  const round = view.current;
  const me = view.players.find((p) => p.is_me)!;
  const answered = !!round?.my_answer;
  const countdown = useCountdown(view.state === 'QUESTION_OPEN' ? round?.deadline_at : view.phase_deadline_at);

  useEffect(() => {
    setSelected(null);
    setError('');
  }, [round?.round_id]);

  useEffect(() => {
    if (view.state === 'FINISHED') navigate(`/result/${view.game_id}`, { replace: true });
  }, [view.state, view.game_id, navigate]);

  // ランクマッチ：対戦画面を開いた時点で準備完了を通知する（設計書 6.2 手順5）
  const isMulti = view.mode !== 'solo';
  const meReady = me?.ready;
  useEffect(() => {
    if (view.state === 'MATCHED' && !meReady) {
      api.post(`/api/games/${view.game_id}/ready`).then(refresh).catch((e) => setError(errorMessage(e)));
    }
  }, [view.state, view.game_id, meReady, refresh]);

  const surrender = async () => {
    const msg =
      view.state === 'MATCHED' ? '対戦を取り消しますか？（無効試合になります）' : '対戦から退出しますか？ランクマッチでは負け扱いになります。';
    if (!window.confirm(msg)) return;
    try {
      await api.post(`/api/games/${view.game_id}/leave`);
      navigate(view.mode === 'ranked' ? '/ranked' : '/');
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  const submit = async () => {
    if (!round || !selected || submitting) return;
    setSubmitting(true);
    setError('');
    try {
      await api.post(`/api/games/${view.game_id}/answers`, {
        round_id: round.round_id,
        selected_option_id: selected,
        request_id: crypto.randomUUID(),
      });
      await refresh();
    } catch (e) {
      setError(errorMessage(e));
      await refresh();
    } finally {
      setSubmitting(false);
    }
  };

  const next = async () => {
    try {
      await api.post(`/api/games/${view.game_id}/next`);
      await refresh();
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  // キーボード操作：1〜3で選択、Enterで確定／次へ
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (view.state === 'QUESTION_OPEN' && round && !answered) {
        const i = ['1', '2', '3'].indexOf(e.key);
        if (i >= 0 && round.options[i]) setSelected(round.options[i].id);
        if (e.key === 'Enter' && selected) submit();
      } else if (view.state === 'REVEAL' && view.mode === 'solo' && e.key === 'Enter') {
        next();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const header = (
    <div className="play-head">
      <div className="q-index">
        <span className="q-label">Q.</span>
        {String(view.round_index + 1).padStart(2, '0')}
        <span className="q-total"> / {view.total_rounds}</span>
      </div>
      <div className="grade-now">
        現在の格付け <strong>{me.grade}</strong>
        <span className="muted"> ({me.penalty_total}点)</span>
      </div>
      {countdown != null && view.state === 'QUESTION_OPEN' && (
        <div className={`timer ${countdown < 5000 ? 'urgent' : ''}`} aria-live="polite">
          残り <strong>{Math.ceil(countdown / 1000)}</strong> 秒
        </div>
      )}
    </div>
  );

  if (view.state === 'CANCELLED') {
    return (
      <div className="play">
        <div className="preparing">
          <p className="eyebrow">ランクマッチ</p>
          <p className="preparing-text">無効試合</p>
          <p>{view.void_reason ?? '対戦は無効になりました。'}</p>
          <p className="muted small">レートは変動しません。準備が完了していた場合は自動で再検索に戻ります。</p>
          <button className="btn primary" onClick={() => navigate('/ranked')}>
            ランクマッチに戻る
          </button>
        </div>
      </div>
    );
  }

  if (view.state === 'MATCHED') {
    const opponent = view.players.find((p) => !p.is_me);
    return (
      <div className="play">
        <div className="preparing">
          <p className="eyebrow">ランクマッチ</p>
          <p className="preparing-text">対戦相手が見つかりました</p>
          <div className="versus">
            <div>
              <strong>{me.nickname}</strong>
              <span className="muted">{me.rating ?? '—'}</span>
              <span className={`pill ${me.ready ? 'correct' : ''}`}>{me.ready ? '準備完了' : '準備中…'}</span>
            </div>
            <span className="vs">VS</span>
            <div>
              <strong>{opponent?.nickname ?? '—'}</strong>
              <span className="muted">{opponent?.rating ?? '—'}</span>
              <span className={`pill ${opponent?.ready ? 'correct' : ''}`}>{opponent?.ready ? '準備完了' : '準備中…'}</span>
            </div>
          </div>
          {countdown != null && <p className="muted small">準備の受付はあと {Math.ceil(countdown / 1000)} 秒</p>}
          {error && <p className="error">{error}</p>}
          <button className="link-btn" onClick={surrender}>
            取り消す
          </button>
        </div>
      </div>
    );
  }

  if (view.state === 'PREPARING') {
    return (
      <div className="play">
        {header}
        <div className="preparing">
          <p className="eyebrow">第{view.round_index + 1}問</p>
          <p className="preparing-text">まもなく出題します</p>
          {countdown != null && <p className="big-count">{Math.max(1, Math.ceil(countdown / 1000))}</p>}
        </div>
        {isMulti && <Players view={view} />}
      </div>
    );
  }

  if (!round) return <Spinner />;
  const reveal = view.state === 'REVEAL' ? view.reveal : null;
  const myResult = reveal?.answers.find((a) => a.user_id === me.user_id);
  const revealById = new Map<string, RevealOption>(reveal?.options.map((o) => [o.id, o]) ?? []);
  const active = view.players.filter((p) => p.status === 'active').length;

  return (
    <div className="play">
      {header}
      <p className="category-tag">
        {view.set_title && <span className="tag">{view.set_title}</span>} {round.category}
        {round.source === 'community' && <span className="tag community">コミュニティ問題</span>}
      </p>
      <h1 className="question">{round.question_text}</h1>
      {reveal?.comparison_note && <p className="muted center small">比較条件：{reveal.comparison_note}</p>}

      {reveal && myResult && (
        <div className={`verdict ${myResult.answer_class}`} role="status">
          <strong>{RESULT_TEXT[myResult.answer_class].title}</strong>
          <span>{RESULT_TEXT[myResult.answer_class].sub}</span>
          <span className="verdict-grade">→ {gradeFromPenalty(me.penalty_total)}</span>
        </div>
      )}

      <div className="options" role={reveal ? undefined : 'radiogroup'} aria-label="選択肢">
        {round.options.map((o, i) => {
          const r = revealById.get(o.id);
          const mine = round.my_answer === o.id || (!answered && selected === o.id);
          return (
            <div
              key={o.id}
              className={[
                'option',
                o.image_url ? '' : 'text-only',
                mine ? 'selected' : '',
                r ? `revealed ${r.role}` : '',
                answered && !reveal ? 'locked' : '',
              ].join(' ')}
            >
              <button
                className="option-hit"
                role={reveal ? undefined : 'radio'}
                aria-checked={reveal ? undefined : mine}
                aria-label={o.image_url ? `画像 ${LABELS[i]}` : `${LABELS[i]}：${o.text}`}
                disabled={!!reveal || answered}
                onClick={() => setSelected(o.id)}
              >
                <span className="option-label">{LABELS[i]}</span>
                {o.image_url ? (
                  <img src={o.image_url} alt={`選択肢${LABELS[i]}の画像`} loading="eager" />
                ) : (
                  <span className="text-card">
                    <strong>{o.text}</strong>
                    {o.text_note && <small>{o.text_note}</small>}
                  </span>
                )}
                {r && (
                  <span className={`role-badge ${r.role}`}>
                    {ROLE_LABEL[r.role]} {r.penalty > 0 ? `+${r.penalty}` : '0'}
                  </span>
                )}
                {round.my_answer === o.id && <span className="mine-badge">あなたの回答</span>}
              </button>
              {o.image_url && (
                <button className="zoom" onClick={() => setZoom(o.image_url)} aria-label={`画像${LABELS[i]}を拡大`}>
                  ⤢
                </button>
              )}
              {r && (
                <div className="option-facts">
                  <p className="entity">{r.entity_name}</p>
                  {r.model && <p className="muted small">{r.model}</p>}
                  <p className="value">{r.value_display}</p>
                  {r.source_url && (
                    <a className="small" href={r.source_url} target="_blank" rel="noreferrer">
                      情報源
                    </a>
                  )}
                  {isMulti && (
                    <p className="pickers small">
                      {reveal!.answers
                        .filter((a) => a.selected_option_id === o.id)
                        .map((a) => view.players.find((p) => p.user_id === a.user_id)?.nickname)
                        .join('、') || '—'}
                    </p>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {error && <p className="error center">{error}</p>}

      {!reveal && (
        <div className="actions">
          {!answered ? (
            <button className="btn primary large" disabled={!selected || submitting} onClick={submit}>
              {submitting ? '送信中…' : '回答を確定する'}
            </button>
          ) : (
            <p className="waiting">
              回答を確定しました
              {isMulti && (
                <span>
                  {' '}
                  — 他のプレイヤーを待っています（{round.answered_count}/{active}）
                </span>
              )}
            </p>
          )}
          {!answered && <p className="muted small center kbd-hint">キーボード: 1〜3 で選択、Enter で確定</p>}
        </div>
      )}

      {reveal && (
        <div className="explain">
          <h2>解説</h2>
          <p>{reveal.explanation}</p>
          {reveal.options.some((o) => o.source_evidence) && (
            <p className="muted small">※ {reveal.options.find((o) => o.source_evidence)?.source_evidence}</p>
          )}
          <div className="actions">
            {view.mode === 'solo' ? (
              <button className="btn primary large" onClick={next}>
                {view.round_index + 1 >= view.total_rounds ? '結果を見る' : '次の問題へ'}
              </button>
            ) : (
              <p className="waiting">
                {view.round_index + 1 >= view.total_rounds ? '最終結果まで' : '次の問題まで'} {countdown != null ? Math.ceil(countdown / 1000) : ''} 秒
              </p>
            )}
          </div>
        </div>
      )}

      {round.options.some((o) => o.image_url) && (
        <button className="link-btn credits-link" onClick={() => setCredits(true)}>
          画像の出典・ライセンス
        </button>
      )}

      {isMulti && <Players view={view} />}

      {view.mode === 'ranked' && (
        <p className="center">
          <button className="link-btn" onClick={surrender}>
            対戦から退出する（負け扱い）
          </button>
        </p>
      )}

      {credits && <CreditsModal gameId={view.game_id} roundId={round.round_id} onClose={() => setCredits(false)} />}
      {zoom && (
        <Modal title="画像を拡大" onClose={() => setZoom(null)}>
          <img src={zoom} alt="拡大画像" className="zoomed" />
        </Modal>
      )}
    </div>
  );
}

function Players({ view }: { view: GameView }) {
  const showAnswered = view.state === 'QUESTION_OPEN';
  return (
    <aside className="players" aria-label="参加者">
      <h2>参加者</h2>
      <ol>
        {view.players.map((p) => (
          <li key={p.user_id} className={[p.is_me ? 'me' : '', p.status === 'left' ? 'left' : ''].join(' ')}>
            <span className="rank">{p.rank}</span>
            <span className="name">
              {p.nickname}
              {p.is_me && <small>（あなた）</small>}
              {p.status === 'left' && <small>（退出）</small>}
              {p.rating != null && <small className="muted"> R{p.rating}</small>}
            </span>
            <span className="grade">{p.grade}</span>
            <span className="pts">{p.penalty_total}点</span>
            {showAnswered && <span className={`dot ${p.answered ? 'on' : ''}`} aria-label={p.answered ? '回答済み' : '未回答'} />}
          </li>
        ))}
      </ol>
    </aside>
  );
}
