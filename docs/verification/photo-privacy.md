# 画像の通信と書き出しの検証

[Issue #4](https://github.com/istb16/ai-photo-coach/issues/4)

## 再現手順

Python 3の環境に、テスト用の Playwright と Pillow を用意する。アプリの実行時には不要。

```sh
python -m pip install -r tests/requirements.txt
python -m playwright install chromium
python serve.py
```

別のターミナルで実行する。既存の Chromium を使う場合は、環境変数 `CHROMIUM_PATH` に実行ファイルのパスを指定する。

```sh
python tests/check_photo_privacy.py
```

公開用の配信結果を調べる場合は、同じコマンドにアプリのルートURLを渡す。カメラにはHTTPSかlocalhostが必要。試験には同梱の合成写真と、Chromiumの模擬カメラを使う。実際の写真や位置情報、カメラ権限の付与は不要。

GitHub Actionsの **Verify Firebase Hosting** は、本番と同じ `firebase.json` をローカルのHostingエミュレーターで読み込み、`check_hosting.py` と `check_photo_privacy.py` を実行する。カメラ権限と検出ワーカーのCSP、モデル・WASM・ライセンスの配信に加え、リポジトリの設定、設計文書、テストが配信対象外であることも確認する。検証用の `demo-ai-photo-coach` に本番用の認証情報は不要。

## 確認する内容

| 操作 | 合格条件 |
| --- | --- |
| 写真の選択、残す範囲の指定、比較と終了、ストーリーへの文字入力、JPEGとZIPの保存 | 初期表示後にHTTPリクエストが増えない |
| ダミーGPSを含むJPEGからの保存 | 入力ファイルにGPSのEXIFがある。出力JPEGとZIP内のJPEGにEXIF、XMP、コメントがない |
| カメラ開始とモデル準備 | 許可リスト内の静的ファイルのみを、同一オリジンから取得する。公開版では、モデルと実行環境の `.onnx` と `.bin` だけをCloudflare Pagesから取得する。HTTPリクエストにクエリ文字列や本文がなく、WebSocket接続もない |
| モデル準備後にChromiumをオフラインに変更 | オフライン切り替えの完了後に新たな推論結果を二回受け取り、手動シャッターで撮影したJPEGを保存できる |

オフラインで閉じたタブを再起動する場合、ワーカーを作り直す場合、初回からオフラインの場合の結果は、このテストの対象外。モデルとランタイムの配布元、バージョン、ライセンスは[同梱コンポーネント](../../prototype/THIRD-PARTY.md)に記録する。

## 検証結果

クラウドの試作サーバーに対し、Chromiumで上記の検証に合格。実際の人物・料理が写った別の試験画像でも、背景に物がある場面で候補を検出し、モデル準備後にオフラインで手動撮影して保存できることを確認した。検出精度の評価とSafari実機の結果は別途記録する。

## 公開先と実機で残る確認

- 公開先を作成した時点で同じテストを実行し、`detector-worker.js` に配信設定で指定したCSPが付いていることをレスポンスヘッダーで確認する。
- iPhone 15 ProのSafariでは、写真ライブラリからの取り込み、共有シートと保存先、カメラの再開、モデル準備後に回線を切った状態を[実機チェックリスト](ai-photo-coach-iphone15pro-checklist.md)に記録する。
