<!-- from the brand asset pack (crunch-code-brand-assets.zip, 2026-11-29). The files it names live in web/assets/branding/ (icon/, logo/); the mascot sticker was not taken in. -->

# Crunch Code — Brand Guidelines

Status: 初期ブランド案（採用判断・権利条件はプロジェクトオーナーが決定）

## 1. ブランドの核

- プロダクト名: **Crunch Code**
- タグライン: **CODE · COMBO · CRUNCH**
- 英語コピー（提案）: **Turn AI coding into play.**
- 日本語コピー: **AI開発を、遊びに変える。**
- デザインテーマ: **INK × PIXEL × CRUNCH** + SPIRAL

Crunch Code は、独自のエージェント実行と外部ハーネス連携、オーケストレーションを、ゲーム的な体験と融合させる AI 開発ハーネス。打鍵コンボ、ドリル、思考の星座、ツールカード、PARTY / RAID などによって待ち時間を楽しくする。一般的な無機質な AI 開発ツールのブランドに寄せず、ゲームのタイトルロゴのような個性を保つ。

- INK: 黒い絵の具と手描き文字、自由な創造性。
- PIXEL: ドット絵の夜汐くじらとゲームUI。
- CRUNCH: 破砕、コンボ、爽快感。
- SPIRAL: 夜汐の瞳、AIの思考と探究。

## 2. 原版アセット（透過 PNG、生成時の原本を変更せず収録）

| ファイル（リポジトリ内のパス） | サイズ | 用途 |
|---|---:|---|
| `web/assets/branding/icon/crunch-icon.png` | 1254 × 1254 | メインエンブレム、起動画面、SNS、GitHub Organization、ステッカー |
| `web/assets/branding/icon/crunch-icon-minimal.png` | 1254 × 1254 | favicon、PWA、タスクバー、コンパクトUIの原版 |
| `web/assets/branding/logo/crunch-logo.png` | 2172 × 724 (3:1) | README、公式サイト、タイトル画面、紹介動画 |
| （リポジトリ未収録: `mascot/crunch-mascot-yaseki.png`） | 1254 × 1254 | GUILD、SHOP、紹介、SNS、ステッカー用の原案（ブランドパック内の参考アセット。リポジトリには未取り込み） |

サイズ別のアイコンは `web/assets/branding/icon/`（`icon-16.png`〜`icon-512.png`、`icon-maskable-512.png`、`apple-touch-icon.png`、`favicon.ico`）および Windows デスクトップ版用の `desktop/icons/`（`32x32.png`・`128x128.png`・`256x256.png`・`icon.png`・`icon.ico`）に配置している。

### Main Icon — メインアイコン
黒い絵の具の塊をキャンバスとし、白い筆文字 C で Crunch の頭文字を表現。中央のシアンの螺旋は夜汐の瞳と AI の思考・探究を表す。外周のピクセル片はデジタルとゲームの融合、シアンの三本線はマフラーの意匠、HUD 風の弧は解析・演算のイメージ。白い外周線と筆のかすれを含む装飾的な原版で、大きめの表示向け。

### Minimal Icon — 簡略アイコン
黒い絵の具、太い白い C、シアンの螺旋という核に絞ったもの。原案の印象に近く、小さなアプリアイコン向き。サイズ別 PNG / ICO はこの原版から生成した。16px 等の視認性は実機で確認し、必要なら螺旋の巻き数を減らすなど専用版を検討する。

### Primary Logo — メインロゴ
黒い絵の具に、筆文字の Crunch Code を載せる。最初の C と Code は白、r/u/n/c/h は赤/橙/黄/緑/シアン。最初の C の内側に螺旋。Code の上から夜汐が覗き込み、両手でロゴに触れる構図。夜汐はグレースケール中心で、瞳・髪の先端・マフラーにシアンを残す。文字はブラシ、キャラはピクセルという異なる質感を意図的に融合する。比率を維持し、キャラや飛沫を切らない。

### Mascot Emblem — 夜汐くじら
読み: やせきくじら / Yaseki Kujira。白髪とシアンの毛先、褐色の肌、螺旋の瞳、濃紺の大きなマフラー、白いダッフルコート、腕の円形マーク・シアンの四角パッチが特徴。ステッカー版はピクセルアート、背後のデジタル螺旋、悪戯っぽい表情。既存キャラクターシステムやモデル別キャラ割当を置き換えるための一式スプライトではない。既存の表情・戦闘・カットイン画像は保持する。

## 3. 推奨カラー

画像の実ピクセル値を厳密に規定するものではなく、今後の UI / CSS 用の推奨値。

| 名称 | HEX | 役割 |
|---|---|---|
| Abyss Ink | `#101015` | 黒い絵の具 / 暗いベース |
| Pure White | `#FFFFFF` | C、Code、文字 |
| Spiral Cyan | `#00E5FF` | 螺旋、アクセント |
| Deep Ocean | `#0D2B4D` | 深海の濃紺 |
| Rush | `#FF3948` | r / 赤 |
| Upgrade | `#FF8C32` | u / 橙 |
| Novelty | `#FFE34D` | n / 黄 |
| Combo | `#36D66B` | c / 緑 |

文字ごとの意味付け（提案、既存仕様ではない）: C = Creation（創造）、r = Rush（勢い）、u = Upgrade（成長）、n = Novelty（発見）、c = Combo（達成感）、h = Hyperfocus（没入）。h は Spiral Cyan を使用。実際のコンボ判定や色分けの仕様変更を要求するものではない。

## 4. 使用上の注意

- 透過PNGの黒い絵の具は絵柄そのもの。黒を一律透明化しない。
- 明暗両テーマで視認性を確認する。黒い背景では必要に応じて配置側にコントラストのある面を設ける。
- ロゴは縦横比を固定し、CSSでは `object-fit: contain` を基本とする。
- 元画像を繰り返し縮小・拡大しない。サイズ別 PNG は原版から生成済み。
- 読み込みや実行をロゴ演出で待たせない。演出の無効化、CALM / reduced motion、既存の音量設定を尊重する。
- マスコットの画像に文字情報が含まれないため、必要に応じて適切な alt を付ける。装飾のみなら空の alt を使用する。

## 5. 今後の展開（未作成・提案）

- マスコットなしロゴ、単色ロゴ、SVGのベクター原版、アニメーションロゴ。
- 起動演出: 黒い絵の具が着弾 → 白い C を描く → 螺旋が光る → カラフルな文字が現れる。起動処理と並行で、スキップ可能にする。
- 夜汐の追加衣装、カットイン、ARENAテーマ、エフェクト/サウンド、Founder's Edition、スポンサーエンブレム。
- ハーネスのコア機能を制限するより、外観や公式アセットを追加コンテンツにする収益化の選択肢。
- コードとブランド/IPの利用条件を分ける案は未確定。LICENSE や商標表示を自動生成・変更しない。類似ブランドの一次調査では Crunchyroll（C・瞳・Crunch）、Ubisoft（螺旋）、Dreamcast（青い螺旋）、既存の CrunchCode 名称等が注意点として挙がったが、正式な商標調査・クリアランスは未実施。
