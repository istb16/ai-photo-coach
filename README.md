# ai-photo-coach

iPhone Safariを優先する、ブラウザ内で動くAI撮影コーチです。構図の案内を見ながら撮り、その場で直し、撮り直した一枚と見比べられます。写真と映像は端末の外に送りません。

[公開サイト](https://aipc.tk3.biz/) · [設計](docs/DESIGN.md)

## 試せること

全画面を日本語と英語で使えます。英語は `/?lang=en` で開きます。

**撮る**

- 人物・料理・モノ撮り・ぬい撮り・風景の構図を、映像に重ねて案内します。人物・料理・飲み物・動物・植物・乗り物・小物は端末内で見つけます。種類が分からない物も、目立っていれば枠で示します。シャッターは手動です。
- 前面と背面のカメラを切り替えられます。前面の映像は左右反転して見せ、写真は反転せずに保存します。
- グリッド・水準器・ライト・色味の固定・ズーム・明るさ調整・ナイトモード・セルフタイマーを、「詳細設定」で必要なものだけ追加できます。
- 撮った直後に、直せることと、撮り直すと良くなることを最大3つ提案します。撮り直しても前の写真は残ります。

**編集する**

- 「補正」のおまかせ補正とHDR風、「顔」の補正、「背景」のぼかし（残す人や物をタップで選べます）、「画質」のノイズ消しと高画質化、「消しゴム」、「古い写真」の傷と色あせの修復・カラー化を使えます。強さを変えられ、いつでも元に戻せます。
- 明るさと水平を手動で調整できます。残したい範囲を指定すると、枠の移動か余白かを案内します。
- 撮り直した二枚を同じ比率や輪郭で見比べ、比較カードに保存できます。

**保存する**

- 通常の写真は、映像全体をJPEGで保存します。
- Instagram向けには、ストーリーズ9:16、投稿3:4・4:5・正方形・横長、カルーセルをJPEGやZIPで保存します。

**練習する・残す**

- 選んだ写真の明るさ・色・構図の傾向を確認し、次に試す練習を撮影ガイドで始められます。
- 写真の撮影日と色を使って、思い出レシートを作れます。

## 開発する

Python 3だけで動きます。ビルドはありません。

```sh
python3 serve.py
```

`http://127.0.0.1:3000/` を開きます。カメラを別の端末で試すときはHTTPSが必要なので、[一時的なURLへの配信](docs/verification/free-release.md#公開前の版をiphoneで試す)を使います。

テストは、`serve.py` を動かしたまま別の端末で実行します。

```sh
python3 -m pip install -r tests/requirements.txt
python3 -m playwright install chromium webkit
python3 tests/run_checks.py          # すべて
python3 tests/run_checks.py camera   # 名前に camera を含むものだけ
python3 tests/run_checks.py --browser chromium --shard 1/4   # 4つに分けた1つ目だけ
```

| フォルダ | 中身 |
|---|---|
| `prototype/` | 配信するアプリ。[ファイルごとの役割](docs/design/architecture.md#コード) |
| `tests/` | ブラウザの自動テストと、認識の精度の測定 |
| `scripts/` | モデル・フォントの作成と、配信の準備 |
| `docs/` | [設計と検証の資料](docs/README.md) |

公開は[リリースの手順](docs/verification/free-release.md)に従います。リリースの動作確認はChromiumの自動テストを基準にし、端末固有の問題は見つかった時点でIssueにします。

## データと認証情報

写真・映像・入力した文字は端末内で処理します。写真の用途、被写体と構図、詳細設定の選択だけをブラウザの `localStorage` に保存します。撮影中に別のアプリへ移ると、戻ったときに撮影を続けるため、使っていたカメラの向きと枠の縦横比を一時的に `sessionStorage` に残します。カメラ検出を開始したときと、写真の提案、おまかせ補正・HDR風、顔の補正、背景ぼかし、ノイズ消しと高画質化を使ったとき、モデルと実行ファイルをCloudflare Pagesから取得し、取れないときはFirebase Hostingから取得します。静的アプリの利用に認証情報は不要です。Firebase HostingとCloudflare Pagesへの配信に必要な認証情報は、GitHub Actionsの `production` 環境のSecretsで管理します。ブラウザに配信されるコードへ認証情報を埋め込まないでください。

## 利用条件

Copyright (c) 2026 Takayuki Hirasawa. All rights reserved.

このアプリはオープンソースではありません。許可なく、コードや画面をコピー・改変・再配布すること、同じアプリや似たサービスとして公開すること、商用で使うこと、AIの学習データに使うこと、アプリの名前やデザインを流用することを禁止します。[公開サイト](https://aipc.tk3.biz/)は、誰でもそのまま使えます。詳しい条件は[LICENSE](LICENSE)にあります。

他の人が作った同梱モデル・実行ファイル・アイコン・フォントは、それぞれのライセンスに従います。出典とライセンスは[同梱コンポーネント](prototype/THIRD-PARTY.md)を参照してください。

This project is not open source. Copying, modifying, redistributing or reusing it without permission is prohibited. See [LICENSE](LICENSE).
