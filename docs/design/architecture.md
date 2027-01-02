# 構成とデータ

[設計の入口](../DESIGN.md) · [撮影](camera.md) · [編集と保存](editing.md)

```mermaid
flowchart LR
    Camera["カメラの映像"] --> Local["端末内の画像処理"]
    Files["本人が選んだ画像"] --> Local
    Local --> Worker["Web Workerで物体検出"]
    Worker --> Guide["構図と明るさの案内"]
    Local --> Review["範囲指定・前後比較"]
    Guide -->|"本人がシャッターを押す"| Review
    Review --> Export["JPEG・番号付きZIPを生成"]
    Export --> Share["本人が保存・共有"]
```

## 配信

HTML・CSS・JavaScriptをそのまま配る静的な配信を基準とする。フロントエンドの枠組み、課金AI API、画像アップロード用サーバーを追加する必要性が確認されるまでは、今の構成を採る。日英の撮影ガイドは別の静的ページとし、撮影・編集へは固定リンクで移動する。ガイドに写真やEXIFは渡さない。広告は読み込まず、アクセス計測は、ガイドで本人が許可した場合だけ、同じFirebase Hostingサイトの標準ドメインを使う別オリジンで実行する。 [ガイドの公開・検証方法](../verification/public-guides.md) · [Google Analyticsの設定](../verification/guide-analytics.md)

### 運営の費用

無料で運営できるよう、静的配信と端末処理で構成する。本番はnorythiaと同じFirebase HostingのSparkプランとGitHub Actionsを使う。ブラウザ検証と配信準備を済ませ、Chromiumの自動テストとHostingの検証結果をもとに公開を判断する。独自ドメイン、配信枠変更、初回モデル取得の運用負担は測る。現行は広告なしで配信する。導入を判断する場合は、公開ガイド専用の別オリジンと別配信先で、審査・地域別同意・年齢条件を確認する。

[無料配信の設定と確認](../verification/free-release.md) · [AdSenseの導入条件と配信の分離](../verification/adsense-isolation.md)

## 通信と保存

通信は画面や固定アセットの取得に使う。写真、映像、撮影位置、入力文字、領域を運営・外部推論へ送らない。サーバーに保管する認証情報が将来必要になればGitHub Secretsを使い、配信されるJavaScriptに埋め込まない。共有は本人の操作で行う。ホスト側の通常のHTTPアクセス情報と、画像の処理は分けて説明する。

保存する状態は閲覧中の写真、指定範囲、モード別の編集値、カルーセルの順番、比較用JPEG。比較に元画像の追加展開は必要なく、カルーセル出力は一枚ずつ処理する。ページの再読み込みで失った場合は写真を選び直す。写真の用途、被写体と構図、詳細設定の選択だけは `localStorage` に保存して次回も使う。撮影の練習が自動で選んだ被写体は保存しない。保存できない環境や、Safariが保存内容を消した場合は初期値で動く。

## 検出

検出はNanoDet-PlusとONNX Runtime WebのWASMを使用。元のモデルにない花・靴・楽器などの小物・多くの果物は、同じモデルに[足した部分](../verification/detection-accuracy.md#花小物果物を見つける部分)で見つける。物体の自動検出を最初に使うときに固定アセット約18 MB（下の3つを合わせると約23 MB。圧縮前の大きさで、画面にはモデルが増えても収まるように「最大約30 MB」と表示する）を取得し、映像の推論はWorker内の2スレッドで行う（[速さの測定](../verification/live-composition.md#複数のcpuコアでの処理時間)）。

- 複数スレッドには、ページ、Worker、Workerが読み込むモジュールのすべてに `firebase.json` の専用ヘッダー（COOP・COEP）が要る。Safariはモジュール1つずつにも求める。ヘッダーがない、または2つ目のスレッドが10秒以内に始まらないときは、1スレッドで動かす。
- 人物が見つかったときだけ、顔と目の位置を調べる2つのBlazeFace（合わせて約1.3 MB）を追加で取得し、同じWorkerで動かす。
- 知っている種類が見つからないとき、主役をタップしたとき、主役と背景の明るさや色を比べるときは、目立つものの形を切り出すモデル（約3.4 MB、`scripts/train_outline_model.py` で学習）を取得し、続けて動かす。
- 撮影後や写真を選んだ後の提案を初めて調べるとき、ぶれを見分けるモデル（約260 KB）も取得する。
- 「消しゴム」と「古い写真」のモデルは、検出とは別の `repair-worker.js` が、初めて使うときに取得する。実行環境を合わせて消しゴムは約22 MB、古い写真は傷・色・顔のモデルで約36 MB（圧縮前）。画面には「最大約30 MB」「最大約40 MB」と表示する。
- 撮影中は、主役の切り出しに1.5秒を超える状態が3回続くと切り出しを止め、それまでの案内と目印に戻す。保存した写真では待つ。顔の位置は案内にだけ使い、個人の識別や容姿の評価はせず、保存も送信もしない。
- 風景の境目は低解像度の映像で見積もるためモデルを取得しない。
- 自動検出オフ・準備中・失敗時もカメラと選択した構図ガイドを使える。

### モデルの置き場所

モデル（`.onnx`・`.bin`）と、分けた実行環境（`.bin`）は、転送量の上限がないCloudflare Pagesから配信する。アプリのほかのファイルはFirebase Hostingに置く。

- 元のファイルは今までどおり `prototype/models/` と `prototype/vendor/` に置く。公開時に `scripts/model_host.py` が、`firebase.json` で1年間キャッシュさせている `.onnx` と `.bin` をCloudflareへ送り、アプリの取得先とWorkerのCSPを書き換える。置き場所のために手で直すものはない。
- 取得には `fetchModelFile("/models/…")` を使う。Cloudflareから取れないときは、Firebase Hostingにある同じファイルを使う。
- 手元と自動テストでは、アプリと同じ場所から読み込む。
- 実行環境は `application/wasm` として配る。Cloudflareはこの種類を圧縮し、種類の分からないファイルは圧縮しない。

[別の置き場所から読み込む検証](../../tests/check_model_host.py) · [公開の設定](../verification/free-release.md#配信を準備する)

### モデルのキャッシュ

モデルと実行環境はブラウザに1年間キャッシュさせ、2回目以降は通信せずに読み込む。

- ブラウザが一部を消したときに取り直す量を減らすため、1ファイルを5 MB以下にし、約15 MBの実行環境は3つに分けてWorker内でつなぐ。
- 古い内容が残らないよう、中身を変えたらファイル名（モデルはSHA-256の先頭8桁、実行環境はバージョンのフォルダ）と `firebase.json` のキャッシュ設定も変える。
- ほかのファイルは毎回配信元に確認し、更新をすぐ反映する。ブラウザがキャッシュを消した場合は取得し直す。

[キャッシュの検証](../../tests/check_model_cache.py) · [モデルとライブラリの出典](../../prototype/THIRD-PARTY.md)

## 英語表示

`/?lang=en` で開くと英語になる。英語ガイドのリンクとヘッダーの「English」から入り、「日本語」で戻る。

- 検索エンジンに日本語のトップを英語として登録させないため、ブラウザの言語では切り替えない。選択は保存せず、URLだけで決まる。
- 画面の文言は日本語のまま書き、スクリプトの文言は `t("…")` で囲む。英文は `prototype/messages-en.js` に日本語をキーとして置く。
- 撮影中の提案だけは、条件と一緒に読めるよう `bilingual("日本語", "English")` で並べて書く。
- 訳の不足、不要になった訳、画面に残った日本語は自動テストで見つける。

[Chromiumの自動テスト](../../tests/check_english_app.py)

## コード

1つの役割を1つのファイルに置き、`prototype/index.html` に書いた順で読み込む通常のスクリプトに分ける。

- スクリプトは同じ名前空間を共有し、同名の関数は後から読み込んだものに置き換わる。重複は[自動テスト](../../tests/check_photo_entry.py)で確かめる。
- 複数の画面で使う計算は `image-tools.js`、画面の部品は `ui-tools.js` に足し、各ファイルに書き直さない。
- 編集の補正は、操作（`〜-tools.js`）と計算を別のファイルにする。
- [通信の検証](../../tests/check_photo_privacy.py)は、`index.html` に書いたスクリプトと、テストに書いた一覧にないファイルを取得すると失敗する。Workerのモジュールやモデルを足したら、その一覧にも加える。

### 共通

| ファイル | 役割 |
|---|---|
| `language.js` | 日本語と英語の切り替え |
| `messages-en.js` | 英語の文言 |
| `app-views.js` | 画面の切り替え |
| `ui-tools.js` | ボタンやメッセージなど画面の部品 |
| `image-tools.js` | canvasと画像の計算 |
| `photo-reader.js` | 複数の写真を一枚ずつ読む処理 |
| `output-files.js` | JPEGの保存と共有 |
| `export-zip.js` | ZIPの作成 |
| `saved-choices.js` | 選択の保存 |
| `production-host.js` | 本番のサイトだけで使う設定 |

### 編集

| ファイル | 役割 |
|---|---|
| `photo-start.js` | 写真の入口 |
| `editor.js` | 写真の読み込みと操作の反映 |
| `output-format.js` | 保存する形式 |
| `output-picture.js` | 仕上がりの描画とJPEGの準備 |
| `framing-area.js` | 残す範囲の指定 |
| `photo-comparison.js` | 撮り直しの比較 |
| `comparison-card.js` | 比較カード |
| `carousel.js` | カルーセルの並びとまとめての書き出し |
| `carousel-design.js` | カルーセルの色合わせと見せ方 |

### 補正

| ファイル | 役割 |
|---|---|
| `photo-adjustments.js` | 写真ごとの選択と、明るさ・水平の操作 |
| `photo-drawing.js` | 選んだ補正を順に重ねる描画 |
| `photo-finder.js` | 写真を一枚ずつ調べる順番待ちと、結果の記憶 |
| `look-tools.js` | おまかせ補正とHDR風の操作 |
| `photo-look.js` | おまかせ補正とHDR風の計算 |
| `face-tools.js` | 顔の補正の操作 |
| `face-finder.js` | 顔と点を探す流れ |
| `face-retouch.js` | 顔の補正の計算 |
| `background-tools.js` | 背景ぼかしの操作 |
| `background-outline.js` | 主役やタップした所の輪郭を探し、足し引きする計算 |
| `background-picks.js` | タップの順番待ちと、残す範囲の記憶 |
| `background-blur.js` | 背景ぼかしの計算 |
| `detail-tools.js` | ノイズ消しと高画質化の操作 |
| `photo-detail.js` | その順番待ちと結果の記憶 |
| `detail-worker.js` | 写真を小さく分けて処理するWorker |
| `gpu-network.js` | WebGPUでのモデルの計算 |
| `repair-tools.js` | 古い写真の修復の操作 |
| `eraser-tools.js` | 消しゴムの操作 |
| `photo-layers.js` | 仕上がりに加工を重ねる操作と、戻す・やり直す |
| `picture-view.js` | 編集画面の写真の拡大と、調整前と調整後をバーで切り替える表示 |
| `mark-painter.js` | 写真の上をなぞって印を付ける部品 |
| `photo-repair.js` | 修復と消しゴムの順番待ち、結果の記憶、重ね方 |
| `repair-worker.js` | 傷・下書き・色を計算するWorker |
| `repair-models.js` | そのモデルの入力と出力 |
| `patch-fill.js` | 傷を似た模様で埋める計算 |
| `piece-fill.js` | 消した所を、写真のほかの所のまとまりで埋める計算 |
| `smallest-cut.js` | つなぎ目を決めるグラフカット |
| `photo-colors.js` | 推定した色の仕上げ |

### 撮影

| ファイル | 役割 |
|---|---|
| `camera.js` | 開始・停止・切り替え・復帰 |
| `camera-view.js` | 画面の表示 |
| `camera-stream.js` | カメラとの接続 |
| `camera-subject.js` | 被写体と構図の選択 |
| `camera-guidance.js` | 映像を見て案内を出す流れ |
| `camera-capture.js` | 写真の取り込み |
| `camera-return.js` | 読み込み直しをまたぐ記録 |
| `camera-tools.js` | ライト・色味の固定・ズーム・セルフタイマー・明るさ調整 |
| `camera-settings.js` | 詳細設定 |
| `camera-level.js` | 水準器 |
| `night-photo.js` | ナイトモードの撮影 |
| `night-worker.js` | ナイトモードの重ね合わせ |

### 案内

| ファイル | 役割 |
|---|---|
| `camera-suggestions.js` | 提案の一覧 |
| `camera-advisor.js` | 提案を一つに絞る処理 |
| `camera-messages.js` | 提案がないときの文 |
| `camera-motion.js` | 映像の揺れ |
| `composition.js` | 構図の目安 |
| `subject-choice.js` | 主役の選び方 |
| `picture-measure.js` | 明るさ・背景・位置の計測 |
| `person-advice.js` | 顔の位置からの計算 |

### 撮影後と振り返り

| ファイル | 役割 |
|---|---|
| `shot-review.js` | 直後の画面と撮った写真の一覧 |
| `photo-check.js` | 写真を調べる順番 |
| `photo-subjects.js` | 主役の探し直し |
| `photo-suggestions.js` | 提案の条件 |
| `photo-measure.js` | 鮮明さと傾きの計測 |
| `photo-advice.js` | 提案の表示 |
| `photo-practice.js` | 撮影の傾向とミッション |
| `memory-receipt.js` | 思い出レシートの操作 |
| `receipt-design.js` | 思い出レシートの描画 |

### 検出

`subject-detector.js` のほかは、Workerとそのモジュール。

| ファイル | 役割 |
|---|---|
| `subject-detector.js` | 画面側のやり取り |
| `detector-worker.js` | Workerの進行 |
| `model-files.js` | モデルと実行環境のファイルの取得。`detail-worker.js` も使う |
| `onnx-runtime.js` | 実行環境の読み込み。`repair-worker.js` も使う |
| `model-session.js` | モデルの読み込みと実行 |
| `boxes.js` | 枠の重なり |
| `object-model.js` | 物体 |
| `plush-finder.js` | ぬいぐるみ |
| `face-model.js` | 顔 |
| `face-points.js` | 顔の478点 |
| `outline-model.js` | 形の切り出し |
| `people-model.js` | 人の切り出し |
| `tap-model.js` | タップした所の人や物の切り出し |
| `outline-comparison.js` | 輪郭の両側の比較 |
| `blur-model.js` | 写真全体のぶれ |
