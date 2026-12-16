# ULTIMATE CRUNCH UI MODE（プレビュー版）

3D の酒場画面。開発中のプレビュー版。初期設定は 2D で、OPTIONS → VISUAL や酒場の「2D」ボタンからいつでも切り替えられる。

## 開き方

1. OPTIONS → VISUAL で「ULTIMATE CRUNCH UI MODE（プレビュー）」をオンにする。
2. カウンターで受付キャラの名札にある「話しかける」を押す。初回は GameMaster のモデルを選ぶ。
3. 入力欄から指示を送る。送信に成功するとチケットが出る。作業が完了すると、くじらが報告書を返す。
4. スマホではログを右にスワイプするとセッションを選べる。左にスワイプすると共有TODOが開く。もう一度左にスワイプすると受付に戻る。入力欄の左下にある「受付に戻る」ボタンで直接戻ることもできる。
5. 「2D」で従来の画面に戻る。

初期設定は2D。選択はブラウザごとに保存する。セッションのリンクで開くと、その会話を表示する。
酒場を開くと、Crunch Codeのロゴと読み込み状況が出る。素材の読み込み数を表示し、照明と最初の画面が用意できたら酒場に切り替える。
約3秒待っても開かない場合は「2Dに戻る」を押せる。押すと酒場の起動を取り消し、次回も2Dで開く。
セッションを切り替えても、入力中の下書きは元のセッションに残る。
酒場では端末の「動きを減らす」や2Dの演出設定にかかわらず、キャラクターやカメラが動く。「強いフラッシュを抑える」は光の強さに反映する。2Dに戻ると元の設定が効く。

## 画面と操作

受付で画面をドラッグすると、上下を見たり、左右に360度見回したりできる。マウスを動かすだけなら視点は変わらない。
画面の左右の矢印か、キーボードの左右キーで90度ずつ向きを変える。「受付に戻る」で正面を向く。
向きを変えた先では、設備を直接押すか、画面下のボタンを押す。

| 受付を向いたときの方向 | 場所 | できること |
| --- | --- | --- |
| 正面 | 受付のくじら、カード、ベル、レコードプレーヤー | GameMaster、DOUBLE UP、HOLD’EM、TAP、音楽の再生 |
| 右 | 壊れた壁の間に置いたスロット機 | SHIP IT |
| 後ろ | 無線機と扉 | 無線機で OPTIONS、扉で GUILD |
| 左 | 地図と依頼票の掲示板 | グループを開き、セッションを選ぶ |

| 操作 | 表示 |
| --- | --- |
| 受付キャラをタップする | 受付のベルと同じ TAP で Cr を獲得する。押した位置に獲得額が浮かぶ |
| 受付キャラを右クリックか長押しする | GM メニューを開く。ドラッグで見回したときも、右クリックや長押しをしたときも Cr は入らない |
| 名札の「話しかける」を押す | GameMaster との会話を開く。PCでは左に会話と入力欄、右にくじら。スマホではくじらが画面の右外に移り、ログが上のボタンから入力欄まで広がる |
| スマホでログを左にスワイプする | 下書きを残して共有TODOを開く。図、コード、横にスクロールできる表の上では切り替えない |
| スマホでTODOを左にスワイプする | 受付に戻る。下書きは残る |
| スマホでTODOを右にスワイプする | 元の会話に戻る。TODOの下にある「会話に戻る」でも戻れる |
| 共有TODOの本文を押す | 今の会話の下書きに添付する。もう一度押すと外れる。PCでは「進行状況」、スマホではTODOを開いたまま続けて選べる |
| スマホでログを右にスワイプする | 今の会話が載っているグループのページを開く。GameMaster の会話からはグループ一覧を開く |
| スマホで入力欄の下を横にスワイプする | 添付、音声入力、モデルなどのボタンを左右に送る。右端の矢印でも送れる。最後で矢印を押すと先頭に戻る |
| ファイルや差分を開く | PCでは右側、狭い画面では会話の上に重ねる。画像は拡大表示できる |
| セッションを押す | 西の掲示板に近づく。ログからは今の会話のページを開く |
| OPTIONS を押す | 無線機に近づく。広い画面では右に設定を開く |
| GUILD を押す | 後ろの扉に移動して GUILD を開く |
| 進行状況を押す | 作業の段階と、タスクや作業ログを表示する。もう一度押すと閉じる |
| 「…」の「音」を押す | 消音を切り替える。音が ON なら水色、OFF ならオレンジで表示する。OPTIONS のミュート設定と連動する |
| 「…」の TAILNET を押す | 接続の状態と設定を開く。サーバーを動かしているPCでローカル接続したときだけ表示する。開くだけでは設定は変わらない |

チケットと報告書は演出用。本文とファイル名は紙に転記しない。
スマホの会話画面と静止画表示では、チケットの受け取りと報告書の到着を見出しに短く表示する。
承認、添付、Markdown、Mermaid 図、ファイルと差分の表示は元の画面と同じ要素を使う。
別のセッションの承認待ちは「…」から開ける。許可の長押しや警告の操作は2Dと共通。

## 受付キャラと通知

GUILD → CHARACTERS から工房を開き、「ULTIMATE 受付」で3ポーズを作る。手持ちの画像も読み込める。[キャラクター素材の作り方](character-sprites.md)に手順がある。「受付にする」で切り替えると、この端末で選択を覚える。2Dのマスコットは別に選べる。

工房で作った受付は、画像の輪郭から表面の向きと奥行きを計算する。照明、映り込み、呼吸、輪郭の揺れ、チケットと報告書の受け渡しに対応する。夜汐くじら専用の目や袖の変形は使わない。

画面に出るスキルの導入確認、導入済みの通知、禁則事項の確認と停止画面には酒場と同じ配色を使う。禁則事項に該当したときの選択は長押しで確定する。

## レコードプレーヤー

1. 受付の右手にあるターンテーブルか「レコード」を押す。会話中は「…」からも開ける。
2. 「フォルダを選ぶ」でサーバーのPCにある音楽フォルダを開き、「このフォルダを選ぶ」で登録する。同じサーバーを使うほかの端末も、サブフォルダを含めて曲を選べる。
3. 曲名か再生ボタンを押す。再生中はレコードが回り、曲の進み具合に合わせて針が動く。
4. 戻って会話やゲームを続けても、2Dに切り替えても曲は続く。LOG上部のミニバーで一時停止・再生・次の曲への移動ができる。曲名を押すとプレーヤーが開く。

再生と音量は端末ごとに操作する。再生位置のバーで聴く場所を変えられる。同じブラウザに登録曲の再生位置が残っていれば「続きから」で再開できる。
音量のバーが出ない端末では本体の音量を使う。アプリを消音すると音楽も消音する。

3Dの受付、レコードプレーヤー、会話の画面では、曲の低音に合わせてランプの明るさと映り込みが変わる。プレーヤー正面の2本の針も、低音の強さとその余韻を示す。BOSS中や消音中、ブラウザが音を解析できないときは低音に反応しない。
OPTIONS → VISUAL の「演出の強さ」を LITE にすると反応が弱まる。CALM または端末の「動きを減らす」で低音に連動する照明が止まる。「強いフラッシュを抑える」でも光を弱められる。

曲を追加したら「曲を再読み込み」を押す。「フォルダの登録を解除」で全端末への配信を止めても、曲やM3Uは残る。検索、お気に入り、再生待ち、リスト、端末だけの一時再生と対応形式は[レコードプレーヤーの使い方](guide/sessions.md#レコードプレーヤー音楽フォルダ設定とパス保存)を参照。

## ログから会話を切り替える

- ログ上部の会話名を押す。スマホは入力欄の上の切り替えボタンでも開く。グループを押すと、すぐ下に会話が並ぶ。もう一度押すと閉じる。グループなしの会話はそのまま選べる。
- グループの件数は、今の会話を除いた切り替え先の数。確認待ちや作業中の会話があると、閉じたグループにも状態が出る。
- 会話名、グループ名、番号で検索すると、閉じたグループの中も調べる。検索欄を空にすると元の開閉状態に戻る。上下キーで選び、左右キーでグループを開閉できる。Enter で開く。「直前へ」で元の会話に戻る。
- ピンを押すと最大3件まで固定できる。もう一度押すと外れる。固定した会話はPCでは見出しの下、スマホの縦持ちでは入力欄の上、横持ちでは見出しの横に並ぶ。固定と履歴には会話のIDだけを保存する。
- 会話名の横の「…」で、固定、グループ移動、GM ウォッチ、名前の変更、会話を閉じる操作ができる。作業中や承認待ちの会話は閉じられない。GameMaster には専用のメニューが開く。
- 掲示板、固定タブ、切り替え一覧、「すべて検索」でも右クリックか長押しで同じメニューが開く。グループの名前変更や削除もできる。アーカイブ済みの会話は「すべて検索」で復元または削除できる。
- PCでは会話名か固定タブをダブルクリックすると名前を変更できる。ログで `F2` を押しても変更できる。「すべて検索」では、会話をグループ名やその中の会話にドラッグすると移動する。上部の検索欄にドラッグするとグループから外れる。

## 掲示板と戻る操作

- 受付から左を向き、グループの札を直接押すこともできる。濃い色の札にはフォルダの印と件数がある。選ぶと、掲示板の上にグループ名が出て、番号付きの伝票が順に開く。伝票を押すとログが開く。
- 受付から見ても掲示板に近づいても札の配置は同じ。縦長の画面は1列、横長の画面は2列で、1列に最大12件を表示する。高さが足りないときは行を減らす。
- スマホで掲示板を開くと、札に収まらないセッション名だけが2D版と同じ速さで横に流れる。グループの札に載るセッション名も同じ。端末で「視差効果を減らす」などを有効にすると、末尾を「…」で省略する。
- グループの中で「新規」を押すと、そのグループを選んだ状態で作成画面が開く。作成前にグループを変えられる。
- グループ未設定のセッションは「グループなし」に入る。GameMaster とは受付で話す。「すべて検索」か `Ctrl+K` でアーカイブを含む通常の一覧が開く。
- ログから直接移るには `Alt+[` で前、`Alt+]` で次のセッションを開く。`Alt+J` は承認待ち、失敗、完了の順で確認が必要なセッションを開く。
- スマホでは掲示板を左にスワイプすると次のページ、右にスワイプすると前のページに移る。グループ一覧とグループ内の両方で使える。下の矢印でもページを送れる。
- 「グループ一覧」で元のページに戻る。「受付に戻る」で正面を向く。スマホでは掲示板、ゲーム中、酒場を見回しているときも画面下から戻れる。
- 2Dと3Dの両方で `Esc` は開いている画面を閉じるか、1つ前に戻る。作業は止まらず、承認の返事も送らない。停止は STOP または STOP が見えているときの `Ctrl+Shift+.`（Mac は `⌘+Shift+.`）。拒否は DODGE を押す。

## 酒場で遊ぶ

カードとスロットは道具か画面下のゲーム名を押すと、カメラがその場に近づく。TAP は押した瞬間に反応し、視点が動かない。

DOUBLE UP の勝利時はポットの倍率と金額、HOLD’EM はその手で増えたチップ、SHIP IT の高得点時は PT が出る。精算すると COLLECT に受け取った Cr が出る。精算額には賭けた分も含む。連勝や払い戻しの倍率に応じて、卓やスロットから飛び出す金貨が増える。
チップ、札、ベル、レバー、鍵盤はマウスか指で直接操作する。Tab で選び、Enter で押すこともできる。

| 遊び | 操作 |
| --- | --- |
| TAP | 受付のベルか TAP を押す。連打数、倍率、獲得した Cr が手元に出る。長押しや光るボタンが使えるときは画面上部に案内が出る。ツールの実行中はカウンターの針が金色の範囲に重なったときに押す |
| DOUBLE UP | 左の札を押す。くじらと1枚ずつめくり、勝ったら続けるか COLLECT で受け取る |
| HOLD’EM | 右の札を押す。手前のボタンで行動を選ぶ。ハンドが終わると、次を始めるか LEAVE で精算できる |
| SHIP IT | 右の壁のスロット機に近づく。最初のパッチを選び、レバーを下に引いて離す。レバーを押すか SPIN を押しても回る。役の内訳、装着中のパッチ、購入と交換は筐体の上で操作する |

賭け金を選ぶときはチップを押す。金額欄を押すと数字のキーが出る。OK では金額だけが変わり、開始ボタンを押したときに賭ける。
「?」で遊び方の冊子が出る。自分の札は押すと手前に持ち上がる。もう一度押すと戻る。
スロットのレバーを引いている途中で、取っ手を元の位置に戻してから離すと、回さずに取り消せる。
「受付に戻る」で席を離れても精算しない。同じゲームに戻ると、進行中の勝負を続けられる。
2Dの ARENA と酒場のどちらでも、AI の作業中にゲームを始められる。作業が終わってもゲームは続く。承認の依頼が来たら、回答すると元のゲームを操作できる。
参加条件と Cr の扱いは [ARENA のゲーム](guide/game.md#arena-のゲーム) と同じ。2Dの「ARENA を非表示にする」は酒場のゲームに影響しない。
PCではログを開いたまま、右側のくじらか右下の TAP でベルを鳴らせる。入力欄のカーソルはそのまま。スマホでは会話を広く表示し、受付で TAP を使う。

## 作業と酒場の変化

| 作業 | 窓の外と室内 |
| --- | --- |
| 待機 | 列車や飛行船が通り、棚をドローンが巡回する。古い配線に火花が散り、配管から蒸気が出る |
| 入力 | 窓の右に結晶が下りる。入力すると大きくなり、周囲を光が回る |
| 読み込み | 窓の左に歯車と壁が下りる。キャッシュの区間は青、追加の壁は赤く光る |
| 思考 | 回転球が動き、思考量や経過時間に合わせて窓に星座が広がる |
| ツール実行 | 一覧はレーダー、読み取りは本、検索はレンズ、実行は波形、編集はプレス、仲間の呼び出しは結晶。ほかに道具箱と歯車がある |
| 返答 | 配線を光が流れる。コインが積み上がり、ジャックポットが近いと外周が振動する |
| 応答待ち、長い作業 | 右の砂時計が反転する。長いツールでは段階に応じて左の目盛りが点灯する |
| RAID、パーティー、スウォーム | 飛行船が貨物を運び、小型機が編隊を組む。背後の無線機も反応する |
| 承認待ち | 警告灯が回り、窓の左右に縞のある板が出る |
| 完了 | 成功時はランクに応じて花火が上がる。失敗や中止のときは花火を出さない |

演出は ARENA の状態を読み取る。進行状況、承認、報酬は元の処理が管理する。
コンボや報酬には流星、らせん、放射光、稲妻、花火、電飾、波紋、コインの噴水を組み合わせる。
効果音は Web Audio で合成する。打鍵、ベル、チケットの印刷、報告書、レコードの針、カード、リールで音を変える。レコード再生中は操作音を下げる。承認やエラーの通知音は下げない。

## 描画の仕組み

- `web/js/ultimate/index.js` が酒場の操作を管理する。2Dのままなら three.js と酒場の素材は読み込まない。
- `room.js` と `look.js` が視点を動かす。向きを変えるときは近い側に回り、移動中だけ少し広角にする。
- `hall.js` と `architecture.js` で、幅と奥行きが各8.4 m、高さ3.5 mの酒場を組む。壁、窓の開口部、鉄筋、配管、天井、床は3D。壁の奥の街、棚の奥の瓶、看板や機器の表面に画像を使う。
- `furniture.js` と `stations.js` で、カウンター、照明、印刷機、カード、スロット機、掲示板、無線機、扉などを配置する。押した位置から3D空間に線を伸ばして、触れた設備を判定する。
- `counter-machines.js` が印刷機とカード台を組む。`stationery.js` がチケットと報告書を作る。チケットは下端を排出口に合わせ、上端の中央を指先に合わせる。報告書は手元を離れてから印刷機をよける。
- `stations.js` の `stools` が丸椅子5脚を配置する。スロット側は木の段に載せ、残りの4脚は足掛け、配線カバー、入口の段差を避けて石床に置く。
- `games.js` と `game-controls.js` は3Dの道具を既存のゲーム処理につなぐ。賭け金の検査、操作の受付、勝敗と精算には既存の処理を使う。2Dのゲームパネルは非表示にする。
- `rewards.js` は勝敗や精算が確定したときに金貨をまとめて描く。金貨は通常80枚、スマホや狭い画面は42枚まで。「強いフラッシュを抑える」がオンのときは14枚までにして星の光を省く。獲得額やゲームの短い表示には2Dと同じ DotGothic16 を使う。
- `tables.js` と `cards.js` は札を両面と厚みのある形で作る。札が配られるときに位置と角度が変わる。相手の伏せ札はサーバーから表が届くまで裏面だけを描く。
- `machine.js` と `reels.js` が筐体、5本の円筒、パッチ、電球を組み立てる。各リールが止まるときにサーバーで決まった絵柄を合わせる。当たりの位置を光る線でつなぐ。
- `board.js` がセッション一覧から表示中の札を描く。グループ名、タイトル、状態が変わると該当ページを更新する。`board-titles.js` は長いセッション名を1枚の画像にまとめ、文字の表示範囲だけを動かす。
- `tap.js` はカウンター手前の針を ARENA の時計に合わせる。星、仲間、レーン、オーブは色と形を変え、同時に最大8個を並べる。星は選んだ星そのものを、他の目標は座標を ARENA のタップ処理に渡す。
- `shift.js` が作業の状態を照明と機械の動きに変える。`industry.js` は列車、ドローンや窓の絞りを3Dで動かす。`air.js` は湯気や火花の位置を GPU で計算する。
- `ventilation.js` は換気扇4台の取付位置と羽根の回転を管理する。OPTIONS 横では配管の手前に取付金具を置き、羽根を金具と格子の間で回す。
- `machine-finish.js` が酒場の金属の画像を読み、色、粗さ、表面の凹凸を決める。傷や錆は部品と一緒に動き、照明の映り込みは見る角度で変わる。
- `activity.js` が演出に必要な数値を読む。`workbench.js` が窓の作業機、`skyline.js` が飛行船と砂時計、`sparks.js` が光の軌跡を動かす。部屋の奥行きを再利用して、家具に隠れた部分を描かない。
- `turntable.js` がレコードを毎分33⅓回転で回し、曲の進み具合に合わせて針を内側に動かす。停止すると針を上げ、アームを受け台に戻す。`record-print.js` は盤の溝、ラベル、メーターの目盛りを描く。
- `ultimate/music.js` は2Dと共通のプレーヤー（`web/js/music.js`）を酒場に表示する。`music-light.js` は低音に合わせて照明を調整する。`server/music.js` が曲の一覧、タグ、ジャケット、音楽ファイルを配信する。`sound.js` は共通の音量、残響、音量制限を通して酒場の効果音を鳴らす。
- `scripts/ultimate-gi.cpp` が部屋の面の間で光を5回反射させる。拡散光を32×14×32地点で集計し、`web/assets/ultimate/irradiance.bin` に保存する。動く人物や小物による反射の変化は含めない。
- `scripts/ultimate-dynamics.cpp` はブラウザで動く C++ の処理。ライト、作業中の発光、ホログラム、印刷機、ベル、ゲームの光が室内の22面で2回反射するときの色を計算する。16×8×16地点の結果を部屋と受付キャラの照明に足す。更新は通常で毎秒最大20回、タッチ端末や狭い画面で最大12回。
- `dynamics.js` が C++ を WebAssembly（Wasm）で呼び出し、照明と金貨の計算結果を同じメモリから読む。カード卓の金貨は布と木で跳ね方が変わる。Wasmを読み込めないときも、固定照明とJavaScriptでの金貨の演出で3D表示を続ける。
- `scripts/ultimate-lightmap.mjs` から建物と家具の形を読み出し、`scripts/ultimate-shadows.cpp` が23か所の光源から届く光と周囲の遮蔽を計算する。結果は `web/assets/ultimate/light.webp` に保存する。
- `game-shadows.js` がゲーム中だけ、道具と台の影を計算する。影に使う画像は通常896×896画素、スマホや狭い画面では512×512画素。
- `reflections.js` が天板の高さを基準に鏡像を作る。印刷機、ベル、瓶やカード卓などを長辺448画素以下で描き、木目に沿って反射をぼかす。天板が視野から外れると鏡像の描画を省く。
- `scripts/ultimate-relief.cpp` が3ポーズの髪、顔、服、手、紙に合わせて表面の向き、奥行き、光の届きにくさを計算する。立ち絵は2Dのまま、丸窓の青い光、吊り灯の暖色、ホログラムや印刷機の光を部位ごとに受ける。
- `shaders.js` と `materials.js` が GLSL で反射の強さと色を計算する。金属や木は GGX、Schlick、Smith を使う。視線に沿って霧の明るさを積算する。
- `optics.js` が光の強さと奥行きを保存する。光は対応端末では16ビット浮動小数点、ほかの端末では平方根で圧縮した8ビットで扱う。強い光のにじみを加え、明るさを通常の画面に収める。HDR 対応ディスプレイへの直接出力は行わない。
- `motion.js` で正面、受け取り、報告の全身絵を切り替える。呼吸に合わせて肩から上を動かす。手渡しでは腰を軸に前に傾く。肩、ひじ、指先の位置から袖を動かし、指が届いたら印刷機から紙を引き抜く。報告時は両袖と封筒だけを別に描いて前に出し、コートの裾を伸ばさない。封筒は両手から離れると机の上を滑る。
- `shaders.js` で太い濃紺の輪郭を毎秒8回、場所ごとに少しずつ揺らす。これがアウトラインボイル。
- `host.js` で呼吸、まばたき、視線、首の傾きと髪の揺れを制御する。ベルを鳴らすと手元を見て、会話中はログに視線を送る。
- `web/ultimate.css` で会話と入力欄を重ねる。文字の解像度は3Dの描画解像度に左右されない。

スマホではログを開ききると背後の3D描画を止める。ログとTODOの間では画面だけを横に動かす。TODOを左にスワイプすると視点も受付に戻る。
タッチ端末や幅760ピクセル未満の画面では3D描画を約54万画素までに抑える。待機時は最大15 fps、視点の移動や手渡し中は最大30 fps。
この条件で読み込むときは、木目、壁、機器などの画像7枚を長辺768〜1024画素に縮小してからGPUに送る。札や筐体の文字用の画像は幅を半分にする。立ち絵、ログ、固定照明の解像度は変えない。
通常は最大約175万画素、待機時は最大24 fps、動作時は最大60 fps。マウスを使うPCでは移動中も静止時と同じ解像度を保ち、描画が遅いときは動作時の上限を30 fpsに下げる。
起動時に画面幅が760ピクセル以上で、主な操作がマウスの端末では、WebGLのアンチエイリアスで細い金具や羽根の輪郭を滑らかにする。
タッチ操作が主の端末では、描画が遅い状態が続くと移動中の背景の解像度を下げる。縦横の下限は通常の56%、ゲーム中は76%。
カメラや卓上の物が静止すると、元の画素数で壁と家具を描いて色と奥行きを保存する。雨、照明、機械、くじらはその奥行きを参照して動く。
タブが隠れている間は描画を止める。
WebGL 2 が使えない場合や描画の接続が切れた場合は、静止画と操作ボタンを表示する。静止画ではセッションを押すと通常の一覧が開く。見回しと3Dゲームは使えない。「2D」で元のゲームに戻れる。

## 素材の更新

three.js は `web/vendor/three/` に同梱。再取得するときだけ `node scripts/fetch-three.mjs` を実行する。
取得済みの `three-0.169.0.tgz` のパスも指定できる。配布元のアーカイブの SHA-512 を照合してからライブラリとライセンスを取り出す。

照明やカウンターを動かす場合は、C++ 側の面と GLSL 側の座標をそろえる。
動く照明や金貨の計算を変更したときは、WebAssembly に対応した Clang と wasm-ld で `dynamics.wasm` を作り直す。リポジトリ直下から実行する。通常の起動にはコンパイラは不要。

```sh
clang++ --target=wasm32 -std=c++17 -ffreestanding -fno-exceptions -fno-rtti -nostdlib -O3 -Wall -Wextra -Werror -Wl,--no-entry,--strip-all,-z,stack-size=8192,--initial-memory=262144,--max-memory=262144 scripts/ultimate-dynamics.cpp -o web/assets/ultimate/dynamics.wasm
```

照明を再計算するときは C++17 を使う。Windows の開発者用 PowerShell で、リポジトリ直下から次のコマンドを実行する。

```powershell
$exe = Join-Path $env:CRUNCH_SCRATCH 'ultimate-gi.exe'
cl.exe /nologo /O2 /std:c++17 /EHsc /W4 "/Fo$env:CRUNCH_SCRATCH\ultimate-gi.obj" "/Fe$exe" scripts/ultimate-gi.cpp
if ($LASTEXITCODE -eq 0) { & $exe web/assets/ultimate/irradiance.bin }
```

建物や家具の配置、形、大きさを変えたときも影を更新する。ブラウザと書き出し処理は同じ `light-uv.js` を使う。書き出しには Node.js、変換には WebP 対応の FFmpeg が必要。

```powershell
$shadow = Join-Path $env:CRUNCH_SCRATCH 'ultimate-shadows.exe'
$mesh = Join-Path $env:CRUNCH_SCRATCH 'tavern-triangles.bin'
$light = Join-Path $env:CRUNCH_SCRATCH 'tavern-irradiance.ppm'
node scripts/ultimate-lightmap.mjs $mesh
if ($LASTEXITCODE -ne 0) { throw 'Mesh export failed' }
cl.exe /nologo /O2 /std:c++17 /EHsc /W4 "/Fo$env:CRUNCH_SCRATCH\ultimate-shadows.obj" "/Fe$shadow" scripts/ultimate-shadows.cpp
if ($LASTEXITCODE -ne 0) { throw 'Build failed' }
& $shadow $mesh $light
if ($LASTEXITCODE -ne 0) { throw 'Shadow bake failed' }
ffmpeg -v error -y -i $light -vcodec libwebp -quality 92 -compression_level 6 web/assets/ultimate/light.webp
```

組み込みの夜汐くじらの立ち絵は横1536×縦1024画素。3ポーズの中心は左から269、790、1251画素の位置にある。絵を変えたら `ultimate-relief.cpp` の各部位の位置、`shaders.js` の `atlasUV` と目や関節の位置、`motion.js` の手元の位置を合わせる。静止画表示とゲーム画面の切り抜きも確認する。

```powershell
$relief = Join-Path $env:CRUNCH_SCRATCH 'ultimate-relief.exe'
cl.exe /nologo /O2 /std:c++17 /EHsc /W4 "/Fo$env:CRUNCH_SCRATCH\ultimate-relief.obj" "/Fe$relief" scripts/ultimate-relief.cpp
if ($LASTEXITCODE -eq 0) { & $relief web/assets/ultimate/kujira-relief.bin }
```

## 確認方法

`node scripts/ultimate-test.mjs` で光のデータ、Wasmの反射光と金貨の跳ね方、構図、手渡しの順番、レバーの動きと操作の取り消し、当たりの線の形を検査する。
`node scripts/ultimate-props-test.mjs` で換気扇の羽根が通る範囲、椅子と床や足掛けの位置、カード台と印刷機の間隔、チケットと指先の位置、報告書が机に着くまでの経路を検査する。
ブラウザでの確認は `CRUNCH_SCRATCH` の下に一時データを作り、テスト用のサーバーと偽のモデルを使う。
PCはポート3962、スマホ幅は3963を使う。スクリーンショットが必要なときは `--shots` を付ける。
`--arrival` は読み込み中の画面、起動の取り消し、Wasmを取得できない場合の表示を確認する。`--flat` を付けるとWebGL 2が使えない場合を確認する。

```text
node scripts/ultimate-test.mjs --browser --arrival --phone
node scripts/ultimate-test.mjs --browser --arrival --english
node scripts/ultimate-test.mjs --browser --arrival --flat
node scripts/ultimate-test.mjs --browser --orbit
node scripts/ultimate-test.mjs --browser --notices --phone --packed
node scripts/ultimate-test.mjs --browser --workshop
node scripts/ultimate-test.mjs --browser --workshop --phone --english
node scripts/ultimate-test.mjs --browser --full --layouts
node scripts/ultimate-test.mjs --browser --full --phone
node scripts/ultimate-test.mjs --browser --full --flat
node scripts/ultimate-test.mjs --browser --board
node scripts/ultimate-test.mjs --browser --board --phone --layouts --packed
node scripts/ultimate-test.mjs --browser --routes
node scripts/ultimate-test.mjs --browser --routes --phone --layouts --packed
node scripts/ultimate-test.mjs --browser --todo --phone --packed
node scripts/ultimate-test.mjs --browser --busy
node scripts/ultimate-test.mjs --browser --busy --phone --packed
node scripts/ultimate-test.mjs --browser --motion --calm
node scripts/ultimate-test.mjs --browser --handoff
node scripts/ultimate-test.mjs --browser --rewards
node scripts/ultimate-test.mjs --browser --world
node scripts/ultimate-test.mjs --browser --effects --phone --packed
node scripts/ultimate-test.mjs --browser --phone --tools
node scripts/ultimate-test.mjs --browser --phone --surfaces
node scripts/ultimate-test.mjs --browser --music --sound
node scripts/ultimate-test.mjs --browser --phone --local-music
node scripts/music-test.mjs
node scripts/ultimate-test.mjs --browser --escape
node scripts/ultimate-test.mjs --browser --games --full --rounds --layouts
node scripts/ultimate-test.mjs --browser --games --full --rounds --calm
node scripts/ultimate-test.mjs --browser --games --full --rounds --phone --packed --english --cases
```

`--orbit` は見回し、ドラッグ、左右キー、無線機、扉（PC）、掲示板を押して受付に戻る操作までで終了する。
`--work --full` は会話、承認、ファイル表示、2D復帰を確認する。見回しとゲームは省く。
`--busy` は作業中のゲーム開始、報酬の受取中のチップ選択、承認後の手札とスロットの継続、賭け金の重複送信がないことを検査する。
`--board` は札の件数、移動前後の配置、受付からの直接選択、ページ送りを検査する。PCではマウス移動中の背景の再描画回数と、視点の移動中や札を指したときの描画解像度も測る。
`--board --phone` は長いセッション名が両端で止まる時間と往復の速さ、掲示板の両方向のスワイプ、先頭と末尾の操作、ページを送った直後の札の選択を検査する。
`--layouts` は5種類の画面サイズ、`--phone` はスマホ幅とタッチ操作、`--flat` は WebGL 2 がない場合を再現する。
`--packed` は16ビットの描画先を使えない端末を再現し、8ビットでの光の保存と表示を確認する。
`--phone` ではログの高さ、ログ・TODO・受付の移動、図やコードの操作、下書きを残したままの開閉も検査する。キーボードの開閉は表示領域の高さと位置の変化で再現する。
`--todo` はPCで「進行状況」を開いたまま複数のTODOを添付、解除できることを確認する。`--todo --phone` はTODOを開いたままの添付と解除、項目の上でのスワイプ、縦横の切り替え、元の「進行状況」タブに戻る操作を確認する。
`--full` は再読み込み、模擬作業の承認画面と差分、ゲームの開始、2Dへの復帰を確認する。
`--games` はゲームに絞って確認する。`--tap` はベルと夜汐くじらの TAP、獲得額の表示、GM メニューや見回しとの区別を試す。`--machine` はスロットだけを試す。`--english` は英語で表示する。
`--rewards` は TAP、勝利、得点、精算の金貨と単位、表示の重複、移動時の片付けを検査する。`--handoff` は報告書を渡す動きを5か所で止めて確認する。

`--routes` は会話の切り替え、グループの開閉、下書き、固定、検索、右クリックと長押し、グループの変更、元の会話のページに戻る操作を検査する。`--phone --layouts` を付けると、縦持ちと横持ちの4サイズでボタンを押せるかも確認する。
`--motion` は呼吸、まばたき、髪、視線、ベルへの反応を調べる。`--world` は ARENA の10状態で背景の再利用と描画を調べる。
`--effects` はツール8種、入力、待機、光の演出8種を追加で確認する。`--tools` は入力欄下の操作、`--surfaces` は各メニューと通知、音の設定との連動を確認する。TAILNET は模擬応答で表示とアクセス制限を確認する。
`--sound` は効果音の波形をブラウザ内で計算する。`--music` はPCのフォルダ、`--local-music` は端末内の一時再生を試す。`music-test.mjs` はポート3966のテスト用サーバーでフォルダの登録、再生範囲、再起動後の復元を調べる。
`--escape` は2Dと3Dで Esc を押しても作業が続き、明示した停止だけが送信されるかを調べる。
`--calm` は OS の「動きを減らす」と2Dの CALM、ARENA 非表示、フラッシュ抑制を有効にしても、酒場で動きが続くかを確認する。
`--cases` は TAP の複数の目標と針、SHIP IT の装着枠が満杯のときをブラウザ内の模擬データで確認する。交換は取り消してから元の勝負に戻る。
`--full --cases` はレバーをいったん引いて戻したときにスピンが減らないことも確認する。
`--full --rounds` は途中で席を離れて再開し、勝負の結果、パッチの購入と精算まで試す。画面上の3Dの道具を直接押して検査する。

## 画像の保存先と生成指示

組み込みの `image_gen` で立ち絵の初稿を含む10枚を生成し、採用した9枚を WebP に変換した。立ち絵の初稿では `art/characters/kujira/ref/3view.png` を参照した。清書では同じ三面図と初稿を参照し、カートゥーン風の太い線で描き直した。
カードの裏面、チップ、リールの絵柄、ベルの目盛りはプログラムで描いた。

<details>
<summary>夜汐くじらの全身3ポーズ　web/assets/ultimate/kujira.webp</summary>

```text
Use case: stylized re-draw of my original character for my game UI. Image 1 is my design reference sheet for Yaseki Kujira (夜汐くじら). Image 2 is my current three-pose sprite sheet. Please RE-INK and REDRAW those same three poses in a MUCH BOLDER GRAPHIC CARTOON STYLE. The entire illustration must read as flat hand-inked animation cels, with a fat, visibly dark midnight navy outer silhouette contour, about 8-11 pixels thick at 1024px height, and expressive chunky tapered interior strokes 4-6px thick. Playful clean contemporary TV cartoon designs, rhythmic large angular tufts, big simple luminous aqua SPIRAL eyes, tiny dark eyebrows, clear graphic face shape, distinctive strong silhouettes, gently exaggerated proportions around five heads tall. Use flat white, dark navy, luminous cyan and rich warm dark brown skin. Just one crisp shape of cool pale blue cel shadow on each white form. Very clear solid fills with no baked lighting, no painterly textures, no gradients, no exterior glow, no 3D finish, no photorealism. Do not reuse the thin anime linework. Keep the original grown-up young guild clerk's outfit and personality. Fluffy white bob with bright cyan tips, a single large curled ahoge, deep brown skin and oversized high navy scarf hiding mouth, three aqua stripe groups on scarf, white oversized long duffle coat, dark tabs and brown peg toggles, spiral sleeve patch, navy stockings with cyan stripes and chunky black platform boots. No additional accessories.
One landscape 3:2 transparent PNG atlas, exactly three fully separated, front-facing, FULL BODY poses aligned side by side at the SAME SCALE with a big clear gap between them and small transparent margins at the top and bottom. Keep the hair curl and soles inside the frame. No background whatsoever, no ground, no text/labels, no sheet markings, no panels, no dropshadow or sticker border. Keep centers and body proportions consistent. 1 at left: looking straight at us, arms relaxed straight down by sides. 2 in middle: same stance and outfit, slightly leaning to image left looking down while reaching her right arm to image left at waist level, fingers carefully holding the top end of a small narrow white printed receipt. 3 at right: looking at us while presenting a single large cream report envelope with round turquoise wax seal directly to viewer with both hands at lower chest level. This is a production sprite set. The thick dark outer ink line all the way around each character is essential.
```

</details>

<details>
<summary>夜汐くじらの初稿（清書の参照用）</summary>

```text
Use case: identity-preserve. Asset: one transparent PNG sprite atlas for an original game UI. Image 1 is my original character Yaseki Kujira's design reference. Draw THREE full-length FRONT-VIEW poses of this exact same character side by side as matched frames of one animation on a wide transparent 3:2 canvas. Three equally spaced columns each with a single full-body figure, identical body scale, all feet aligned and visible, centered horizontally at x=1/6, 1/2, 5/6. Keep a clear gap between figures. No sheet markings, no background, no ground shadow, no words or labels. Crisp high-end hand-drawn 2D Japanese RPG key art with detailed cel shading, soft violet bounce light, subtle warm honey edge light from the right and a cool aqua edge light from the left. Short fluffy white bob with cyan tips, a single curled cyan-tipped ahoge, dark brown skin, large glowing aqua spiral eyes, gentle sleepy expression, high navy scarf covering mouth with groups of THREE thin bright cyan stripes, white oversized hooded duffle coat with dark navy tabs, brown wooden peg toggles, navy bullseye sleeve patch and cyan square patch, pleated white skirt, navy thigh high socks with three thin cyan stripes, black glossy chunky boots. Pose 1: exactly front, looking at us, standing with arms relaxed by sides. Pose 2: same stance leaning slightly to image left looking down, reaching her right hand at waist level toward image left to take a small pale narrow receipt. Pose 3: same stance looking at us and offering a larger cream report envelope with a turquoise round seal toward viewer with both hands at lower chest level. No other accessories. Please match head size, facial features, hair, design, stance and outfit carefully across the poses. Keep all figures completely separated.
```

</details>

<details>
<summary>酒場の奥の棚と丸窓　web/assets/ultimate/tavern.webp</summary>

```text
Use case: photorealistic-natural. Wide landscape 16:9 realistic architectural photograph for the distant back wall of a 3D first-person futuristic guild tavern. Interior, night. Direct straight-on symmetrical eye-level view of a richly crafted large BACK BAR, like a vintage whisky bar in a rain-soaked future port city, inviting, classy, dark, tangible and lived-in. Centered in the middle third, a large circular brass-framed submarine porthole panoramic window looks out at a dense layered blue rainy high-rise skyline at night with turquoise and red neon reflections, realistic rain rivulets on glass. On both sides of this large window in the same plane, floor-to-ceiling rows of wooden liquor shelves packed with lit glass bottles, amber glowing practical light strips, reflections in smoked mirrors, pipes, cables, sci-fi equipment and dark walnut Art Deco architectural ribs with beautiful tarnished brass detailing, warm tobacco amber pools of light mixing with moody petrol blue, hints of magenta neon, faint cinematic haze. Copper industrial vault ceiling and vents and pipes at very top. Background is highly detailed and fills the entire frame edge to edge, perfectly straight verticals, in focus. Counter is out of shot below bottom frame. Empty room. Absolutely NO foreground tables, NO front bar counter, no people anywhere, no stools, no chairs, no items obstructing our view of this wall, no text, letters, icons, signs, branding or watermarks. Ultra realistic real camera shot, exquisite materials and indirect lighting. No graphic elements, no UI, no borders.
```

</details>

<details>
<summary>スロット機の前面　web/assets/ultimate/slot.webp</summary>

```text
Use case: product-mockup. Portrait 2:3 rectangle. Design a front-panel texture map for a 3D vintage futuristic slot machine in an upscale steampunk port tavern. Photoreal straight-on perfectly front-facing orthographic close-up. Fill the frame edge to edge with the rectangular front face of the machine, including side trim flush to the very edges. NO perspective, no room, no side view, no legs, no handle, no floor or surrounding background. Ornate worn oxblood red and glossy black enamel, aged copper, scratches, gold filigree inlaid with ocean waves, little warm incandescent marquee bulbs, saturated thin red neon edge lighting with a few turquoise glowing details. Functional eye-catching beautiful machine. Top quarter is a rectangular Art Deco backlit sign reading exactly "SHIP IT" in one row in big, beautiful golden condensed italic capitals, a subtle stylized little nautical emblem above and gold linework. Middle section is 3 big rolling cream reels each showing one bold red 7 with tiny nautical symbols above and below, behind a slightly reflective curved glass window, the 3 sevens horizontally aligned. Bottom quarter a dark metal panel with vents, a payout tray, little gold buttons. Dramatic beautiful casino lighting. No other text, words, letters, or people.
```

</details>

<details>
<summary>カウンターの木目　web/assets/ultimate/walnut.webp</summary>

```text
Use case: photorealistic-natural. Make a seamless tileable photographic albedo texture of a single large slab of dark aged, oiled American black walnut wood for the polished counter of an old tavern. Horizontal grain flowing from left to right, rich warm toasted coffee browns, dark pores, natural undulating figuring, subtle patina and fine hairline wear scratches, occasional dark knots, beautiful smooth vintage bar finish. Flat straight down orthographic material sample filling the entire landscape frame edge to edge with just the continuous wood texture. Even diffuse lighting without reflections, no baked-in directional light or shadows. No plank joints, no other objects or text.
```

</details>

<details>
<summary>真鍮、革、寄せ木、塗装した鉄　web/assets/ultimate/metal.webp</summary>

```text
Use case: photorealistic game environment textures. Generate one square high resolution material atlas used as a resource by an original 3D Futurepunk guild pub in a rainy harbor city. Strict 2 by 2 grid of FOUR different SQUARE, edge-to-edge, front-on, orthographic architectural surface close-up photographs. Each quadrant fills exactly 50 percent by 50 percent of the atlas. Each material belongs to a weathered luxury ocean liner lounge. No margins, no separation bars, no shadows between tiles, no perspective, no vignette, no text or letters, no watermarks. Perfectly sharp micro-texture, even lighting, no bright global highlights. Top LEFT quadrant: aged warm dark brushed brass sheet metal with a beautiful patina, tiny abrasions, faint streaks, darker oxide mottling, no rivets, no outlines. Top RIGHT quadrant: square section of dark rich oxblood red tufted Chesterfield leather upholstery with deep diamond-shaped folds, subtle creases, pinpoint brass buttons, absolutely front facing. Bottom LEFT quadrant: floor surface of dark richly detailed polished walnut herringbone wood parquet viewed from directly above, fine inset strips, a regular attractive pattern of small planks with different grain, wear and elegant color variation. Bottom RIGHT quadrant: blackened teal cast iron panel surface, slightly weathered and mottled with subtle dark oxidized turquoise veins, irregular traces of wear and mild surface scratches, no lines. Ensure all four regions are perfectly aligned at their shared edges. Real world architectural material swatches, lifelike color, premium craftsmanship.
```

</details>

<details>
<summary>ひび割れた壁、露出した鉄筋、床、錆　web/assets/ultimate/ruin.webp</summary>

```text
Use case: photographic 3D environment material textures. Square high-resolution atlas consisting of exactly FOUR equal SQUARE tiles in a tight 2 by 2 grid, each spanning 50% by 50% with no border, margins, gutters or labels. Four photorealistic orthographic close-ups of surfaces found in an abandoned flood-damaged brutalist electronics plant at the docks, now repurposed as a cyberpunk guild hideout. These are flat albedo surface textures for 3D walls and floors. View completely straight ahead, no perspective. No legible text, numbers, letters, people or logos. Strong tactile detailing, chipped, broken, urban decay, layered grime, subdued and realistic colors, diffuse natural ambient light with real ambient occlusion. Top LEFT tile: ruined dark stone-gray concrete wall with remnants of flaking old desaturated sea-green paint, vertical rust streaks, hairline cracks, exposed rough aggregate. Top RIGHT tile: very distressed pale gray concrete column, jagged chunks broken away exposing a diagonal network of rusty steel rebar and darkness behind in the center, cracks, green moss and water stains. Bottom LEFT tile: top-down photograph of a decayed floor of large dark industrial basalt concrete slabs with thin expansion seams, natural hairline cracks, old faded dirty yellow safety paint strips across one corner, white salt efflorescence and oily damp speckles. Bottom RIGHT tile: square of badly corroded orange-brown steel, pitted rough metal showing through worn layers of old original faded petroleum-blue industrial paint. Four detailed entirely flat surfaces, edge to edge, not scenes. Align quadrants exactly along horizontal and vertical central axes.
```

</details>

<details>
<summary>窓の向こうに見える港　web/assets/ultimate/city.webp</summary>

```text
Use case: photorealistic environment texture. Wide 16:9 night exterior photographic cityscape, to be viewed outside through real modeled windows of a 3D post-industrial harbor hideout, no windows or interior in the picture itself. Eye-level real cinema still of a decaying futuristic Japanese port city in a torrential rainstorm. Wide panorama of a half-flooded megacity, one ravaged leaning concrete tower and gaps in the facades of the high-rises, gutted brutalist ruins, distant sagging monorail viaduct and collapsed trusses, cranes, huge fading silent unlettered holographic orange rings, steam pipes, dangling wires in the distance, dense architecture fading into luminous teal-blue fog above. Faraway small lights suggest pockets of civilization: teal and sea-green fluorescent strips, pinpoints of honey colored windows, sparse vermilion industrial warning lights and thin red neon strokes reflecting in the water across the bottom fifth of the composition. Center is cool, luminous airy blue between silhouettes, strong contrast with the left and right ruined towers. Horizon in lower third. Deep moody cobalt cyan and grimy dark petrol tones. Grand scale, detailed analog film grain, light diffraction in the blue mist, realistic lens. No legible text, no letters, no logos, no UI, no people, no foreground structures, no frame, no glass or window frame, no ground indoors, no border or vignetting. Photorealistic atmospheric practical miniatures with believable decay and real wet surfaces.
```

</details>

<details>
<summary>掲示板、無線機、扉、配電盤　web/assets/ultimate/detail.webp</summary>

```text
Use case: photo texture atlas to map onto individual close-up props in an original 3D post-industrial guild tavern. Square image, strict 2 by 2 grid of FOUR equal SQUARE photo textures exactly meeting at the horizontal and vertical midlines, no borders or gaps. Straight-on orthographic, neutral dim industrial lighting, crisp lifelike material detail, no perspective or environment. Makeshift hideout illegally installed in a ruined ocean research station, salt water stains, rain, verdigris, scratched paint, brass and gritty 1980s technology repurposed in the future. No recognizable words, logos, writing, labels, titles, people, letters, UI or numbers; tiny unrecognizable typographic flecks allowed only on printed scraps.
TOP LEFT square: detailed overflowing weathered dispatch noticeboard, an assortment of overlapping aged paper maps of a drowned city, small near-monochrome teal photos of ruins, a hand-drawn shipping route marked in red, pins, string, tape, fragments of cream wrinkled receipts and handwritten scribbles. No wooden frame, fills full tile.
TOP RIGHT square: face of an industrial analog navy radio mixing console, a dense layer of tactile switches, three beautifully aged glass round instruments with tiny black needles and amber backlight, dark steel sliders, patch bay input jacks, vent holes, brass and nickel knobs, tiny red and green illuminated indicators on weathered oxidized teal metal, no case edge.
BOTTOM LEFT square: face of a heavy rusted factory elevator blast door, two joined equal metal sliding panels with strong vertical black central seam. Chipped mustard hazard diagonal paint stripes, gray-green armor, locks, vents, bolts, faded paint and industrial details. Fills square to all edges.
BOTTOM RIGHT square: exposed interior of old electrical cabinet filled with a tangle of real cables, old dark bundles of hanging red and black wires, pipes and grime on aged heavy electrical transformers, ribbed cast iron vents, junction boxes, electrical fuses and patch plugs. Frame free full tile, evenly detailed. All four smartly aligned panels of matching design quality. No outer border or white lines.
```

</details>

<details>
<summary>瓶のラベル、琺瑯、ガラス　web/assets/ultimate/props.webp</summary>

```text
Use case: photorealistic material atlas of four small surface textures for worn objects in a drowned future harbor bar. One square high-resolution texture atlas, four equal square quadrant tiles in a precise two by two grid, no borders, no gutters, exact midline cuts. Camera perpendicular, no perspective, materials only, no containers or outside edges visible. Flat fairly even lighting, extremely detailed tactile weathering, premium post-industrial cinematography. No readable names, words, brands, letters, numbers or logos. TOP LEFT square fills with an antique ivory yellowed liquor label on distressed parchment, tiny illegible ornament and faded black copperplate etching of a breaching whale with a sun behind around the center. Nautical border filigree. TOP RIGHT square shows a distressed vintage dark oxblood red and antique gold printed rum label, intricate gold border around a prominent cream copperplate engraved old sailing vessel at center against deep wine red. BOTTOM LEFT square shows battered off-white enameled metal of an old tin mug with a delicate band of faded teal at the top and one small weathered teal star below the band at center, chipped edges and rust spots. BOTTOM RIGHT square: dark oily green brown patina of a dirty heavy aged green glass bottle seen very close up, translucent water beads and grime, highly detailed tarnished flecks and scratches and dusty smudges. Align quadrant edges to make each a separate square flat texture. Do not draw product mockups, no actual cups or bottles, no scene, just the flat material itself filling every tile.
```

</details>
