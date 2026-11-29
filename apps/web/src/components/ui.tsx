import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import QRCode from 'qrcode';
import type { Credit } from '@mekiki/shared';
import { api, errorMessage } from '../lib/api';
import { useMe } from '../lib/hooks';

export function Layout({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  const { me } = useMe();
  return (
    <div className="shell">
      <header className="site-header">
        <Link to="/" className="logo" aria-label="MEKIKI トップへ">
          <span className="logo-mark" aria-hidden>
            ◉
          </span>
          MEKIKI
        </Link>
        <nav className="site-nav">
          <Link to="/solo">ソロ</Link>
          <Link to="/friends">フレンド</Link>
          <Link to="/ranked">ランク</Link>
          <Link to="/create">作問</Link>
          {me?.kind === 'member' ? (
            <Link to="/profile" className="nav-account" title="マイページ">
              {me.nickname}
            </Link>
          ) : (
            <Link to="/login" className="nav-account">
              ログイン
            </Link>
          )}
        </nav>
      </header>
      <main className={wide ? 'main wide' : 'main'}>{children}</main>
      <footer className="site-footer">
        <span>MEKIKI（仮称）· 開発版</span>
        <Link to="/ranking">ランキング</Link>
        <Link to="/about">ルール</Link>
        <Link to="/about#credits">画像クレジット・権利について</Link>
        <Link to="/about#contact">お問い合わせ・権利侵害の申告</Link>
      </footer>
    </div>
  );
}

export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    ref.current?.focus();
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={ref} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button className="btn ghost small" onClick={onClose} aria-label="閉じる">
            ✕
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

const LABELS = ['A', 'B', 'C'];

export function CreditsModal({ gameId, roundId, onClose }: { gameId: string; roundId: string; onClose: () => void }) {
  const [credits, setCredits] = useState<Credit[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api
      .get<{ credits: Credit[] }>(`/api/games/${gameId}/rounds/${roundId}/credits`)
      .then((r) => setCredits(r.credits))
      .catch((e) => setError(errorMessage(e)));
  }, [gameId, roundId]);
  return (
    <Modal title="画像の出典・ライセンス" onClose={onClose}>
      {error && <p className="error">{error}</p>}
      {!credits && !error && <p className="muted">読み込み中…</p>}
      <ul className="credit-list">
        {credits?.map((c, i) => (
          <li key={c.option_id}>
            <strong>画像 {LABELS[i]}</strong>
            <span>{c.attribution_text}</span>
            <span className="muted">
              作者: {c.author} ／ ライセンス:{' '}
              {c.license_url ? (
                <a href={c.license_url} target="_blank" rel="noreferrer">
                  {c.license_code}
                </a>
              ) : (
                c.license_code
              )}
              {c.modifications && ` ／ 加工: ${c.modifications}`}
            </span>
            {c.source_page_url && (
              <a href={c.source_page_url} target="_blank" rel="noreferrer">
                元ページ
              </a>
            )}
          </li>
        ))}
      </ul>
    </Modal>
  );
}

export function QrCode({ value, size = 180 }: { value: string; size?: number }) {
  const [src, setSrc] = useState('');
  useEffect(() => {
    QRCode.toDataURL(value, { width: size * 2, margin: 1, color: { dark: '#1f1b16', light: '#fffdf8' } }).then(setSrc);
  }, [value, size]);
  return src ? <img src={src} width={size} height={size} alt="招待用QRコード" className="qr" /> : <div style={{ width: size, height: size }} />;
}

export function CopyButton({ text, label = 'コピー' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      className="btn ghost small"
      onClick={async () => {
        await navigator.clipboard?.writeText(text).catch(() => {});
        setDone(true);
        setTimeout(() => setDone(false), 1500);
      }}
    >
      {done ? 'コピーしました' : label}
    </button>
  );
}

export function GradeLadder({ current }: { current?: string }) {
  const grades = ['超一流', '一流', '普通', '二流', '三流', '見習い', '格付け圏外'];
  return (
    <ol className="ladder" aria-label="格付け">
      {grades.map((g, i) => (
        <li key={g} className={g === current ? 'on' : ''}>
          <span>{g}</span>
          <small>{i === 6 ? '6点以上' : `${i}点`}</small>
        </li>
      ))}
    </ol>
  );
}

export function Spinner({ label = '読み込み中…' }: { label?: string }) {
  return (
    <div className="spinner-wrap" role="status">
      <span className="spinner" aria-hidden />
      <span>{label}</span>
    </div>
  );
}
