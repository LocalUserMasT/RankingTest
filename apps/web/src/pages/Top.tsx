import { Link, useNavigate } from 'react-router-dom';
import { useState } from 'react';
import { Layout } from '../components/ui';
import { useMe } from '../lib/hooks';

export default function Top() {
  const navigate = useNavigate();
  const [code, setCode] = useState('');
  const { me } = useMe();
  return (
    <Layout>
      <section className="hero">
        <p className="eyebrow">オンライン目利きゲーム</p>
        <h1>
          あなたは、
          <br />
          本物の価値を<br className="sp" />
          見抜けるか。
        </h1>
        <p className="lead">3枚の画像から、いちばん価値のあるものを選ぶだけ。外すほど格付けが下がっていく。</p>
        <Link to="/solo" className="btn primary large">
          今すぐ遊ぶ（登録不要）
        </Link>
      </section>

      <section className="mode-grid">
        <article className="mode-card feature">
          <h2>ソロモード</h2>
          <p>自分の目利き力を試す。ジャンルと問題数を選んですぐ開始。</p>
          <Link to="/solo" className="btn primary">
            ソロで挑戦
          </Link>
        </article>

        <article className="mode-card">
          <h2>フレンド対戦</h2>
          <p>URL・QRコードで最大8人まで。招待された人は登録なしで参加できます。</p>
          <div className="row">
            <Link to="/friends" className="btn">
              ルームを作成
            </Link>
          </div>
          <form
            className="join-inline"
            onSubmit={(e) => {
              e.preventDefault();
              if (code.trim()) navigate(`/friends?code=${encodeURIComponent(code.trim().toUpperCase())}`);
            }}
          >
            <input
              aria-label="ルームコード"
              placeholder="ルームコード"
              value={code}
              maxLength={6}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
            />
            <button className="btn ghost" type="submit">
              参加
            </button>
          </form>
        </article>

        <article className="mode-card">
          <h2>ランクマッチ</h2>
          <p>レートの近い相手と1対1。勝敗でEloレートが変動します。正式ログインが必要です。</p>
          {me?.rating && (
            <p className="rate">
              {me.rating.tier} <strong>{me.rating.rating}</strong>
            </p>
          )}
          <div className="row">
            <Link to="/ranked" className="btn">
              対戦する
            </Link>
            <Link to="/ranking" className="btn ghost">
              ランキング
            </Link>
          </div>
        </article>

        <article className="mode-card">
          <h2>問題を作る</h2>
          <p>名前と値を入力するだけで3択問題を作り、問題セットとして共有できます（現在は文字のみ）。正式ログインが必要です。</p>
          <div className="row">
            <Link to="/create" className="btn">
              作問する
            </Link>
            <Link to="/my/questions" className="btn ghost">
              作成した問題
            </Link>
          </div>
        </article>
      </section>

      <section className="how">
        <h2>あそびかた</h2>
        <ol>
          <li>
            <strong>見る</strong> 3枚の画像と問題文を見比べる
          </li>
          <li>
            <strong>選ぶ</strong> 「最も高い」「最も古い」ものを1つ選んで確定
          </li>
          <li>
            <strong>格付け</strong> 外すと1点、大外れは2点。超一流から始まり、点が増えるほど格付けが下がる
          </li>
        </ol>
        <Link to="/about">ルールの詳細</Link>
      </section>
    </Layout>
  );
}
