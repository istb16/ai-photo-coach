# 日英の公開撮影ガイド

[日本語版](../../prototype/guides/ja.html)と[英語版](../../prototype/guides/en.html)は、カフェの料理、旅行先の風景、友達の全身写真を扱う。図解はこのガイド用にCSSで制作した。リンク共有用の画像 `prototype/guides/share.png`（1200×630）も同じ図解から作り、アプリのトップと日英ガイドで使う。外部の写真素材・フォント・スクリプトは使用しない。英語版は、英語表示のアプリにある操作名で案内する。

ガイドの冒頭と末尾から撮影・編集を始められる。冒頭のリンクはChromiumで320×568と390×844の初期画面に収まることを確認する。ガイドから撮影画面へは固定の `/#camera`、編集へは `/` で移動する。英語版のリンクには、英語で表示するための `lang=en` だけを付ける（`/?lang=en#camera`、`/?lang=en`）。カメラへのアクセスは、アプリで本人が「カメラを開始」を押した時点で要求する。画像、EXIF、入力内容、識別子をリンクに付けない。ガイドは静的HTMLで広告を読み込まない。別オリジンと同意を条件とするアクセス計測の構成は [Google Analyticsの設定](guide-analytics.md) を参照。将来広告を載せる場合のオリジン分離と同意は [Issue #13](https://github.com/istb16/ai-photo-coach/issues/13) で扱う。

撮影中の案内の直し方は、別のページ（[日本語版](../../prototype/guides/advice-ja.html)と[英語版](../../prototype/guides/advice-en.html)）にまとめる。図は `prototype/guides/advice/` のSVGで、文字を入れず日英で共用する。このページではアクセスを計測しない。

## 検索・SNSからの導線確認

- 正式リリース後、日英の本番URLが200を返し、各ページの自己参照canonical、相互hreflang、サイトマップと一致することを確認する。Search Consoleを使う場合は `https://aipc.tk3.biz/sitemap.xml` を送信し、URL検査でクロールと登録の状況を見る。
- SNSでは各言語のガイドURLを使い、リンク共有時のタイトルと説明を確認する。SNS側の表示形式は媒体ごとに確認する。検証時は、共有用の公開URLだけを渡す。
- 日英それぞれの読み手がガイドだけを見て、撮影する場面と説明の言語、用途と形式を選べるか観察する。撮影を選んだ人は「カメラを開始」を押せた時点、編集を選んだ人は見本でプレビューを開けた時点を最初の操作とする。
- 実際の流入を確認する時は、参加者に検索結果またはSNSの共有リンクから入り、最初の操作まで進んだかを任意で伝えてもらう。記録は言語・入口・到達した操作・つまずいた箇所に絞る。写真、画像のファイル名、撮影日時、識別子は集めない。検索の表示回数と参加者の操作結果は別々に扱う。

### v0.4.0の本番確認

日英ガイドのHTTP 200、自己参照canonical、相互hreflang、`robots.txt` のサイトマップ指定、サイトマップに掲載されたURL、Open Graphのタイトルと説明を確認した。Chromiumでは公開ガイドから編集画面へ進み、見本写真のプレビューを表示した。日英のGA4ページビューの生成と撤回後の停止も確認し、テスト用リクエストはGoogleへ送る前に遮断した。掲載素材は本サービス用のCSS図解。

検索エンジンへの登録、SNS上での実際の表示、日英の読み手による確認、検索・SNSからの実流入は未確認。ガイド上の計測は閲覧を対象とするため、編集や撮影に進んだ人数は分からない。

### v0.7.0公開後の点検

2026年12月25日に本番の応答とChromiumのモバイル幅で確認し、次を修正した。

- 用途と形式は撮影中の画面では選べない。ガイドの手順を、カメラを始める前に選ぶ順に直した。
- 英語ガイドにはシャッターと保存の操作名がなかった。「撮影する」「JPEGを保存」を英語の意味と並べて載せた。
- アプリのトップには説明文・canonical・Open Graphがなく、全ページで共有用の画像がなかった。これらを追加し、日英以外の言語向けの `x-default` には英語ガイドを指定した。

言語別の読み手による確認と公開後の実流入は、[Issue #12](https://github.com/istb16/ai-photo-coach/issues/12) に残す。Chromiumの自動チェックはガイド間の移動、フォーマットの案内、偽の映像を使った手動撮影、見本写真の編集を対象とする。

- [Google Search Centralの多言語ページ設定](https://developers.google.com/search/docs/specialty/international/localized-versions)
- [Google Search Centralのサイトマップ作成と送信](https://developers.google.com/search/docs/crawling-indexing/sitemaps/build-sitemap)
- [Open Graph protocol](https://ogp.me/)
