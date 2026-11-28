import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError } from '../lib/api';
import { GradeLadder, Layout } from '../components/ui';

export function About() {
  return (
    <Layout>
      <article className="panel prose">
        <p className="eyebrow">ルール</p>
        <h1>MEKIKIのあそびかた</h1>
        <p>
          1問につき3枚の画像と問題文が表示されます。「最も価格が高い」「最も古い」など、条件に合うものを1つ選んで確定してください。正解は価格・年などの客観的な根拠に基づいて一意に決まります。
        </p>
        <h2>ペナルティと格付け</h2>
        <table className="ranking">
          <tbody>
            <tr>
              <th>正解</th>
              <td>0点</td>
            </tr>
            <tr>
              <th>不正解</th>
              <td>1点</td>
            </tr>
            <tr>
              <th>大外れ（重大不正解）</th>
              <td>2点 — 正解と最もかけ離れた選択肢</td>
            </tr>
            <tr>
              <th>時間切れ（未回答）</th>
              <td>1点</td>
            </tr>
          </tbody>
        </table>
        <p>ゲームは「超一流」から始まり、累積ペナルティ点に応じて格付けが下がります。最下位になっても最後まで回答でき、累積点はそのまま勝敗判定に使われます。</p>
        <GradeLadder />
        <h2>フレンド対戦</h2>
        <p>
          ホストがルームを作成し、URL・QRコード・6桁のルームコードで友人を招待します（2〜8人）。招待された人は登録なしで参加できます。全員が回答するか制限時間が来ると正解発表に進み、累積ペナルティ点の少ない順に順位が決まります（同点は同順位）。回答の速さは勝敗に影響しません。
        </p>

        <h2 id="credits">画像クレジット・権利について</h2>
        <p>
          出題画面と正解発表画面の「画像の出典・ライセンス」から、各画像の作者・ライセンス・元ページを確認できます。この開発版の画像はすべて自作のプレースホルダーで、実物の写真ではありません。
        </p>
        <p className="notice">
          開発版のサンプル問題に含まれる価格・年などの値は公開情報に基づく概算で、開発者による根拠確認を経ていません。一般公開前に差し替え・再審査を行います。
        </p>

        <h2 id="contact">お問い合わせ・権利侵害の申告</h2>
        <ReportForm />
      </article>
    </Layout>
  );
}

function ReportForm() {
  const [type, setType] = useState('rights');
  const [target, setTarget] = useState('');
  const [reason, setReason] = useState('');
  const [state, setState] = useState<'idle' | 'sent' | 'error'>('idle');
  return (
    <form
      className="report-form"
      onSubmit={async (e) => {
        e.preventDefault();
        try {
          await api.post('/api/reports', { target_type: type, target_id: target || '-', reason });
          setState('sent');
          setReason('');
        } catch {
          setState('error');
        }
      }}
    >
      <label>
        種別
        <select value={type} onChange={(e) => setType(e.target.value)}>
          <option value="rights">権利侵害の申告</option>
          <option value="question">問題の誤り</option>
          <option value="image">不適切な画像</option>
          <option value="user">不正なユーザー</option>
        </select>
      </label>
      <label>
        対象（問題文・URLなど）
        <input value={target} maxLength={100} onChange={(e) => setTarget(e.target.value)} />
      </label>
      <label>
        内容
        <textarea required value={reason} maxLength={1000} rows={4} onChange={(e) => setReason(e.target.value)} />
      </label>
      <button className="btn" disabled={!reason.trim()}>
        送信
      </button>
      {state === 'sent' && <p className="ok">受け付けました。確認のうえ対応します。</p>}
      {state === 'error' && <p className="error">送信できませんでした。</p>}
    </form>
  );
}

export function Ranked() {
  const [msg, setMsg] = useState('');
  useEffect(() => {
    api.get('/api/ranked/queue').catch((e: ApiError) => setMsg(e.message));
  }, []);
  return (
    <Layout>
      <section className="panel narrow">
        <p className="eyebrow">ランクマッチ</p>
        <h1>準備中</h1>
        <p>レートの近い相手と1対1で対戦し、Eloレーティングでレートが変動するモードです。競技の公平性のため、参加には正式ログインが必要になります（ゲストは参加できません）。</p>
        {msg && <p className="notice">サーバー応答：{msg}</p>}
        <div className="row">
          <Link to="/solo" className="btn primary">
            ソロで練習する
          </Link>
          <Link to="/friends" className="btn">
            フレンド対戦
          </Link>
        </div>
      </section>
    </Layout>
  );
}

export function Create() {
  return (
    <Layout>
      <section className="panel narrow">
        <p className="eyebrow">ユーザー作問</p>
        <h1>準備中</h1>
        <p>運営が承認した素材ライブラリから3つ選び、テンプレートに沿って問題を作成・共有できる機能を予定しています。正解は承認済みの値から自動で算出されます。</p>
        <Link to="/" className="btn">
          トップへ
        </Link>
      </section>
    </Layout>
  );
}

export function NotFound() {
  return (
    <Layout>
      <section className="panel narrow center">
        <h1>ページが見つかりません</h1>
        <Link to="/" className="btn">
          トップへ
        </Link>
      </section>
    </Layout>
  );
}
