import { useCallback, useEffect, useState } from 'react';
import { adminApi, errorMessage } from '../lib/api';
import { Layout } from '../components/ui';

const TOKEN_KEY = 'mekiki:admin-token';

// 設計書 10.2 承認チェックリスト
const CHECKLIST = [
  '問題文が明確で比較対象が一意に特定できる',
  '各画像が対応する対象・型式・作品と一致する',
  '各画像の商用利用条件と必要なクレジットを確認した',
  '全選択肢の値が根拠となる情報源と一致する',
  '比較条件が統一され、正解が一意に決まる',
  '正解発表時の解説に誤りがない',
  '画像だけで楽しめる出題であり、重大な品質上の問題がない',
  '通常不正解と重大不正解の区別、価格差、ペナルティの妥当性を確認した',
  'ランクマッチで利用する場合は競技上の問題も確認した',
];

const STATUS_LABEL: Record<string, string> = {
  DRAFT: '下書き',
  PENDING_REVIEW: '審査待ち',
  NEEDS_REVISION: '修正依頼',
  REJECTED: '却下',
  APPROVED: '承認済み',
  PUBLISHED: '公開中',
  SUSPENDED: '停止',
};

const SAMPLE_IMPORT = JSON.stringify(
  {
    category: 'car',
    template_key: 'max_price',
    question_text: '発売当時の新車価格が最も高かった車はどれ？',
    comparison: { metric: 'price', price_type: 'original_msrp', market: 'JP', currency: 'JPY', tax_included: false },
    options: [
      { key: 'A', entity_name: '対象車A（仮）', model: '型式A', value: 37500000, source_url: null, source_evidence: null },
      { key: 'B', entity_name: '対象車B（仮）', model: '型式B', value: 23700000, source_url: null, source_evidence: null },
      { key: 'C', entity_name: '対象車C（仮）', model: '型式C', value: 7770000, source_url: null, source_evidence: null },
    ],
    suggested_correct_key: 'A',
    suggested_severe_wrong_key: 'C',
    explanation: '仮データによる説明。根拠確認が必要。',
  },
  null,
  2,
);

type Tab = 'queue' | 'all' | 'import' | 'reports' | 'sets';

export default function Admin() {
  const [token, setToken] = useState(sessionStorage.getItem(TOKEN_KEY) ?? '');
  const [input, setInput] = useState('');
  const [authError, setAuthError] = useState('');
  const [dash, setDash] = useState<any>(null);
  const [tab, setTab] = useState<Tab>('queue');
  const [selected, setSelected] = useState<string | null>(null);

  const loadDash = useCallback(async () => {
    if (!token) return;
    try {
      setDash(await adminApi('/dashboard', token));
      setAuthError('');
    } catch (e) {
      setAuthError(errorMessage(e));
      setToken('');
      sessionStorage.removeItem(TOKEN_KEY);
    }
  }, [token]);

  useEffect(() => {
    loadDash();
  }, [loadDash]);

  if (!token) {
    return (
      <Layout>
        <section className="panel narrow">
          <p className="eyebrow">管理者</p>
          <h1>管理画面</h1>
          <p className="muted">サーバー起動時にコンソールへ表示される管理トークン（または環境変数 ADMIN_TOKEN）を入力してください。</p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              sessionStorage.setItem(TOKEN_KEY, input);
              setToken(input);
            }}
          >
            <input type="password" value={input} onChange={(e) => setInput(e.target.value)} aria-label="管理トークン" className="block" />
            <button className="btn primary block">ログイン</button>
          </form>
          {authError && <p className="error">{authError}</p>}
        </section>
      </Layout>
    );
  }

  const count = (s: string) => dash?.by_status.find((x: any) => x.status === s)?.n ?? 0;

  return (
    <Layout wide>
      <div className="admin">
        <div className="admin-dash">
          <div className="stat">
            <span>審査待ち</span>
            <strong>{count('PENDING_REVIEW')}</strong>
          </div>
          <div className="stat">
            <span>承認済み</span>
            <strong>{count('APPROVED')}</strong>
          </div>
          <div className="stat">
            <span>公開中</span>
            <strong>{count('PUBLISHED')}</strong>
          </div>
          <div className="stat">
            <span>停止</span>
            <strong>{count('SUSPENDED')}</strong>
          </div>
          <div className="stat">
            <span>未対応の通報</span>
            <strong>{dash?.open_reports ?? 0}</strong>
          </div>
          <div className="stat">
            <span>プレイ数</span>
            <strong>{dash?.games ?? 0}</strong>
          </div>
        </div>
        <nav className="tabs" role="tablist">
          {(
            [
              ['queue', '審査キュー'],
              ['all', 'すべての問題'],
              ['import', 'AI候補の取り込み'],
              ['reports', '通報'],
              ['sets', '問題セット'],
            ] as [Tab, string][]
          ).map(([k, l]) => (
            <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>
              {l}
            </button>
          ))}
          <button
            className="link-btn"
            onClick={() => {
              sessionStorage.removeItem(TOKEN_KEY);
              setToken('');
            }}
          >
            ログアウト
          </button>
        </nav>

        {(tab === 'queue' || tab === 'all') && (
          <div className="admin-split">
            <QuestionList token={token} status={tab === 'queue' ? 'PENDING_REVIEW' : null} selected={selected} onSelect={setSelected} key={tab + (dash?.recent_logs?.[0]?.id ?? '')} />
            {selected ? (
              <QuestionDetail token={token} id={selected} onChanged={loadDash} />
            ) : (
              <div className="panel muted">左の一覧から問題を選択してください。</div>
            )}
          </div>
        )}
        {tab === 'import' && <ImportPanel token={token} onDone={loadDash} />}
        {tab === 'reports' && <Reports token={token} />}
        {tab === 'sets' && <QuestionSets token={token} />}
      </div>
    </Layout>
  );
}

function QuestionList({
  token,
  status,
  selected,
  onSelect,
}: {
  token: string;
  status: string | null;
  selected: string | null;
  onSelect: (id: string) => void;
}) {
  const [rows, setRows] = useState<any[] | null>(null);
  useEffect(() => {
    adminApi<{ questions: any[] }>(`/questions${status ? `?status=${status}` : ''}`, token).then((r) => setRows(r.questions));
  }, [token, status]);
  if (!rows) return <div className="panel">読み込み中…</div>;
  return (
    <ul className="q-list panel">
      {rows.length === 0 && <li className="muted">該当する問題はありません</li>}
      {rows.map((q) => (
        <li key={q.id}>
          <button className={selected === q.id ? 'on' : ''} onClick={() => onSelect(q.id)}>
            <span className={`status s-${q.review_status}`}>{STATUS_LABEL[q.review_status]}</span>
            <span className="q-text">{q.question_text}</span>
            <span className="muted small">
              {q.category} ・ {q.origin === 'user' ? `ユーザー作問（${q.creator ?? '不明'}）` : q.origin}
              {q.ranked_eligible ? <span className="tag">競技</span> : null}
              {q.errors > 0 && <span className="err-count"> エラー{q.errors}</span>}
              {q.warnings > 0 && <span className="warn-count"> 警告{q.warnings}</span>}
              {q.blockers > 0 && q.review_status !== 'PUBLISHED' && <span className="err-count"> 公開不可{q.blockers}</span>}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function QuestionDetail({ token, id, onChanged }: { token: string; id: string; onChanged: () => void }) {
  const [q, setQ] = useState<any>(null);
  const [checks, setChecks] = useState<boolean[]>(CHECKLIST.map(() => false));
  const [reason, setReason] = useState('');
  const [msg, setMsg] = useState('');

  const load = useCallback(async () => setQ(await adminApi(`/questions/${id}`, token)), [id, token]);
  useEffect(() => {
    setChecks(CHECKLIST.map(() => false));
    setReason('');
    setMsg('');
    load();
  }, [load]);

  const act = async (path: string, body: unknown) => {
    setMsg('');
    try {
      await adminApi(`/questions/${id}/${path}`, token, 'POST', body);
      await load();
      onChanged();
      setMsg('更新しました');
    } catch (e) {
      setMsg(errorMessage(e));
    }
  };

  if (!q) return <div className="panel">読み込み中…</div>;
  const status: string = q.review_status;
  const roleLabel = (r: string | null) => (r === 'correct' ? '正解' : r === 'severe' ? '重大不正解' : r === 'wrong' ? '通常不正解' : '—');

  return (
    <div className="panel q-detail">
      <p className="muted small">
        {q.category} ・ テンプレート {q.template_key}（{q.comparison_operator}）・ 由来 {q.origin}
        {q.creator && `（作問者：${q.creator}）`} ・ {q.visibility === 'community' ? 'コミュニティ問題' : '公式問題'} ・ v{q.version}
      </p>
      <h2>{q.question_text}</h2>
      <p>
        状態：<span className={`status s-${status}`}>{STATUS_LABEL[status]}</span>
        {' ・ '}ランクマッチ：{q.ranked_eligible ? <strong>競技採用中</strong> : '対象外'}
        {status === 'PUBLISHED' && (
          <button className="btn small ghost" onClick={() => act('ranked-approval', { eligible: !q.ranked_eligible })}>
            {q.ranked_eligible ? '競技採用を解除' : '競技用に採用'}
          </button>
        )}
      </p>
      <p className="small">
        比較条件：<code>{JSON.stringify(q.comparison_context)}</code>
      </p>

      <div className="admin-options">
        {q.options.map((o: any) => (
          <div key={o.id} className={`admin-option ${o.computed_role ?? ''}`}>
            {o.image_url ? <img src={o.image_url} alt="" /> : <div className="text-thumb">文字のみ（画像なし）</div>}
            <p className="entity">{o.name}</p>
            <p className="muted small">{o.model}</p>
            <p className="value">{o.value_display}</p>
            <p className="small">
              再計算: <strong>{roleLabel(o.computed_role)}</strong>
            </p>
            <p className="small">
              出典: {o.source_url ? <a href={o.source_url} target="_blank" rel="noreferrer">リンク</a> : <span className="err-count">なし</span>}
              {o.source_evidence && <span className="muted"> （{o.source_evidence}）</span>}
            </p>
            <p className="small">
              事実 {o.fact_status} ・ 画像 {o.image_status} ・ {o.license_code}
            </p>
          </div>
        ))}
      </div>

      <h3>解説</h3>
      <p>{q.explanation}</p>

      <h3>自動検証</h3>
      {q.validation.errors.length === 0 && q.validation.warnings.length === 0 && <p className="ok">問題ありません</p>}
      <ul className="checks">
        {q.validation.errors.map((e: string) => (
          <li key={e} className="err-count">
            エラー：{e}
          </li>
        ))}
        {q.validation.warnings.map((w: string) => (
          <li key={w} className="warn-count">
            警告：{w}
          </li>
        ))}
        {status !== 'PUBLISHED' &&
          q.blockers
            .filter((b: string) => !q.validation.errors.includes(b))
            .map((b: string) => (
              <li key={b} className="err-count">
                公開不可：{b}
              </li>
            ))}
      </ul>

      {status === 'PENDING_REVIEW' && (
        <>
          {q.options.some((o: any) => o.image_status !== 'APPROVED' || o.fact_status !== 'APPROVED') && (
            <button className="btn small" onClick={() => act('approve-assets', {})}>
              素材（値・出典・画像）を確認済みとして承認
            </button>
          )}
          <h3>承認チェックリスト</h3>
          <ul className="checklist">
            {CHECKLIST.map((c, i) => (
              <li key={c}>
                <label>
                  <input type="checkbox" checked={checks[i]} onChange={(e) => setChecks(checks.map((x, j) => (j === i ? e.target.checked : x)))} />
                  {c}
                </label>
              </li>
            ))}
          </ul>
        </>
      )}

      {['PENDING_REVIEW', 'NEEDS_REVISION', 'PUBLISHED'].includes(status) && (
        <label className="block">
          理由・メモ（却下・修正依頼・停止では必須）
          <textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
        </label>
      )}

      <div className="row">
        {status === 'PENDING_REVIEW' && (
          <>
            <button className="btn primary" disabled={!checks.every(Boolean)} onClick={() => act('review', { action: 'approve', checklist: checks, reason })}>
              承認
            </button>
            <button className="btn" onClick={() => act('review', { action: 'needs_revision', reason })}>
              修正依頼
            </button>
            <button className="btn danger" onClick={() => act('review', { action: 'reject', reason })}>
              却下
            </button>
          </>
        )}
        {status === 'NEEDS_REVISION' && (
          <>
            <button className="btn" onClick={() => act('resubmit', { reason })}>
              再審査へ
            </button>
            <button className="btn danger" onClick={() => act('review', { action: 'reject', reason })}>
              却下
            </button>
          </>
        )}
        {status === 'APPROVED' && (
          <button className="btn primary" onClick={() => act('publish', {})}>
            公開する
          </button>
        )}
        {status === 'PUBLISHED' && (
          <button className="btn danger" onClick={() => act('suspend', { reason })}>
            公開停止
          </button>
        )}
        {status === 'SUSPENDED' && (
          <button className="btn" onClick={() => act('resubmit', {})}>
            再審査へ戻す
          </button>
        )}
      </div>
      {msg && <p className={msg === '更新しました' ? 'ok' : 'error'}>{msg}</p>}

      <h3>監査ログ</h3>
      <ul className="logs small">
        {q.logs.map((l: any) => (
          <li key={l.id}>
            {new Date(l.created_at).toLocaleString('ja-JP')} — {l.reviewer} — {l.action}
            {l.reason && `：${l.reason}`}
          </li>
        ))}
      </ul>
    </div>
  );
}

function ImportPanel({ token, onDone }: { token: string; onDone: () => void }) {
  const [text, setText] = useState(SAMPLE_IMPORT);
  const [results, setResults] = useState<any[] | null>(null);
  const [error, setError] = useState('');
  return (
    <div className="panel">
      <h2>AI生成候補の取り込み</h2>
      <p className="muted small">
        設計書 8.4 の JSON 形式（1件、配列、または {'{ "candidates": [...] }'}）を貼り付けてください。取り込んだ候補はすべて「審査待ち」となり、素材も未承認のまま保存されます。正解はサーバーが再計算します。
      </p>
      <textarea className="code-area" rows={18} value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} />
      <button
        className="btn primary"
        onClick={async () => {
          setError('');
          setResults(null);
          try {
            const parsed = JSON.parse(text);
            const r = await adminApi<{ results: any[] }>('/candidates/import', token, 'POST', parsed);
            setResults(r.results);
            onDone();
          } catch (e) {
            setError(errorMessage(e));
          }
        }}
      >
        取り込む
      </button>
      {error && <p className="error">{error}</p>}
      {results && (
        <ul className="checks">
          {results.map((r) => (
            <li key={r.index} className={r.ok ? '' : 'err-count'}>
              #{r.index + 1}: {r.ok ? `登録しました（エラー${r.validation.errors.length}・警告${r.validation.warnings.length}）` : r.error}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Reports({ token }: { token: string }) {
  const [rows, setRows] = useState<any[] | null>(null);
  useEffect(() => {
    adminApi<{ reports: any[] }>('/reports', token).then((r) => setRows(r.reports));
  }, [token]);
  return (
    <div className="panel">
      <h2>通報</h2>
      {rows?.length === 0 && <p className="muted">通報はありません</p>}
      <table className="ranking">
        <tbody>
          {rows?.map((r) => (
            <tr key={r.id}>
              <td className="small">{new Date(r.created_at).toLocaleString('ja-JP')}</td>
              <td>{r.target_type}</td>
              <td>{r.target_id}</td>
              <td>{r.reason}</td>
              <td>{r.status}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function QuestionSets({ token }: { token: string }) {
  const [rows, setRows] = useState<any[] | null>(null);
  const [msg, setMsg] = useState('');
  const load = useCallback(() => adminApi<{ sets: any[] }>('/question-sets', token).then((r) => setRows(r.sets)), [token]);
  useEffect(() => {
    load();
  }, [load]);
  const act = async (id: string, action: 'suspend' | 'restore') => {
    const reason = action === 'suspend' ? window.prompt('停止理由') : '';
    if (action === 'suspend' && !reason) return;
    try {
      await adminApi(`/question-sets/${id}/${action}`, token, 'POST', { reason });
      setMsg('更新しました');
      load();
    } catch (e) {
      setMsg(errorMessage(e));
    }
  };
  return (
    <div className="panel">
      <h2>問題セット</h2>
      {msg && <p className="muted small">{msg}</p>}
      {rows?.length === 0 && <p className="muted">問題セットはありません</p>}
      <table className="ranking">
        <tbody>
          {rows?.map((r) => (
            <tr key={r.id}>
              <td>
                <a href={`/challenge/${r.slug}`} target="_blank" rel="noreferrer">
                  {r.title}
                </a>
                {r.description && <div className="muted small">{r.description}</div>}
              </td>
              <td className="small">{r.creator}</td>
              <td>{r.question_count}問</td>
              <td>{r.review_status}</td>
              <td>
                {r.review_status === 'ACTIVE' ? (
                  <button className="btn small ghost" onClick={() => act(r.id, 'suspend')}>
                    停止
                  </button>
                ) : (
                  <button className="btn small ghost" onClick={() => act(r.id, 'restore')}>
                    再開
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
