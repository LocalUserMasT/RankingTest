import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { openDb } from './db.ts';
import { seedIfEmpty } from './seed.ts';
import { GameEngine } from './game.ts';
import { RoomService } from './rooms.ts';
import { RankedService } from './ranked.ts';
import { RealtimeHub } from './realtime.ts';
import { createApp } from './app.ts';

const here = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT ?? 8787);
const DB_PATH = process.env.DB_PATH ?? resolve(here, '../data/mekiki.db');
const ADMIN_TOKEN = process.env.ADMIN_TOKEN ?? randomBytes(12).toString('hex');

const db = openDb(DB_PATH);
if (seedIfEmpty(db)) console.log('[seed] 開発用サンプル問題を登録しました');

const hub = new RealtimeHub(db);
const engine = new GameEngine(db, hub.publish);
const rooms = new RoomService(db, engine, hub.publish);
const ranked = new RankedService(db, engine, hub.publish);
const app = createApp({ db, engine, rooms, ranked, adminToken: ADMIN_TOKEN });

// 本番ビルドがあれば Web アプリも同じサーバーから配信する
const dist = resolve(here, '../../web/dist');
if (existsSync(dist)) {
  const indexHtml = readFileSync(join(dist, 'index.html'), 'utf8');
  app.use('/*', serveStatic({ root: relative(process.cwd(), dist) }));
  app.get('*', (c) => c.html(indexHtml));
}

// 締切・発表時間の期限処理（サーバー時刻で進行）
setInterval(() => engine.tick(), 200);
// ランクマッチのマッチング（待機時間に応じて許容レート幅を広げるため定期実行）
setInterval(() => {
  try {
    ranked.match();
  } catch (e) {
    console.error('[match]', e);
  }
}, 1000);

const server = serve({ fetch: app.fetch, port: PORT, hostname: '0.0.0.0' }, (info) => {
  console.log(`MEKIKI server: http://localhost:${info.port}`);
  if (!process.env.ADMIN_TOKEN) console.log(`[admin] 管理画面トークン（起動ごとに変わります）: ${ADMIN_TOKEN}`);
});
hub.attach(server as any);
