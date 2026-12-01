# MIST (StreamLens) — マルチサイト・プロキシ＆メディアビューア

動画サイトの HLS / MP4 ストリーミング抽出・再生・保存、および漫画・画像・小説サイトのサーバープロキシ経由閲覧（Base64 画像変換）に対応したフルスタック Web アプリケーションです。  
**Node.js / Express（Render / Vercel / ローカル）** と **Google Apps Script（GAS Web アプリ）** の両方の実行環境に対応しています。

---

## 目次

- [主な機能](#主な機能)
- [対応サイト一覧（全16サイト）](#対応サイト一覧全16サイト)
- [ディレクトリ構成（中身）](#ディレクトリ構成中身)
- [環境変数・スクリプトプロパティ](#環境変数スクリプトプロパティ)
- [デプロイ手順](#デプロイ手順)
  - [1. Render へのデプロイ（推奨）](#1-render-へのデプロイ推奨)
  - [2. Google Apps Script (GAS) へのデプロイ](#2-google-apps-script-gas-へのデプロイ)
  - [3. Vercel へのデプロイ](#3-vercel-へのデプロイ)
- [ローカル開発・ビルドコマンド](#ローカル開発ビルドコマンド)
- [Cloudflare 保護サイト（NukiBooks など）が不安定な場合](#cloudflare-保護サイトnukibooks-などが不安定な場合)

---

## 主な機能

- **動画ストリーミング抽出＆ブラウザ再生**: HLS (`.m3u8`) / MP4 ストリームをサーバー側で抽出し、内蔵プレイヤー (`hls.js`) で再生・MP4 ダウンロード（バックグラウンドキュー対応）が可能です。
- **漫画・画像ギャラリー閲覧**: 画像 URL やサムネイルをサーバー側で取得し、Base64 Data URL に変換して配信するため、クライアントからの直接アクセスを避けつつ安全に閲覧・一括保存できます。
- **小説リーダー＆マルチ形式保存**: 挿絵の Base64 埋め込みを含め、TXT / HTML / EPUB / Markdown 形式での保存に対応しています。
- **ログインゲート＆セキュリティ対策**:
  - 初回表示は学習ポータル画面（認証ゲート）となっており、認証成功後にメイン機能へアクセスできます。
  - セッションは署名付きトークンで管理され、外部リクエストには SSRF 対策（プライベート IP・ローカルホスト遮断）を適用しています。
- **GAS 完全互換ビルド**: 単一ページ構成 (`gas/Index.html`) と ES2017 準拠のサーバーバンドル (`gas/Code.gs`) を自動生成し、Node.js 版と同等の UI・機能を GAS 上でも動作させられます。

---

## 対応サイト一覧（全16サイト）

| カテゴリ | サイト名 | 対象ドメイン / 概要 |
| --- | --- | --- |
| **VIDEO** | **MissAV** | `missav.ws` — ジャンル・検索・HLS/HTML5抽出・MP4保存 |
| **VIDEO** | **XVideos** | `xvideos.com` — 新着・検索・HLS/MP4抽出・保存 |
| **VIDEO** | **Jable.tv** | `jable.tv` — 最新作品・検索・HLS抽出・MP4保存 |
| **VIDEO** | **XSZ-AV** | `jp.xsz-av.com` — 一覧・検索・ストリーム再生・MP4保存 |
| **VIDEO** | **Twrank** | `twrank.net` — Twitter動画保存ランキング（日間・週間・月間・新着） |
| **VIDEO** | **Pornhub** | `jp.pornhub.com` — 動画一覧・検索・HLS抽出・保存 |
| **VIDEO** | **njavtv** | `njavtv.com` — ジャンル・検索・HLS抽出・MP4ダウンロードキュー |
| **MANGA** | **momon-ga** | `momon-ga.com` — 漫画・同人誌（作家別・人気・検索・Base64閲覧） |
| **MANGA** | **Hitomi.la** | `hitomi.la` — 日本語同人誌・漫画・CG（新着・人気・検索・Base64閲覧） |
| **MANGA** | **NukiBooks** | `nukibooks.com` — 漫画・同人誌・CG（ランキング・人気・検索・Base64閲覧） |
| **MANGA** | **MangaRaw** | `mangaraw.co.uk` — 漫画（最新更新・ランキング・ジャンル・検索・全ページBase64閲覧） |
| **IMAGE** | **虹画像** | `niji-gazo.com` — 動画ストリーム再生・記事内画像 Base64 ギャラリー |
| **IMAGE** | **ぱしゃりずむ** | `pashalism.com` — まとめ記事・カテゴリー・検索・Base64 閲覧 |
| **IMAGE** | **エロプル** | `eropuru.com` — 特集・ジャンル・作品ギャラリー Base64 表示 |
| **NOVEL** | **エチケン** | `h-ken.net/txt` — 小説ランキング・検索・挿絵Base64対応・各種形式保存 |
| **NOVEL** | **みんなのエッチ体験** | `min-h.com` — 体験談検索・閲覧・挿絵Base64埋込付き保存 |

---

## ディレクトリ構成（中身）

```text
.
├── server.ts                  # Node.js / Express 本番・開発エントリーポイント (PORT=3000)
├── api/
│   └── index.ts               # Vercel Serverless Functions エントリーポイント
├── src/
│   ├── App.tsx                # フロントエンド全体状態管理・ルートコンポーネント
│   ├── types.ts               # サイト・動画・漫画・小説・ダウンロードキューの型定義
│   ├── components/            # UI コンポーネント群
│   │   ├── StudyPortal.tsx    #   認証ゲート画面
│   │   ├── PortalView.tsx     #   16サイト選択ポータル
│   │   ├── SiteBrowserView.tsx#   一覧・検索・ジャンルブラウザ
│   │   ├── HlsPlayer.tsx      #   HLS / MP4 プレイヤー
│   │   ├── MangaReader.tsx    #   漫画・画像 Base64 リーダー
│   │   ├── NovelReader.tsx    #   小説リーダー・エクスポート
│   │   ├── DownloadsView.tsx  #   ダウンロードキュー・履歴管理
│   │   └── ...                #   AgeGate / TermsGate / CloudflareNotice
│   ├── hooks/
│   │   └── useDownloadManager.ts # HLS セグメント結合・ダウンロード管理
│   ├── utils/
│   │   ├── apiBase.ts         #   API ベース URL 解決
│   │   └── gasTransport.ts    #   Node.js fetch / GAS google.script.run 切替＋画像マイクロバッチ
│   ├── server/                # Node.js バックエンドモジュール群
│   │   ├── app.ts             #   Express API ルーター（認証・各サイトプロキシ・DL管理）
│   │   ├── fetcher.ts         #   HTTP クライアント・FlareSolverr 連携・Base64 変換
│   │   ├── extractor.ts       #   共通 HTML/HLS 抽出パーサー
│   │   ├── site_parsers.ts    #   各サイト向け HTML/XML パーサー
│   │   ├── missav_resolver.ts #   MissAV / Recombee / 123av / javgg リゾルバ
│   │   ├── hitomi_resolver.ts #   Hitomi.la データ・画像URL解決
│   │   ├── mangaraw_resolver.ts # MangaRaw API/ページ解決
│   │   ├── hls_downloader.ts  #   HLS セグメント解析・結合ストリーミング
│   │   ├── download_jobs.ts   #   サーバー側ダウンロードジョブ管理
│   │   ├── cache.ts           #   メモリ LRU キャッシュ
│   │   ├── security.ts        #   SSRF 防止 URL/IP バリデーション
│   │   └── http_bridge.py     #   Python HTTP ブリッジ（任意利用）
│   └── gas/                   # Google Apps Script 向けバックエンド実装
│       ├── index.ts           #   GAS 公開関数エントリーポイント
│       ├── gas_server.ts      #   GAS 版サーバーハンドラ（google.script.run 対応）
│       ├── gas_fetcher.ts     #   UrlFetchApp / fetchAll 並列取得・キャッシュ・リトライ
│       ├── gas_cache.ts       #   CacheService チャンク分割ラッパー
│       ├── gas_security.ts    #   GAS 用 SSRF バリデーション
│       └── polyfills.ts       #   Node API / Fetch / Crypto / URL ポリフィル (ES2017互換)
├── gas/                       # ビルド済み GAS 配布物（そのまま GAS エディタへコピー可能）
│   ├── Code.gs                #   GAS サーバーコード (ES2017・ASCII安全化済み)
│   ├── Index.html             #   単一 HTML 化されたフロントエンド (Vite single-file)
│   └── appsscript.json        #   GAS マニフェスト (V8 / Asia/Tokyo)
├── gas-sim/                   # ローカルで GAS 実行環境を検証するシミュレータ
├── scripts/
│   ├── build-gas.ts           #   gas/Code.gs と gas/Index.html を生成・AST/Unicode検証
│   └── test-gas.ts            #   GAS ビルド結果の自動テストスイート
├── render.yaml                # Render Blueprint デプロイ設定
├── vercel.json                # Vercel ルーティング・Functions 設定
├── package.json
└── .env.example
```

---

## 環境変数・スクリプトプロパティ

Node.js 版（Render / Vercel / ローカル）は **環境変数**、GAS 版は GAS エディタの **スクリプト プロパティ** に設定します。

| キー名 | 必須 | 説明 |
| --- | --- | --- |
| `SESSION_SECRET` | 推奨 | 認証トークン署名用のランダム文字列（未設定時は起動ごとに自動生成、Render の Blueprint では自動発行されます） |
| `APP_PASSWORD_HASH` | 推奨 | ログイン用パスワードの PBKDF2 ハッシュ（形式: `pbkdf2$10000$<saltHex>$<hashHex>`） |
| `FLARESOLVERR_URL` | 任意 | Cloudflare 突破用の FlareSolverr エンドポイント URL（例: `https://your-flaresolverr.example/v1`） |
| `DISABLE_PYTHON_BRIDGE` | 任意 | `true` にすると Node.js 版で `http_bridge.py` を使用せず Node 側 fetch のみで通信します |
| `NODE_VERSION` | Render用 | Render で使用（`render.yaml` では `22.22.0` を指定済み） |

---

## デプロイ手順

### 1. Render へのデプロイ（推奨）

リポジトリ内の [`render.yaml`](./render.yaml) を使ってそのまま Web Service としてデプロイできます。Cloudflare 対策や動画の HLS/MP4 ダウンロード、安定性において最も推奨される環境です。

#### 手順 A: Blueprint から自動設定でデプロイする（簡単）
1. このリポジトリを GitHub にプッシュします。
2. [Render ダッシュボード](https://dashboard.render.com/) にログインし、**New +** → **Blueprint** を選択します。
3. 対象の GitHub リポジトリを接続します。
4. `render.yaml` が自動で読み込まれるため、必要に応じて環境変数（`APP_PASSWORD_HASH`、`FLARESOLVERR_URL` など）を入力し、**Apply** をクリックしてデプロイを開始します。

#### 手順 B: Web Service として手動作成する場合
1. Render ダッシュボードで **New +** → **Web Service** を選び、GitHub リポジトリを接続します。
2. 各設定値を以下のように入力します：
   - **Runtime**: `Node`
   - **Build Command**: `npm install --include=dev && npm run build`
   - **Start Command**: `npm start`
   - **Health Check Path**: `/api/health`
3. **Environment Variables** に以下を追加します：
   - `NODE_ENV` = `production`
   - `NODE_VERSION` = `22.22.0`
   - `SESSION_SECRET` = 任意のランダム文字列
   - （任意）`APP_PASSWORD_HASH` / `FLARESOLVERR_URL`
4. **Create Web Service** をクリックするとビルドと起動が行われます。

> **注意**: ビルド時には `vite` や `tsx` などの devDependencies が必要なため、Build Command は必ず `npm install --include=dev && npm run build`（または `NODE_ENV` をビルド時だけ dev 扱いにする構成）にしてください。

---

### 2. Google Apps Script (GAS) へのデプロイ

リポジトリ内の `gas/` フォルダに事前ビルド済みのファイルが含まれているため、そのまま GAS エディタへ貼り付けて公開できます。ソースを変更した場合は先に `npm run build:gas` を実行してください。

#### 手順
1. [Google Apps Script](https://script.google.com/) を開き、**新しいプロジェクト** を作成します。
2. 左側のプロジェクト設定（歯車アイコン）を開き、**「appsscript.json」マニフェスト ファイルをエディタで表示する** にチェックを入れます。
3. エディタに以下の3ファイルをコピー＆ペーストします：
   - `コード.gs`（または `Code.gs`）← リポジトリの `gas/Code.gs` の内容をすべて貼り付け
   - HTML ファイルを追加し、ファイル名を **`Index`**（`Index.html`）にして `gas/Index.html` の内容をすべて貼り付け
   - `appsscript.json` ← リポジトリの `gas/appsscript.json` の内容で置き換え
4. （任意）プロジェクト設定 → **スクリプト プロパティ** に `SESSION_SECRET`、`APP_PASSWORD_HASH`、`FLARESOLVERR_URL` などを追加します。
5. 右上の **デプロイ** → **新しいデプロイ** をクリックします。
6. 種類の選択で **ウェブアプリ** を選び、次のように設定します：
   - **次のユーザーとして実行**: `自分`
   - **アクセスできるユーザー**: `全員`（自分のみ使う場合は `自分のみ` でも可）
7. **デプロイ** をクリックし、表示されたウェブアプリ URL からアクセスします。初回実行時は Google アカウントの承認画面が表示されます。

> **GAS の仕様上の注意**:
> - `gas/Index.html` と `gas/Code.gs` を書き換えたまま手動編集すると構文や ASCII エスケープが崩れるため、変更時は必ず `npm run build:gas` で生成したファイルを貼り付けてください。
> - `UrlFetchApp` の仕様上、長時間の巨大な HLS→MP4 サーバー結合処理や一部の大容量レスポンスはタイムアウト・サイズ制限を受ける場合があります。

---

### 3. Vercel へのデプロイ

[`vercel.json`](./vercel.json) と [`api/index.ts`](./api/index.ts) が用意されているため、Vercel にもデプロイ可能です。

1. Vercel ダッシュボードで **Add New...** → **Project** を選択し、GitHub リポジトリをインポートします。
2. Framework Preset / Build Command は `vercel.json` の設定（`npm run build` / 出力先 `dist`）が適用されます。
3. Environment Variables に `SESSION_SECRET` や必要に応じて `APP_PASSWORD_HASH` / `FLARESOLVERR_URL` を設定して **Deploy** します。

> **補足**: Vercel Serverless Functions は実行時間上限（設定値 `maxDuration: 60` 秒）および揮発性ファイルシステムのため、バックグラウンドの長尺ダウンロードジョブ等は Render 版の利用を推奨します。

---

## ローカル開発・ビルドコマンド

Node.js v20〜22 環境を推奨します。

```bash
# 依存パッケージのインストール
npm install

# 環境変数ファイルをコピーして必要に応じて編集
cp .env.example .env

# 開発サーバー起動 (http://localhost:3000)
npm run dev

# 本番用フロントエンドビルド (dist/ に出力)
npm run build

# 本番サーバー起動 (dist/ を配信しつつ /api/* を実行)
npm start

# TypeScript 型チェック
npm run lint

# GAS 用ファイル (gas/Code.gs, gas/Index.html) のビルド＆構文/Unicode検査
npm run build:gas

# GAS ビルドの自動テスト実行
npm run test:gas

# ローカル GAS シミュレータ起動
npm run sim:gas
```

---

## Cloudflare 保護サイト（NukiBooks など）が不安定な場合

GAS 版では `UrlFetchApp` が Google 側の共有 IP 経由でリクエストするため、Cloudflare 保護のあるサイト（例: `nukibooks.com`）では時間帯や経由サーバーによって閲覧できる場合と認証（403）で弾かれる場合があります。  
リトライ・ヘッダー補強・キャッシュ延命を実装していますが、安定して閲覧したい場合は以下のいずれかをご利用ください：

1. アプリ内の **設定（接続設定）** 画面で、通常ブラウザで該当サイトを開いた際の `cf_clearance` を含む **Cookie** と同じ **User-Agent** を入力する
2. 自身で用意した **FlareSolverr** の URL を環境変数 / スクリプトプロパティ / アプリ設定の `FLARESOLVERR_URL` に設定する
3. **Render 版** としてデプロイして利用する
