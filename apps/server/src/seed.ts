import { get, type DB } from './db.ts';
import { createQuestion, ensureTaxonomy, type QuestionInput } from './content.ts';

// 開発用サンプル問題（設計書 12.4 の seed 相当）。
// 値は公開情報に基づく概算で、開発者による根拠確認は未実施。一般公開前に必ず差し替え・再審査すること。
const W = (title: string, lang: 'ja' | 'en' = 'ja') => `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(title)}`;
const NOTE = '開発用サンプル値（概算・未検証）';

const carMsrp = { metric: 'price', price_type: 'original_msrp', market: 'JP', currency: 'JPY', tax_included: false, note: '発売当時の国内メーカー希望小売価格（代表グレード）' };
const watchMsrp = { metric: 'price', price_type: 'msrp', market: 'JP', currency: 'JPY', tax_included: true, note: '国内参考小売価格（2024年頃・概算）' };
const auction = { metric: 'price', price_type: 'auction_with_premium', market: 'global', currency: 'USD', tax_included: false, note: '落札時点の名目価格（手数料込み）' };
const completed = { metric: 'year', year_basis: 'completion', note: '現存する建物の完成年（再建の場合は再建年）' };

export const SEED_QUESTIONS: (QuestionInput & { status?: 'PUBLISHED' | 'PENDING_REVIEW' })[] = [
  {
    category: 'car',
    template_key: 'max_price',
    question_text: '発売当時の新車価格が最も高かった車はどれ？',
    comparison: carMsrp,
    explanation: '1967年のトヨタ2000GTは当時の大卒初任給の約10倍とも言われた高級スポーツカー。同年代の軽自動車N360とは7倍以上の差がある。',
    options: [
      { entity_name: 'トヨタ 2000GT', model: 'MF10 (1967)', value: 2_380_000, source_url: W('トヨタ・2000GT'), source_evidence: NOTE },
      { entity_name: '日産 スカイライン 2000GT-R', model: 'PGC10 (1969)', value: 1_500_000, source_url: W('日産・スカイラインGT-R'), source_evidence: NOTE },
      { entity_name: 'ホンダ N360', model: 'N360 (1967)', value: 313_000, source_url: W('ホンダ・N360'), source_evidence: NOTE },
    ],
  },
  {
    category: 'car',
    template_key: 'max_price',
    question_text: '発売当時の新車価格が最も高かった車はどれ？',
    comparison: carMsrp,
    explanation: 'レクサスLFAは限定500台のスーパーカーで、国内価格は3,750万円。GT-R（R35）の約5倍だった。',
    options: [
      { entity_name: 'レクサス LFA', model: 'LFA10 (2010)', value: 37_500_000, source_url: W('レクサス・LFA'), source_evidence: NOTE },
      { entity_name: '日産 GT-R', model: 'R35 (2007)', value: 7_770_000, source_url: W('日産・GT-R'), source_evidence: NOTE },
      { entity_name: 'トヨタ プリウス', model: 'ZVW30 (2009)', value: 2_050_000, source_url: W('トヨタ・プリウス'), source_evidence: NOTE },
    ],
  },
  {
    category: 'car',
    template_key: 'min_price',
    question_text: '発売当時の新車価格が最も安かった車はどれ？',
    comparison: carMsrp,
    explanation: '初代アルトは「47万円」の全国統一価格で話題になった。NSXはその約17倍。',
    options: [
      { entity_name: 'スズキ アルト', model: 'SS30V (1979)', value: 470_000, source_url: W('スズキ・アルト'), source_evidence: NOTE },
      { entity_name: 'ホンダ ビート', model: 'PP1 (1991)', value: 1_388_000, source_url: W('ホンダ・ビート'), source_evidence: NOTE },
      { entity_name: 'ホンダ NSX', model: 'NA1 (1990)', value: 8_000_000, source_url: W('ホンダ・NSX'), source_evidence: NOTE },
    ],
  },
  {
    category: 'watch',
    template_key: 'max_price',
    question_text: '国内の参考小売価格が最も高い腕時計はどれ？',
    comparison: watchMsrp,
    explanation: 'ロイヤル オークは高級スポーツウォッチの代表格。誰もが知るF-91Wとの価格差は1,000倍以上。',
    options: [
      { entity_name: 'オーデマ ピゲ ロイヤル オーク', model: '15500ST', value: 4_600_000, source_url: W('Audemars_Piguet_Royal_Oak', 'en'), source_evidence: NOTE },
      { entity_name: 'ロレックス サブマリーナー デイト', model: '126610LN', value: 1_600_000, source_url: W('Rolex_Submariner', 'en'), source_evidence: NOTE },
      { entity_name: 'カシオ F-91W', model: 'F-91W-1', value: 3_000, source_url: W('Casio_F-91W', 'en'), source_evidence: NOTE },
    ],
  },
  {
    category: 'watch',
    template_key: 'min_price',
    question_text: '国内の参考小売価格が最も安い腕時計はどれ？',
    comparison: watchMsrp,
    explanation: 'G-SHOCKのスクエアモデルは1万円台。月面で使われたスピードマスターは100万円を超える。',
    options: [
      { entity_name: 'カシオ G-SHOCK', model: 'DW-5600E', value: 13_000, source_url: W('G-Shock', 'en'), source_evidence: NOTE },
      { entity_name: 'タグ・ホイヤー カレラ', model: 'クロノグラフ', value: 700_000, source_url: W('TAG_Heuer', 'en'), source_evidence: NOTE },
      { entity_name: 'オメガ スピードマスター プロフェッショナル', model: '310.30.42.50.01.001', value: 1_100_000, source_url: W('Omega_Speedmaster', 'en'), source_evidence: NOTE },
    ],
  },
  {
    category: 'art',
    template_key: 'max_auction',
    question_text: '最も高額で落札された絵画はどれ？',
    comparison: auction,
    explanation: '「サルバトール・ムンディ」は2017年に約4.5億ドルで落札され、オークションの史上最高額となった。',
    options: [
      { entity_name: 'レオナルド・ダ・ヴィンチ「サルバトール・ムンディ」', model: '2017年 落札', value: 450_312_500, source_url: W('Salvator_Mundi_(Leonardo)', 'en'), source_evidence: NOTE },
      { entity_name: 'パブロ・ピカソ「アルジェの女たち（バージョンO）」', model: '2015年 落札', value: 179_365_000, source_url: W("Les_Femmes_d'Alger", 'en'), source_evidence: NOTE },
      { entity_name: 'フィンセント・ファン・ゴッホ「医師ガシェの肖像」', model: '1990年 落札', value: 82_500_000, source_url: W('Portrait_of_Dr._Gachet', 'en'), source_evidence: NOTE },
    ],
  },
  {
    category: 'art',
    template_key: 'max_auction',
    question_text: '最も高額で落札された作品はどれ？',
    comparison: auction,
    explanation: '世界的に有名な北斎の「神奈川沖浪裏」は版画（複数刷られた作品）のため、1点ものの絵画とは桁が違う。',
    options: [
      { entity_name: 'アンディ・ウォーホル「Shot Sage Blue Marilyn」', model: '2022年 落札', value: 195_040_000, source_url: W('Shot_Marilyns', 'en'), source_evidence: NOTE },
      { entity_name: 'エドヴァルド・ムンク「叫び」（パステル）', model: '2012年 落札', value: 119_922_500, source_url: W('The_Scream', 'en'), source_evidence: NOTE },
      { entity_name: '葛飾北斎「神奈川沖浪裏」（木版画）', model: '2023年 落札', value: 2_760_000, source_url: W('The_Great_Wave_off_Kanagawa', 'en'), source_evidence: NOTE },
    ],
  },
  {
    category: 'architecture',
    template_key: 'oldest',
    question_text: '最も古い時代に建てられた建造物はどれ？',
    comparison: completed,
    explanation: 'クフ王のピラミッドは紀元前2560年頃。パルテノン神殿より2,000年以上古い。',
    options: [
      { entity_name: 'クフ王のピラミッド', value: -2560, source_url: W('Great_Pyramid_of_Giza', 'en'), source_evidence: NOTE },
      { entity_name: 'パルテノン神殿', value: -432, source_url: W('Parthenon', 'en'), source_evidence: NOTE },
      { entity_name: 'コロッセオ', value: 80, source_url: W('Colosseum', 'en'), source_evidence: NOTE },
    ],
  },
  {
    category: 'architecture',
    template_key: 'newest',
    question_text: '最も新しく建てられた建造物はどれ？',
    comparison: completed,
    explanation: '大阪城天守閣は豊臣期の城を模して1931年に再建されたもの。見た目は古くても東京タワー（1958年）より古いのは天守閣の方。',
    options: [
      { entity_name: '東京スカイツリー', value: 2012, source_url: W('東京スカイツリー'), source_evidence: NOTE },
      { entity_name: '東京タワー', value: 1958, source_url: W('東京タワー'), source_evidence: NOTE },
      { entity_name: '大阪城 天守閣（現天守）', value: 1931, source_url: W('大阪城'), source_evidence: NOTE },
    ],
  },
  {
    category: 'architecture',
    template_key: 'oldest',
    question_text: '現在の建物が最も古いのはどれ？',
    comparison: completed,
    explanation: '金閣（舎利殿）は1950年の焼失後、1955年に再建された。姫路城大天守は1609年完成で現存。',
    options: [
      { entity_name: '姫路城 大天守', value: 1609, source_url: W('姫路城'), source_evidence: NOTE },
      { entity_name: '清水寺 本堂', value: 1633, source_url: W('清水寺'), source_evidence: NOTE },
      { entity_name: '金閣（鹿苑寺 舎利殿）', value: 1955, source_url: W('鹿苑寺'), source_evidence: NOTE },
    ],
  },
  {
    category: 'architecture',
    template_key: 'oldest',
    question_text: '最も古い時代に完成した建造物はどれ？',
    comparison: completed,
    explanation: 'ロンドンの時計塔（エリザベス・タワー）は1859年完成。エッフェル塔より30年古い。',
    options: [
      { entity_name: 'エリザベス・タワー（ビッグ・ベン）', value: 1859, source_url: W('Big_Ben', 'en'), source_evidence: NOTE },
      { entity_name: 'エッフェル塔', value: 1889, source_url: W('Eiffel_Tower', 'en'), source_evidence: NOTE },
      { entity_name: 'エンパイア・ステート・ビルディング', value: 1931, source_url: W('Empire_State_Building', 'en'), source_evidence: NOTE },
    ],
  },
  {
    category: 'architecture',
    template_key: 'newest',
    question_text: '最も新しい時代に完成した建造物はどれ？',
    comparison: completed,
    explanation: 'タージ・マハルは1653年頃の完成。ピサの斜塔（1372年）やノートルダム大聖堂（1345年）よりずっと新しい。',
    options: [
      { entity_name: 'タージ・マハル', value: 1653, source_url: W('Taj_Mahal', 'en'), source_evidence: NOTE },
      { entity_name: 'ピサの斜塔', value: 1372, source_url: W('Leaning_Tower_of_Pisa', 'en'), source_evidence: NOTE },
      { entity_name: 'ノートルダム大聖堂（パリ）', value: 1345, source_url: W('Notre-Dame_de_Paris', 'en'), source_evidence: NOTE },
    ],
  },
  // ---- 以下は管理画面の審査キュー確認用（未公開） ----
  {
    status: 'PENDING_REVIEW',
    category: 'car',
    template_key: 'max_price',
    question_text: '発売当時の新車価格が最も高かった車はどれ？',
    comparison: carMsrp,
    explanation: '3代目センチュリーは1,960万円。軽自動車ミラ イースの20倍以上。',
    options: [
      { entity_name: 'トヨタ センチュリー', model: 'UWG60 (2018)', value: 19_600_000, source_url: W('トヨタ・センチュリー'), source_evidence: NOTE },
      { entity_name: 'トヨタ クラウン', model: '220系 (2018)', value: 4_606_000, source_url: W('トヨタ・クラウン'), source_evidence: NOTE },
      { entity_name: 'ダイハツ ミラ イース', model: 'LA350S (2017)', value: 842_400, source_url: null, source_evidence: '出典未確認' },
    ],
  },
  {
    status: 'PENDING_REVIEW',
    category: 'architecture',
    template_key: 'oldest',
    question_text: '最も古いものは？（比較条件不一致の検出例）',
    comparison: completed,
    explanation: '着工年と完成年が混在しているため、自動検証で比較条件不一致として検出される例。',
    options: [
      { entity_name: 'サグラダ・ファミリア', value: 1882, source_url: W('Sagrada_Família', 'en'), source_evidence: '着工年' },
      { entity_name: '自由の女神像', value: 1886, source_url: W('Statue_of_Liberty', 'en'), source_evidence: NOTE },
      { entity_name: 'エッフェル塔', value: 1889, source_url: W('Eiffel_Tower', 'en'), source_evidence: NOTE },
    ],
  },
];

/** 開発用：公開済みの公式サンプル問題を競技用（ランクマッチ）にも承認する */
function markSeedRankedEligible(db: DB) {
  db.prepare(
    `UPDATE question_versions SET ranked_eligible = 1 WHERE review_status = 'PUBLISHED'
       AND question_id IN (SELECT id FROM questions WHERE origin = 'dev_seed')`,
  ).run();
}

export function seedIfEmpty(db: DB) {
  ensureTaxonomy(db);
  const existing = get(db, 'SELECT COUNT(*) AS n FROM questions');
  if (existing && existing.n > 0) {
    // 旧バージョンで作成したDB向け：競技承認済みが1問もなければサンプルを承認する
    if (!get(db, 'SELECT 1 FROM question_versions WHERE ranked_eligible = 1 LIMIT 1')) markSeedRankedEligible(db);
    return false;
  }
  for (const q of SEED_QUESTIONS) {
    const { status = 'PUBLISHED', ...input } = q;
    // 比較条件不一致の検出例：1件目だけ year_basis を変えた事実として登録する
    if (input.question_text.includes('比較条件不一致')) {
      const { version_id } = createQuestion(db, input, { origin: 'dev_seed', status, assetsApproved: true, reviewer: 'seed' });
      db.prepare(
        `UPDATE entity_facts SET comparison_context = ? WHERE id = (
           SELECT fact_id FROM question_options WHERE question_version_id = ? AND display_order = 0)`,
      ).run(JSON.stringify({ ...completed, year_basis: 'construction_start' }), version_id);
      continue;
    }
    createQuestion(db, input, { origin: 'dev_seed', status, assetsApproved: true, reviewer: 'seed' });
  }
  markSeedRankedEligible(db);
  return true;
}
