// 新機能のお知らせ（パネルの上に出す）。新しいものを上に足す。
//
// 機能を足したり変えたりして manifest.json の version を上げたら、ここに1件足す（tools/test_whats_new.mjs が確かめる）。
// あわせて guide.js の使い方も直す。guide にはお知らせから飛ぶ使い方の項目（guide.js の id）を書く。
//
// id: 変えない一意の名前（「もう表示しない」の記録に使う）
// version: この機能が入った版
// tab: 「使ってみる」で開くタブ（generate / suggest / screening / chat / settings）。無ければ省く
const WHATS_NEW = [
  {
    id: '2026-12-chat-bot',
    version: '1.101.0',
    date: '2026-12-06',
    title: '相談タブが Slack のボットとつながりました',
    summary: 'Scout・スカウトの数字・ポジション・社内資料を調べて答えます。開いている候補者は自動で読み込みます。',
    points: [
      'Slack の「Snow-we アシスタント」と同じしくみで答えます（Scout・スカウトの数字・ポジション・共有ドライブ・Slack を調べます）',
      '媒体で候補者を開いていれば、その人を前提に答えます。「読み込む」ボタンは要りません',
      '「合うポジション」「刺さる訴求」「Scout に登録済み？」「似た人の返信傾向」はボタン1つで聞けます',
      '自分の API キーは使いません（費用は会社のボットの予算から）',
    ],
    steps: [
      '媒体で候補者のプロフィールを開く',
      'パネルの「相談」タブを開く',
      '下のボタンを押すか、質問を書いて送信する',
    ],
    tab: 'chat',
    guide: 'chat',
  },
  {
    id: '2026-12-usage-and-login',
    version: '1.98.7',
    date: '2026-12-06',
    title: '右上に AI の利用額、ログインで設定が自動で入るように',
    summary: '自分と全社の今日・今月の利用額が見えます。新しく入った人は、ログインするだけで担当者名と API キーが入ります。',
    points: [
      '右上に、自分（このPC）と全社の今日・今月の AI 利用額を出します。上限の8割で黄、上限で赤になります',
      '会社の Google アカウントでログインすると、担当者名と Claude API キーが自動で入ります',
      '設定タブの API キーを「キーを表示」「コピー」できるようになりました',
    ],
    steps: [
      '右上の利用額を押すと、設定タブの「利用額の上限」へ移ります',
    ],
    tab: 'settings',
    guide: 'settings',
  },
];

if (typeof module !== 'undefined' && module.exports) module.exports = { WHATS_NEW };
