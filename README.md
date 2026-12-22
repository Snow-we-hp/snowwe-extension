# Snow-we スカウト拡張機能

候補者プロフィールからパーソナライズ文を作り、スカウトの送信を自動で記録する Chrome 拡張機能。

## 新しいメンバーに入れるとき

[写真つきのセットアップガイド](https://claude.ai/artifact/VJYuqvB7wNud8g3ZScMU4j)（新しく入った人が一人で進められる）か、[docs/新メンバー導入手順.md](docs/新メンバー導入手順.md) の順に進める。担当者名の登録は不要で、会社の Google アカウントでログインすると、
メールアドレスの @ の前のローマ字から自動で決まる（例: @ の前が taichi で始まるなら「たいち」）。
Claude API キーとスプレッドシート連携の URL・シークレットも、ログインすると会社の共有設定（Supabase の extension_shared_config）から自動で入る。

## 機能を足したら（お知らせと使い方）

機能を足したり変えたりしたら、次の3つを一緒にやる（`node tools/test_whats_new.mjs` が書き忘れを止める）。

1. `manifest.json` の version の**2つ目の数字**を上げる（1.101.0 → 1.102.0）。直しだけなら3つ目（1.101.0 → 1.101.1）で、2・3は要らない
2. `whats-new.js` の先頭にお知らせを1件足す（タイトル・ひとこと・できるようになったこと・使い方の手順・開くタブ・使い方の項目）。新しい版が届くと、パネルの上に出る（「あとで」は今回だけ、「もう表示しない」で二度と出ない）
3. `guide.js` の使い方（右上の「?」）の、そのタブの説明を直す

## 開発時のテスト

Node.js 22 が入っていれば、追加の依存関係や本番の認証情報なしでロジックテストを実行できます。

```bash
( for test_file in tools/test_*.mjs; do node "$test_file" || exit 1; done )
```

GitHub Actions（Extension CI）でも、PRの作成・更新、mainへのpush、手動実行時に構文検査と同じテストを行います。実際の求人媒体での操作・送信・API連携を試すブラウザテストではないため、媒体ごとの事前診断などは別途確認してください。

## 更新

フォルダの中の `update.command`（Mac）／`update.bat`（Windows）を実行する。
手元のファイルが新しくなると、拡張機能は30分以内に自分で読み込み直す（すぐ反映したいときは
`chrome://extensions` で「Snow-we」の ↻ を押す）。

## 旧リポジトリ（taichi536/project1）から読み込んでいる人

project1 は非公開になり、そこからは更新できなくなった。下の1行を1回だけ実行すると、
**今と同じフォルダのまま**取得先をこのリポジトリに切り替える（拡張機能の設定・記録はそのまま残る）。

Mac（ターミナルに貼り付けて Enter）:

```
curl -fsSL https://raw.githubusercontent.com/Snow-we-hp/snowwe-extension/main/migrate.sh | bash
```

Windows（PowerShell に貼り付けて Enter）:

```
powershell -ExecutionPolicy Bypass -Command "irm https://raw.githubusercontent.com/Snow-we-hp/snowwe-extension/main/migrate.ps1 | iex"
```

## 自動更新（1回だけ設定）

設定すると、1時間ごとに自動で最新版になる（引っ越しがまだなら一緒に行う）。

Mac（ターミナルに貼り付けて Enter。途中で「デスクトップフォルダ内のファイルにアクセス」と出たら【許可】）:

```
curl -fsSL https://raw.githubusercontent.com/Snow-we-hp/snowwe-extension/main/autoupdate/install-mac.sh | bash
```

Windows（PowerShell に貼り付けて Enter）:

```
powershell -ExecutionPolicy Bypass -Command "irm https://raw.githubusercontent.com/Snow-we-hp/snowwe-extension/main/autoupdate/install-windows.ps1 | iex"
```

Mac は、許可の無い裏の処理がデスクトップのファイルを書き換えるのを止めるため、
「Snow-we 自動更新」アプリを作って、そのアプリに1回だけ許可を出してもらう。動いた記録は
`~/Library/Logs/snowwe-update.log`（Windows は `%LOCALAPPDATA%\snowwe\update.log`）。

## 最低バージョン

`min-version.json` の `min` より古い版は、スカウトの送信ボタンを押すと止まり、更新を促す。
