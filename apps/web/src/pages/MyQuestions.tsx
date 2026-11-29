import { useCallback, useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import type { MyQuestion, QuestionSetSummary, ReviewStatus } from '@mekiki/shared';
import { api, errorMessage } from '../lib/api';
import { CopyButton, Layout, Modal, QrCode, Spinner } from '../components/ui';
import { MemberGate } from './Account';

const STATUS: Record<ReviewStatus, string> = {
  DRAFT: '下書き',
  PENDING_REVIEW: '審査待ち',
  NEEDS_REVISION: '修正依頼',
  REJECTED: '却下',
  APPROVED: '承認済み（公開準備中）',
  PUBLISHED: '公開中',
  SUSPENDED: '公開停止',
};

export function MyQuestions() {
  return (
    <Layout>
      <MemberGate feature="作成した問題">
        <MyQuestionsInner />
      </MemberGate>
    </Layout>
  );
}

function MyQuestionsInner() {
  const location = useLocation();
  const [questions, setQuestions] = useState<MyQuestion[] | null>(null);
  const [sets, setSets] = useState<QuestionSetSummary[]>([]);
  const [flash, setFlash] = useState<string>((location.state as any)?.flash ?? '');
  const [error, setError] = useState('');
  const [checked, setChecked] = useState<string[]>([]);
  const [title, setTitle] = useState('');
  const [desc, setDesc] = useState('');
  const [shared, setShared] = useState<QuestionSetSummary | null>(null);

  const load = useCallback(async () => {
    try {
      const [q, s] = await Promise.all([
        api.get<{ questions: MyQuestion[] }>('/api/my/questions'),
        api.get<{ sets: QuestionSetSummary[] }>('/api/my/question-sets'),
      ]);
      setQuestions(q.questions);
      setSets(s.sets);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const act = async (fn: () => Promise<unknown>, msg: string) => {
    setError('');
    try {
      await fn();
      setFlash(msg);
      await load();
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  const published = questions?.filter((q) => q.status === 'PUBLISHED') ?? [];

  return (
    <>
      <section className="panel">
        <div className="row spread">
          <div>
            <p className="eyebrow">ユーザー作問</p>
            <h1>作成した問題</h1>
          </div>
          <Link to="/create" className="btn primary">
            新しく作る
          </Link>
        </div>
        {flash && <p className="notice">{flash}</p>}
        {error && <p className="error">{error}</p>}
        {!questions && <Spinner />}
        {questions?.length === 0 && <p className="muted">まだ問題を作成していません。</p>}
        <ul className="my-questions">
          {questions?.map((q) => (
            <li key={q.version_id}>
              <div className="grow">
                <p>
                  <span className={`status s-${q.status}`}>{STATUS[q.status]}</span> <span className="muted small">{q.category}</span>
                  {q.ranked_eligible && <span className="tag">競技採用</span>}
                </p>
                <p className="q">{q.question_text}</p>
                <p className="small my-options">
                  {q.options.map((o, i) => (
                    <span key={i}>
                      {'ABC'[i]}. {o.name}（{o.value_display}）
                    </span>
                  ))}
                </p>
                {q.review_reason && ['NEEDS_REVISION', 'REJECTED', 'SUSPENDED'].includes(q.status) && (
                  <p className="notice small">運営からのコメント：{q.review_reason}</p>
                )}
                {q.status === 'PUBLISHED' && (
                  <p className="muted small">
                    プレイ {q.plays}回 ・ 正答率 {q.correct_rate == null ? '—' : `${Math.round(q.correct_rate * 100)}%`}
                  </p>
                )}
              </div>
              <div className="row">
                {['DRAFT', 'NEEDS_REVISION'].includes(q.status) && (
                  <>
                    <Link to={`/create?edit=${q.version_id}`} className="btn small">
                      編集
                    </Link>
                    <button className="btn small primary" onClick={() => act(() => api.post(`/api/questions/${q.version_id}/submit`), '公開申請しました。')}>
                      申請
                    </button>
                  </>
                )}
                {q.status === 'DRAFT' && (
                  <button
                    className="btn small ghost"
                    onClick={() => window.confirm('この下書きを削除しますか？') && act(() => api.del(`/api/questions/${q.version_id}`), '下書きを削除しました。')}
                  >
                    削除
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section className="panel">
        <h2>問題セット</h2>
        <p className="muted small">公開中の自作問題をまとめて、専用URLで友人に挑戦してもらえます（URLを知っている人だけが遊べます）。</p>
        {sets.length > 0 && (
          <ul className="set-list">
            {sets.map((s) => (
              <li key={s.id}>
                <div className="grow">
                  <strong>{s.title}</strong> <span className="muted small">{s.playable_count}問</span>
                  {s.status === 'SUSPENDED' && <span className="status s-SUSPENDED">公開停止</span>}
                </div>
                <button className="btn small" onClick={() => setShared(s)}>
                  共有
                </button>
                <button
                  className="btn small ghost"
                  onClick={() => window.confirm('この問題セットを削除しますか？') && act(() => api.del(`/api/question-sets/${s.id}`), '問題セットを削除しました。')}
                >
                  削除
                </button>
              </li>
            ))}
          </ul>
        )}
        {published.length === 0 ? (
          <p className="muted">公開中の問題ができると、問題セットを作れます。</p>
        ) : (
          <form
            className="form"
            onSubmit={(e) => {
              e.preventDefault();
              act(async () => {
                const s = await api.post<QuestionSetSummary>('/api/question-sets', { title, description: desc, question_ids: checked });
                setChecked([]);
                setTitle('');
                setDesc('');
                setShared(s);
              }, '問題セットを作成しました。');
            }}
          >
            <h3>新しい問題セット</h3>
            <label>
              タイトル
              <input value={title} maxLength={40} required onChange={(e) => setTitle(e.target.value)} placeholder="例：激ムズ自動車目利き" />
            </label>
            <label>
              説明（任意）
              <input value={desc} maxLength={200} onChange={(e) => setDesc(e.target.value)} />
            </label>
            <fieldset className="field">
              <legend>収録する問題（出題順）</legend>
              {published.map((q) => (
                <label key={q.version_id} className="check">
                  <input
                    type="checkbox"
                    checked={checked.includes(q.version_id)}
                    onChange={(e) => setChecked(e.target.checked ? [...checked, q.version_id] : checked.filter((x) => x !== q.version_id))}
                  />
                  {checked.includes(q.version_id) && <b>{checked.indexOf(q.version_id) + 1}.</b>} {q.category}：{q.question_text}
                </label>
              ))}
            </fieldset>
            <button className="btn primary" disabled={checked.length === 0 || !title.trim()}>
              作成
            </button>
          </form>
        )}
      </section>

      {shared && (
        <Modal title={`「${shared.title}」を共有`} onClose={() => setShared(null)}>
          <ShareBox slug={shared.slug} />
        </Modal>
      )}
    </>
  );
}

function ShareBox({ slug }: { slug: string }) {
  const url = `${location.origin}/challenge/${slug}`;
  return (
    <div className="center">
      <QrCode value={url} />
      <p className="url-box">{url}</p>
      <CopyButton text={url} label="URLをコピー" />
    </div>
  );
}

/** 問題セットの挑戦ページ（設計書 11.1 `/challenge/:slug`）。ゲストも挑戦できる。 */
export function Challenge() {
  const { slug } = useParams();
  const navigate = useNavigate();
  const [set, setSet] = useState<QuestionSetSummary | null>(null);
  const [error, setError] = useState('');
  const [challenge, setChallenge] = useState(false);
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState(false);
  const [reason, setReason] = useState('');
  const [reported, setReported] = useState(false);

  useEffect(() => {
    api
      .get<QuestionSetSummary>(`/api/challenges/${slug}`)
      .then(setSet)
      .catch((e) => setError(errorMessage(e)));
  }, [slug]);

  const start = async () => {
    setBusy(true);
    try {
      const r = await api.post<{ game_id: string }>('/api/solo/games', { set_slug: slug, time_limit_sec: challenge ? 20 : null });
      navigate(`/solo/play/${r.game_id}`);
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };

  return (
    <Layout>
      <section className="panel narrow">
        {error && <p className="error">{error}</p>}
        {!set && !error && <Spinner />}
        {set && (
          <>
            <p className="eyebrow">問題セット</p>
            <h1>{set.title}</h1>
            {set.description && <p>{set.description}</p>}
            <p className="muted">
              作成：{set.creator} ・ {set.playable_count}問 ・ コミュニティ問題
            </p>
            {set.status === 'SUSPENDED' && <p className="notice">この問題セットは公開停止中です（作成者のみ表示されています）。</p>}
            <div className="chips">
              <label className={`chip ${!challenge ? 'on' : ''}`}>
                <input type="radio" checked={!challenge} onChange={() => setChallenge(false)} />
                練習（時間制限なし）
              </label>
              <label className={`chip ${challenge ? 'on' : ''}`}>
                <input type="radio" checked={challenge} onChange={() => setChallenge(true)} />
                チャレンジ（1問20秒）
              </label>
            </div>
            <button className="btn primary large block" onClick={start} disabled={busy || set.playable_count === 0 || set.status !== 'ACTIVE'}>
              {busy ? '準備中…' : '挑戦する'}
            </button>
            <p className="small">
              <button className="link-btn" onClick={() => setReport(true)}>
                この問題セットを通報
              </button>
            </p>
          </>
        )}
      </section>
      {report && set && (
        <Modal title="通報" onClose={() => setReport(false)}>
          {reported ? (
            <p>通報を受け付けました。ご協力ありがとうございます。</p>
          ) : (
            <form
              className="form"
              onSubmit={async (e) => {
                e.preventDefault();
                try {
                  await api.post('/api/reports', { target_type: 'question_set', target_id: set.id, reason });
                  setReported(true);
                } catch (err) {
                  setError(errorMessage(err));
                }
              }}
            >
              <label>
                理由
                <textarea value={reason} required maxLength={1000} rows={3} onChange={(e) => setReason(e.target.value)} />
              </label>
              <button className="btn primary">送信</button>
            </form>
          )}
        </Modal>
      )}
    </Layout>
  );
}
