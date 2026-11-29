import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  PRICE_TYPE_LABEL,
  YEAR_BASIS_LABEL,
  type MyQuestion,
  type QuestionPreview,
  type TemplateInfo,
  type UserQuestionContext,
} from '@mekiki/shared';
import { api, errorMessage } from '../lib/api';
import { Layout, Spinner } from '../components/ui';
import { MemberGate } from './Account';
import { useCategories } from './Solo';

const ROLE = { correct: '正解', wrong: '不正解 +1', severe: '大外れ +2' } as const;
const LABELS = ['A', 'B', 'C'];

interface OptionForm {
  name: string;
  note: string;
  value: string;
  source_url: string;
}
const emptyOption = (): OptionForm => ({ name: '', note: '', value: '', source_url: '' });

export function Create() {
  return (
    <Layout>
      <MemberGate feature="作問">
        <Creator />
      </MemberGate>
    </Layout>
  );
}

function Creator() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const editId = params.get('edit');
  const cats = useCategories();
  const [templates, setTemplates] = useState<TemplateInfo[]>([]);
  const [category, setCategory] = useState('');
  const [template, setTemplate] = useState('');
  const [ctx, setCtx] = useState<UserQuestionContext>({ price_type: 'original_msrp', currency: 'JPY', year_basis: 'release' });
  const [options, setOptions] = useState<OptionForm[]>([emptyOption(), emptyOption(), emptyOption()]);
  const [explanation, setExplanation] = useState('');
  const [preview, setPreview] = useState<QuestionPreview | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [loadedEdit, setLoadedEdit] = useState(!editId);

  useEffect(() => {
    api.get<{ templates: TemplateInfo[] }>('/api/templates').then((r) => setTemplates(r.templates));
  }, []);

  // 編集時は自分の問題を読み込む
  useEffect(() => {
    if (!editId) return;
    api.get<{ questions: MyQuestion[] }>('/api/my/questions').then((r) => {
      const q = r.questions.find((x) => x.version_id === editId);
      if (q) {
        setCategory(q.category_slug);
        setTemplate(q.template_key);
        setCtx((c) => ({ ...c, ...Object.fromEntries(Object.entries(q.context).filter(([, v]) => v != null)) }));
        setOptions(q.options.map((o) => ({ name: o.name, note: o.note ?? '', value: String(o.value ?? ''), source_url: o.source_url ?? '' })));
        setExplanation(q.explanation);
      } else setError('編集する問題が見つかりません');
      setLoadedEdit(true);
    });
  }, [editId]);

  useEffect(() => setPreview(null), [category, template, ctx, options, explanation]);

  const tpl = templates.find((t) => t.key === template);
  const isPrice = tpl?.metric === 'price';
  const unitLabel = isPrice ? (ctx.currency === 'USD' ? 'ドル' : '円') : '年';

  const setOption = (i: number, patch: Partial<OptionForm>) => setOptions(options.map((o, j) => (j === i ? { ...o, ...patch } : o)));

  const payload = () => ({
    category,
    template_key: template,
    context: ctx,
    explanation,
    version_id: editId ?? undefined,
    options: options.map((o) => ({
      name: o.name,
      note: o.note,
      value: o.value.trim() === '' ? null : Number(o.value.replace(/[,，\s]/g, '')),
      source_url: o.source_url.trim() || null,
    })),
  });

  const runPreview = async () => {
    setBusy(true);
    setError('');
    try {
      setPreview(await api.post<QuestionPreview>('/api/questions/preview', payload()));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const save = async (submit: boolean) => {
    setBusy(true);
    setError('');
    try {
      const r = editId
        ? await api.patch<{ version_id: string }>(`/api/questions/${editId}`, payload())
        : await api.post<{ version_id: string }>('/api/questions', payload());
      if (submit) await api.post(`/api/questions/${r.version_id}/submit`);
      navigate('/my/questions', { state: { flash: submit ? '公開申請しました。審査の結果をお待ちください。' : '下書きを保存しました。' } });
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };

  if (!cats || !loadedEdit) return <Spinner />;
  const filled = options.every((o) => o.name.trim() && o.value.trim());

  return (
    <>
      <section className="panel">
        <p className="eyebrow">ユーザー作問</p>
        <h1>{editId ? '問題を編集' : '3択問題をつくる'}</h1>
        <p className="muted small">
          選択肢3つの名前と値（価格・年）を入力するだけ。正解と「大外れ」は入力した値から自動で決まり、問題文はテンプレートから作られます。現在は文字だけの問題に対応しています（画像の添付は今後追加予定）。
        </p>
        <p className="small">
          <Link to="/my/questions">作成した問題・問題セット</Link>
        </p>

        <fieldset className="field">
          <legend>1. ジャンル</legend>
          <div className="chips">
            {cats.categories.map((c) => (
              <label key={c.slug} className={`chip ${category === c.slug ? 'on' : ''}`}>
                <input type="radio" name="cat" checked={category === c.slug} onChange={() => setCategory(c.slug)} />
                {c.name}
              </label>
            ))}
          </div>
        </fieldset>

        <fieldset className="field">
          <legend>2. テンプレート</legend>
          <div className="chips">
            {templates.map((t) => (
              <label key={t.key} className={`chip ${template === t.key ? 'on' : ''}`}>
                <input type="radio" name="tpl" checked={template === t.key} onChange={() => setTemplate(t.key)} />
                {t.label}
              </label>
            ))}
          </div>
        </fieldset>

        {tpl && (
          <fieldset className="field">
            <legend>3. 比較条件（3つの選択肢すべてに共通）</legend>
            <div className="row">
              {isPrice ? (
                <>
                  {template !== 'max_auction' && (
                    <select value={ctx.price_type} onChange={(e) => setCtx({ ...ctx, price_type: e.target.value as UserQuestionContext['price_type'] })} aria-label="価格の種類">
                      {(['original_msrp', 'msrp'] as const).map((k) => (
                        <option key={k} value={k}>
                          {PRICE_TYPE_LABEL[k]}
                        </option>
                      ))}
                    </select>
                  )}
                  {template === 'max_auction' && <span className="muted">{PRICE_TYPE_LABEL.auction_with_premium}</span>}
                  <select value={ctx.currency} onChange={(e) => setCtx({ ...ctx, currency: e.target.value as 'JPY' | 'USD' })} aria-label="通貨">
                    <option value="JPY">円</option>
                    <option value="USD">米ドル</option>
                  </select>
                </>
              ) : (
                <select value={ctx.year_basis} onChange={(e) => setCtx({ ...ctx, year_basis: e.target.value as 'release' | 'completion' })} aria-label="年の基準">
                  {(['release', 'completion'] as const).map((k) => (
                    <option key={k} value={k}>
                      {YEAR_BASIS_LABEL[k]}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </fieldset>
        )}
      </section>

      {category && tpl && (
        <section className="panel">
          <h2>4. 選択肢</h2>
          <p className="muted small">
            名前はプレイヤーにそのまま表示されます。値は正解発表まで表示されません。出典URLは公開申請に必須で、運営が審査で確認します。
            {!isPrice && ' 紀元前の年はマイナスで入力してください（例：紀元前2560年 → -2560）。'}
          </p>
          <div className="option-forms">
            {options.map((o, i) => (
              <fieldset key={i} className="option-form">
                <legend>選択肢 {LABELS[i]}</legend>
                <label>
                  名前
                  <input value={o.name} maxLength={40} required onChange={(e) => setOption(i, { name: e.target.value })} placeholder="例：マツダ コスモスポーツ" />
                </label>
                <label>
                  補足（任意）
                  <input value={o.note} maxLength={40} onChange={(e) => setOption(i, { note: e.target.value })} placeholder="例：L10A型・1967年" />
                </label>
                <label>
                  値（{unitLabel}）
                  <input inputMode={isPrice ? 'numeric' : 'text'} value={o.value} onChange={(e) => setOption(i, { value: e.target.value })} placeholder={isPrice ? '例：1480000' : '例：1967'} />
                </label>
                <label>
                  出典URL
                  <input type="url" value={o.source_url} maxLength={500} onChange={(e) => setOption(i, { source_url: e.target.value })} placeholder="https://" />
                </label>
              </fieldset>
            ))}
          </div>

          <h2>5. 解説（任意）</h2>
          <textarea value={explanation} maxLength={300} rows={3} onChange={(e) => setExplanation(e.target.value)} placeholder="正解発表で表示される解説（300文字まで・URL不可）" />
          <div className="actions row">
            <button className="btn" onClick={runPreview} disabled={busy || !filled}>
              正解とプレビューを確認
            </button>
          </div>

          {preview && (
            <div className="preview">
              <p className="question">{preview.question_text}</p>
              {preview.comparison_note && <p className="muted small center">比較条件：{preview.comparison_note}</p>}
              <div className="text-options">
                {preview.options.map((o, i) => (
                  <div key={i} className={`text-option ${o.role ?? ''}`}>
                    <span className="option-label">{LABELS[i]}</span>
                    <strong>{o.name}</strong>
                    {o.note && <span className="muted small">{o.note}</span>}
                    <span className="value">{o.value_display}</span>
                    <span className="small">{o.role ? ROLE[o.role] : '判定不可'}</span>
                  </div>
                ))}
              </div>
              {preview.errors.map((e) => (
                <p key={e} className="error">
                  {e}
                </p>
              ))}
              {preview.warnings.map((w) => (
                <p key={w} className="notice small">
                  注意：{w}
                </p>
              ))}
              {preview.errors.length === 0 && (
                <div className="actions row">
                  <button className="btn" onClick={() => save(false)} disabled={busy}>
                    下書き保存
                  </button>
                  <button className="btn primary" onClick={() => save(true)} disabled={busy}>
                    公開申請する
                  </button>
                </div>
              )}
              <p className="muted small">公開申請後、運営が値と出典を確認し、審査を経てコミュニティ問題として公開されます。ランクマッチへの採用は別途審査します。</p>
            </div>
          )}
        </section>
      )}

      {error && <p className="error center">{error}</p>}
    </>
  );
}
