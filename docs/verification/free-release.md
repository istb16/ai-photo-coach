# 無料配信と初回公開の確認

[Issue #5](https://github.com/istb16/ai-photo-coach/issues/5) · [現在の仕様](../DESIGN.md)

## 配信先と設定

本番は **Firebase Hosting（Sparkプラン）** を使う。norythiaと同じく、GitHub Actionsから静的ファイルを配信し、`tk3.biz` のサブドメインでHTTPS公開する。撮影コーチ用のFirebaseプロジェクトを分け、既存サイトへの上書きを防ぐ。 [norythiaのデプロイ設定](https://github.com/istb16/norythia/blob/main/docs/development/deployment.md)

| 項目 | 設定 |
| --- | --- |
| GitHubリポジトリ／本番ブランチ | `istb16/ai-photo-coach` ／ `main` |
| 配信先 | 撮影コーチ専用のFirebase Hosting |
| モデルの配信先 | Cloudflare Pages（無料プラン）のプロジェクト `aipc-models`。[役割と仕組み](../design/architecture.md#モデルの置き場所) |
| 公開ディレクトリ | `prototype`。ビルドは不要 |
| 公開予定URL | `https://aipc.tk3.biz` |
| 既定のURL | Firebaseが付与する `https://<プロジェクトID>.web.app` |
| デプロイ | `vMAJOR.MINOR.PATCH` のタグで通常のGitHub Releaseを公開すると `Deploy Firebase Hosting` が実行される |
| 実行時のサービス | 静的配信とHTTPS。Functions・有料API・利用者アカウントは不要 |

Firebase Hostingの無料枠は保存10 GB、転送10 GB／月で、単一ファイルの上限は2 GB。配信ファイルのうち最大は、3つに分けたWASMの1つで約4.9 MB。自動検出の取得量はすべてのモデルとランタイムを合わせて約21 MBで、実際の転送量は圧縮で減る。「消しゴム」と「古い写真」のモデル（合わせて約24 MB）は、それらを初めて使うときだけ取得する。モデルとランタイムは1年間キャッシュされるため、キャッシュが残っている再訪では転送しない。モデルとランタイムの大部分はCloudflare Pagesから配り、Firebaseの転送枠を使わない。Cloudflare Pagesの制限は1ファイル25 MiB、全部で2万ファイル。 [Cloudflare Pagesの制限](https://developers.cloudflare.com/pages/platform/limits/) Sparkで転送枠を超えると短い猶予後に配信が停止するため、公開後はHostingのUsageで転送を確認する。 [Firebase Hostingの使用量と料金](https://firebase.google.com/docs/hosting/usage-quotas-pricing)

## 公開までの順序

1. **実装とブラウザ検証。** 公開範囲の機能をChromiumの自動テストで検証する。
2. **配信準備。** Firebase Hostingの設定、GitHub Actions、配信ファイル、HTTPヘッダーと通信を確認し、公開候補のコミットを記録する。
3. **本番公開。** ブラウザと配信の検証を通過した候補版を配信し、`aipc.tk3.biz` のHTTPSと主要なファイルの応答を確認する。

定例の実機確認は終了した。端末固有の問題が報告されたら、端末・OS・ブラウザ・利用バージョン・再現手順を添えて個別の不具合Issueにする。 [iPhone 15 Proの再現資料](ai-photo-coach-iphone15pro-checklist.md)

GitHub Actionsの **Verify prototype** はPRと `main` でChromiumの自動確認を実行する。フィード4比率、ストーリーの文字、カルーセルZIPの順序、写真処理中の通信、カメラ権限拒否や検出失敗後の復帰を確認する。カメラには模擬入力、写真には同梱の合成画像を使う。手元では、`python3 serve.py` を起動してから `python3 tests/run_checks.py` で同じ確認を並べて実行する。`python3 tests/run_checks.py camera` のように名前の一部を渡すと、その確認だけを実行する。

Linux版Playwright WebKitでも、合成写真の読み込み、トリミング、JPEGとZIPの保存を検証する。実際の検出ワーカーを起動した後、オフラインにして合成フレームを2枚処理できることも確認する。iPhoneの権限画面、写真ライブラリ、HEIC／HDR、OSの保存先やInstagramの表示は、この自動テストの検証範囲外。手元で再実行する場合は、PlaywrightのWebKitを導入して `python3 tests/check_instagram_outputs.py --browser webkit` と `python3 tests/verify_detector_runtime.py` を使う。

構図ガイドは、模擬の検出結果を使って案内の方向、候補が拮抗したときの保留、暗い場面での手動撮影を確認する。見切れの案内は、タッチ・キーボードによる範囲指定と解除、枠の移動と余白への切り替えを確認する。撮り直し比較は、投稿モードを変えたときの分離と、終了・再開後の写真の順序を確認する。 [Issue #2](https://github.com/istb16/ai-photo-coach/issues/2)

ストーリーは、模擬カメラの画面でグリッドと被写体枠が表示されている状態から手動撮影し、保存した9:16のJPEGにはガイドが写り込まないことを画素で確認する。フィード3:4、ストーリー9:16、並べ替えたカルーセルZIP内のJPEGでは、回転・左右反転のEXIFを付けた合成画像を使い、寸法と四隅の色の位置を確認する。 [Issue #3](https://github.com/istb16/ai-photo-coach/issues/3)

### 配信を準備する

1. 撮影コーチ専用のFirebaseプロジェクトをSparkで作成し、Hostingを有効にする。専用のサービスアカウントにだけ、本番配信に必要なFirebase Hosting Admin、API Keys Viewer、Service Usage Consumerを設定する。 [norythiaの権限設定](https://github.com/istb16/norythia/blob/main/docs/development/deployment.md#デプロイの設定)
2. GitHubで環境 `production` を作る。配信元を制限する場合は手動確認用の `main` ブランチと、公開に使うリリースタグを許可する。環境のSecretsに `FIREBASE_PROJECT_ID` と `FIREBASE_SERVICE_ACCOUNT`（サービスアカウントのJSON）を登録する。認証情報をリポジトリ、ログ、配信ファイルへ含めない。 [GitHubの環境設定](https://github.com/istb16/ai-photo-coach/settings/environments)
3. Cloudflareで、アカウントの「Cloudflare Pages」の「編集」だけを許可したAPIトークンを作り、環境 `production` のSecretsに `CLOUDFLARE_API_TOKEN` と `CLOUDFLARE_ACCOUNT_ID` を登録する。プロジェクト `aipc-models` は、初回の実行時に自動で作る。Secretsがないときは警告を出し、モデルもFirebase Hostingから配る。 [APIトークンの作り方](https://developers.cloudflare.com/pages/how-to/use-direct-upload-with-continuous-integration/)
4. `main` の **Deploy Firebase Hosting** を手動実行する。Cloudflareの認証も確認し、モデルを本番用のURLへ送る。プロジェクトを作った直後は、URLの証明書ができるまで十数分かかり、確認が失敗することがある。その場合は時間をおいて再実行する。Firebaseへ読み取り専用で認証し、指定したプロジェクトの既定のHostingサイトを取得できることを確認する。手動実行ではアプリを配信しない。 [Firebase Hostingのサイト取得API](https://firebase.google.com/docs/reference/hosting/rest/v1beta1/projects.sites/get)

### 公開前の版をiPhoneで試す

`main` で **Preview on Firebase Hosting** を手動実行し、試したいブランチ名を入力すると、そのブランチを一時的なURLに配信する。URLは実行結果のSummaryに出る。GitHubはSecretsの値を隠すので、`***` の部分をFirebaseのプロジェクトIDに読み替える。本番の `aipc.tk3.biz` は変わらない。URLは7日で消え、次に実行すると同じ場所が新しい内容に置き換わる。URLを知っている人は誰でも開ける。 [Firebaseのプレビュー チャンネル](https://firebase.google.com/docs/hosting/test-preview-deploy)

モデルは `trial.` で始まるCloudflare Pagesの別のURLに置くので、本番のモデルは変わらない。

ブランチの `tests/device/` に測定用のページがあれば、`/device/` で一緒に配信する。本番には含まれない。

### 最終確認を通過した版を公開する

1. 正式リリースを出すときに、前回の正式版からの変更をまとめて次のバージョンを決める。互換性を壊す変更はMAJOR、互換性を保つ機能追加はMINOR、互換性を保つ修正はPATCHを上げる。開発中のPRごとにバージョンは上げない。 [Semantic Versioning 2.0.0](https://semver.org/lang/ja/)
2. 最終確認を通過した `main` のコミットに、`vMAJOR.MINOR.PATCH` の注釈付きGitタグを作ってpushする。たとえば `git tag -a v0.1.0 -m "Release v0.1.0" <確認済みコミットのSHA>` と `git push origin v0.1.0` を使う。バージョン文字列は例。公開済みのタグは付け替えない。
3. GitHubのReleasesでそのタグを選び、タイトルと本文に同じバージョンを記載する。本文には前の正式版からの主な変更・修正と、利用者に影響する制限や変更点を記す。通常のReleaseとして公開すると、ワークフローがタグの形式、`main` との関係、Firebaseの認証を確認し、タグが指すコミットを `live` に配信する。モデルは先にCloudflare Pagesへ送り、内容とヘッダーを確かめる。そこで失敗したら、アプリは配信しない。プレリリースと下書きは配信対象外。 [GitHubのリリース画面](https://github.com/istb16/ai-photo-coach/releases)
4. `web.app` で動作を確認する。FirebaseのHostingで `aipc.tk3.biz` をカスタムドメインとして登録し、表示されたDNSレコードを追加する。Firebaseで接続とTLS証明書の状態を確認し、`python3 tests/check_hosting.py https://aipc.tk3.biz` を実行する。 [Firebaseのカスタムドメイン設定](https://firebase.google.com/docs/hosting/custom-domain)

### 配信時に確認すること

- `/` で編集画面が開き、`/detector-worker.js` のCSPに `default-src 'none'` と、`connect-src` に自分のサイトとCloudflare PagesのURLだけ、画像検出に必要な `'wasm-unsafe-eval'` があることを確認する。ページの `Permissions-Policy` は `camera=(self), microphone=(), geolocation=()`。モデルとWASMが配信され、存在しないファイルが404になることも確認する。 [Firebaseのヘッダー設定](https://firebase.google.com/docs/hosting/full-config#headers)
- Playwrightを用意し、`python tests/check_release_fallbacks.py <HTTPSルートURL>` で既存写真の編集、検出オフ、読込中、取得失敗時の手動撮影を確認する。通信と書き出しも同じ配信先で確認する。 [Issue #4](https://github.com/istb16/ai-photo-coach/issues/4)
- 配信後に撮影や保存を妨げる問題が見つかった場合は、Firebase Hostingのリリース履歴から直前の正常な版へ戻す。初回公開で戻せる版がなければ、該当サイトの配信を止め、修正版を確認する。 [Firebaseのロールバック](https://firebase.google.com/docs/hosting/manage-hosting-resources#roll-back)

正式リリース後のワークフローは、Firebaseの標準ドメインと `aipc.tk3.biz` の両方でHTTPヘッダーと配信ファイルを確認する。公開直後のチェックが失敗した場合は5秒、10秒、20秒の間隔で再確認する。最後まで条件を満たさなければジョブは失敗する。

Firebase HostingのエミュレーターとChromiumで、ヘッダー、存在しないファイルの404、検出オフ・読み込み待ち・取得失敗時の手動撮影、写真処理中の追加通信がないことを確認した。本番配信の判断にこれらの自動テストを使う。

## 初版の紹介文

> 撮りたいものに合わせて構図を整える、無料のWeb撮影コーチです。ブラウザのカメラでグリッドと明るさを確認し、好きなタイミングで撮影できます。人物や一部の料理は、検出できたときに位置を案内します。撮影済みの写真も、フィード、ストーリー、カルーセル用に整えて保存できます。利用に会員登録は不要です。
>
> 写真とカメラ映像はブラウザ内で処理します。自動検出を使う場合は、モデルなどの固定ファイルをCloudflareから取得します。配信元とCloudflareにはページや固定ファイルへの通常のアクセス情報が届きます。自動検出はいつでもオフにできます。Instagramへは、保存した画像を利用者自身が選んで投稿します。

アプリでは、撮影・編集のどちらからも、ヘッダーの「写真の取り扱い」を開ける。写真を選ぶ前に、端末内処理、モデル取得時の通信、書き出し時のGPS除去と共有の扱いを確認できる。

## iPhone固有の不具合を調べるときの参考

関連する問題が報告された場合に、以下から該当する手順を使う。同じバージョンで、iOSのバージョン、電源・充電状態、回線、開始時に端末が冷えていたかを記録する。操作は本人一人で行い、人物の代わりに一人で再現しやすい料理を最初の題材にできる。準備時間はページ表示からではなく、カメラ許可後に映像が出た時点から測る。

| 条件 | 操作と記録 | 確認する挙動 |
| --- | --- | --- |
| 初回取得・普段の回線 | 対象サイトのデータを消して開く。検出準備完了と最初の候補表示までの時間を別々に記録する。読み込み中に撮影する操作は、取得を中断するため別の試行で確認する | 準備を待たずに撮影できる。初回取得に待ちが生じる場合は、必要な案内が画面に出る |
| 再訪・普段の回線 | 同じ公開候補を閉じて開き直し、準備時間を記録。キャッシュの命中を確認していない場合は「再訪」と記録 | 再訪時も撮影・保存まで進める |
| 遅い回線・取得失敗 | 遅い回線が再現できる場合は回線条件を記録。準備中に撮影し、再度カメラを開いて検出をオフにし、保存まで進む | 検出を待たずに撮影でき、取得できない場合もグリッドや既存写真の編集を使える |
| 検出あり・検出なし | 同じ場面と明るさでそれぞれ約3分のカメラプレビュー後、撮影・保存・カメラ再開を3回行う。各試行の前に端末の状態を揃える。操作の引っ掛かり、シャッターの反応、端末の温かさ、映像停止や温度警告の有無を記録 | 操作に支障のある停止・遅延や温度警告が出た場合は検出の既定値や推論間隔を見直し、再測定する。温度警告が出た時点で試行を終了する |

### 記録欄

| 日付・候補版 | iOS・電源状態 | 回線・訪問条件 | 映像から準備完了まで | 映像から最初の候補まで | 撮影・保存・カメラ再開時の反応 | 温かさ・警告 | 判定・補足 |
| --- | --- | --- | --- | --- | --- | --- | --- |
|  |  |  |  |  |  |  |  |

HEIC、共有シート、Instagramの表示に関する不具合は、該当する症状と再現手順を個別のIssueに記録する。 [iPhone 15 Proの再現資料](ai-photo-coach-iphone15pro-checklist.md)
