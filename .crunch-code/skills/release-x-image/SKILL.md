---
name: release-x-image
description: Crunch Code の版を node scripts/release.mjs で作ったあと、X への告知に使う日英の画像を作る。リリースノートから画像生成用の文と素材を揃え、背景の上に公式ロゴ・版番号・要点・サイト名を重ねて検査する。
metadata:
  crunch-icon: "🖼"
---

# リリースの X 投稿画像

`node scripts/release.mjs` で版と日英のリリースノートを書いたあと、X に投稿する前に使う。Crunch Code から渡された作業場所の下に、版ごとの新しいフォルダを用意し、以下の `<作業フォルダ>` に絶対パスを渡す。画像や中間ファイルはそこに置く。

1. リポジトリのルートから準備する。版は `package.json` と `site/latest.json` の両方で照合する。

   ```text
   node .crunch-code/skills/release-x-image/scripts/release-image.mjs prepare "<作業フォルダ>"
   ```

2. `prompt.txt` と `refs/` の夜汐くじら（`cutin-win.png`）、トレーラー、OG 画像を画像生成ツールに渡す。今回の主な変更に合う場面を選び、左側を暗く空けた 16:9 の背景を 1 枚だけ作る。文字とロゴは重ねる工程で入れる。背景を作業フォルダに `art.png` として保存する。画像を生成できないときは、プロンプトと素材の場所を渡し、利用者から背景画像を受け取って次に進む。利用者が用意した PNG、JPEG、WebP も使える。
3. `copy.json` の日英を確認し、各言語の要点を同じ順番で短い 3〜4 項目に整える。元の項目が少なければ、公開ノートにある情報を分ける。再度 `prepare` しても、同じ版で編集した `copy.json` は残る。
4. Chrome または Edge で日英の画像を書き出す。公式ロゴとサイトの書体を使う。

   ```text
   node .crunch-code/skills/release-x-image/scripts/release-image.mjs render "<作業フォルダ>" "<作業フォルダ>/art.png"
   node .crunch-code/skills/release-x-image/scripts/release-image.mjs check "<作業フォルダ>"
   ```

5. `release-v<版>-ja.png` と `release-v<版>-en.png` を両方開いて見る。ロゴと文字の読みやすさ、配色、生成した背景に紛れ込んだ文字や個人情報を確認する。`check` は 1600×900、5 MB 未満、文字枠、ローカルパス、OS のアカウント名を検査する。背景に描き込まれた内容は目で確認する。画像はコミットせず、2 枚のパスを利用者に渡す。[X の画像要件](https://help.x.com/en/using-x/posting-gifs-and-pictures)
