import { useEffect, useState } from 'react';
import { useNavigate, useParams, Link } from 'react-router-dom';
import type { Category } from '@mekiki/shared';
import { api, errorMessage } from '../lib/api';
import { useGame } from '../lib/hooks';
import { Layout, Spinner } from '../components/ui';
import { GamePlay } from '../components/GamePlay';

export const SOLO_PREFS = 'mekiki:solo-prefs';

export function useCategories() {
  const [data, setData] = useState<{ categories: Category[]; total: number } | null>(null);
  useEffect(() => {
    api.get<{ categories: Category[]; total: number }>('/api/categories').then(setData);
  }, []);
  return data;
}

export function SoloSetup() {
  const navigate = useNavigate();
  const cats = useCategories();
  const saved = JSON.parse(sessionStorage.getItem(SOLO_PREFS) ?? '{}');
  const [category, setCategory] = useState<string>(saved.category ?? '');
  const [count, setCount] = useState<number>(saved.count ?? 10);
  const [challenge, setChallenge] = useState<boolean>(saved.challenge ?? false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const available = category ? (cats?.categories.find((c) => c.slug === category)?.question_count ?? 0) : (cats?.total ?? 0);

  const start = async () => {
    setBusy(true);
    setError('');
    try {
      sessionStorage.setItem(SOLO_PREFS, JSON.stringify({ category, count, challenge }));
      const r = await api.post<{ game_id: string }>('/api/solo/games', {
        category: category || null,
        count,
        time_limit_sec: challenge ? 20 : null,
      });
      navigate(`/solo/play/${r.game_id}`);
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };

  return (
    <Layout>
      <section className="panel narrow">
        <p className="eyebrow">ソロモード</p>
        <h1>目利き力を試す</h1>

        <fieldset className="field">
          <legend>ジャンル</legend>
          <div className="chips">
            <label className={`chip ${category === '' ? 'on' : ''}`}>
              <input type="radio" name="cat" checked={category === ''} onChange={() => setCategory('')} />
              全ジャンル <small>{cats?.total ?? '…'}</small>
            </label>
            {cats?.categories.map((c) => (
              <label key={c.slug} className={`chip ${category === c.slug ? 'on' : ''} ${c.question_count === 0 ? 'disabled' : ''}`}>
                <input
                  type="radio"
                  name="cat"
                  disabled={c.question_count === 0}
                  checked={category === c.slug}
                  onChange={() => setCategory(c.slug)}
                />
                {c.name} <small>{c.question_count}</small>
              </label>
            ))}
          </div>
        </fieldset>

        <fieldset className="field">
          <legend>問題数</legend>
          <div className="chips">
            {[5, 10, 20].map((n) => (
              <label key={n} className={`chip ${count === n ? 'on' : ''}`}>
                <input type="radio" name="count" checked={count === n} onChange={() => setCount(n)} />
                {n}問
              </label>
            ))}
          </div>
          {cats && available < count && (
            <p className="muted small">現在このジャンルの公開問題は{available}問のため、{available}問で出題します。</p>
          )}
        </fieldset>

        <fieldset className="field">
          <legend>モード</legend>
          <div className="chips">
            <label className={`chip ${!challenge ? 'on' : ''}`}>
              <input type="radio" name="mode" checked={!challenge} onChange={() => setChallenge(false)} />
              練習（時間制限なし）
            </label>
            <label className={`chip ${challenge ? 'on' : ''}`}>
              <input type="radio" name="mode" checked={challenge} onChange={() => setChallenge(true)} />
              チャレンジ（1問20秒）
            </label>
          </div>
        </fieldset>

        {error && <p className="error">{error}</p>}
        <button className="btn primary large block" onClick={start} disabled={busy || !cats || available === 0}>
          {busy ? '準備中…' : 'ゲーム開始'}
        </button>
      </section>
    </Layout>
  );
}

export function SoloPlay() {
  const { gameId } = useParams();
  const { view, error, refresh } = useGame(gameId);
  return (
    <Layout wide>
      {error && !view && (
        <div className="panel narrow">
          <p className="error">{error.message}</p>
          <Link to="/solo" className="btn">
            ソロ設定に戻る
          </Link>
        </div>
      )}
      {!view && !error && <Spinner />}
      {view && <GamePlay view={view} refresh={refresh} />}
    </Layout>
  );
}
