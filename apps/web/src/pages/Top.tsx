import { Link, useNavigate } from 'react-router-dom';
import { useState } from 'react';
import { Layout } from '../components/ui';

export default function Top() {
  const navigate = useNavigate();
  const [code, setCode] = useState('');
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

        <article className="mode-card dim">
          <h2>
            ランクマッチ <span className="tag">準備中</span>
          </h2>
          <p>レートの近い相手と1対1。正式ログインが必要です。</p>
          <p className="rate">
            RATE <strong>----</strong>
          </p>
          <Link to="/ranked" className="btn ghost">
            詳しく
          </Link>
        </article>

        <article className="mode-card dim">
          <h2>
            問題を作る <span className="tag">準備中</span>
          </h2>
          <p>承認済みの素材ライブラリから3択問題を作り、問題セットとして共有できます。</p>
          <Link to="/create" className="btn ghost">
            詳しく
          </Link>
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
