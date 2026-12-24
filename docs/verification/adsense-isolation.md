# AdSenseの導入条件と撮影・編集の分離

2026年12月24日に公式資料を確認した。[Issue #13](https://github.com/istb16/ai-photo-coach/issues/13) の結論は、現行の広告なし配信を続け、導入を判断する場合は、公開ガイド専用の別オリジンと別の配信先を先に用意すること。アカウント登録、同意画面、広告の表示にかかわらず、利用者は `https://aipc.tk3.biz/` から無料で撮影・編集・保存できる。AdSenseとは別に、公開ガイドのアクセス計測は[既存のHostingサイトにある別オリジン](guide-analytics.md)を使う。

## 掲載審査で確認する項目

- AdSenseの申請者は18歳以上。公開ガイドには独自の内容が必要で、サイトの確認とポリシー審査を経て、管理画面で `Ready` になったことを確認する。日英の短いガイドが現時点で審査基準を満たすかは未確認。ガイドの本文や操作を遮る広告、ナビゲーションや操作ボタンに近く誤タップにつながる広告は候補から外す。 [参加要件](https://support.google.com/adsense/answer/9724?hl=en) · [サイトの追加と確認](https://support.google.com/adsense/answer/12169212?hl=en) · [Google Publisher Policies](https://support.google.com/publisherpolicies/answer/10502938?hl=en)
- 掲載候補の実ドメインが決まったら、AdSenseの `Sites` 画面で、登録対象のドメインとガイドのホストが意図どおり審査対象になるかを確認する。所有権確認には、候補サイトで利用できる場合にメタタグまたは `ads.txt` を選ぶ。広告を配信する場合の `ads.txt` の公開先と販売者IDは管理画面の指示を照合する。審査、収益、広告の稼働は無料運営の前提に含めない。 [サイトの接続方法](https://support.google.com/adsense/answer/7584263?hl=en) · [ads.txt の設定](https://support.google.com/adsense/answer/12171612?hl=en)
- 広告側には、Googleなどの第三者への送信先、送信するデータ、目的、Cookie・IPアドレス等の扱い、同意の撤回やオプトアウト方法を分かりやすく開示する。写真、映像、EXIF、特徴量、入力文、写真の有無といった編集情報を広告側へ共有しない。 [Google Publisher Policies](https://support.google.com/publisherpolicies/answer/10502938?hl=en)

## 地域・年齢に応じた運用

| 対象 | 確認した条件と候補方針 |
| --- | --- |
| 日本 | 個人情報保護法上の取扱いと、公開ガイドへの広告タグ追加が電気通信事業法の外部送信規律の対象になるかを確認する。該当する場合は通知・公表など該当する措置を選び、送信データ、取扱者、利用目的を日本語で案内する。適用判断と実際の通信先の確認が終わるまでは配信を見送る。 [個人情報保護委員会の通則編](https://www.ppc.go.jp/personalinfo/legal/guidelines_tsusoku/) · [総務省の外部送信規律](https://www.soumu.go.jp/main_sosiki/joho_tsusin/d_syohi/gaibusoushin_kiritsu.html) |
| EEA・英国・スイス | Googleはパーソナライズ広告に、Google認定かつIAB TCF対応のCMPを求める。現地法が求める端末保存と、パーソナライズでの個人データ利用について、必要な同意・同意記録・撤回手段を確認する。非パーソナライズ広告も頻度制御や集計にCookie等を使い得る。このサービスでは必要な同意を確認できない場合、広告を要求しない。 [GoogleのCMP要件](https://support.google.com/adsense/answer/13554116?hl=en) · [EUユーザー同意ポリシー](https://www.google.com/about/company/user-consent-policy/) · [パーソナライズ広告と非パーソナライズ広告](https://support.google.com/adsense/answer/9007336?hl=en) |
| EUの子どもの同意 | 子どもに情報社会サービスを直接提供し、個人データ処理の根拠を本人の同意とする場合、保護者の同意が必要となる年齢の境界はEU加盟国により13〜16歳。EEAのCMP運用や米国のCOPPAと一律の年齢設定にせず、配信対象国の規則を確認する。 [欧州委員会の子どものデータ保護の解説](https://commission.europa.eu/law/law-topic/data-protection/rules-business-and-organisations/legal-grounds-processing-data/are-there-any-specific-safeguards-data-about-children_en) |
| 米国 | 適用される州法ごとに売却・共有やターゲティング広告のオプトアウト、GPCの取扱い、未成年の追加要件を確認する。GoogleのRDPとGPP対応は配信設定の候補。カリフォルニアでは適用される事業者が16歳未満と把握した利用者の個人情報を売却する場合、年齢に応じて本人または保護者からのオプトインが必要。地域ごとの要件を実装・検証できた範囲を配信候補とする。 [Googleの米国州法ガイド](https://support.google.com/adsense/answer/9560818?hl=en) · [GPPの対応](https://support.google.com/adsense/answer/14126816?hl=en) · [カリフォルニア州司法長官のCCPA解説](https://oag.ca.gov/privacy/ccpa) |
| 子ども・10代 | COPPAは13歳未満向けのサービスや、13歳未満からオンラインで個人情報を取得していることを実際に知っている運営者に適用される。Googleは該当するサイト等の申告またはタグ付けを求め、13歳未満向けの行動ベース広告を制限する。18歳という申請者の年齢条件は掲載サイトの利用条件と別。本サービスでは写真から年齢を推定せず、広告のための生年月日の収集も行わない。年齢・地域に関する条件を満たす運用を確認できない配信枠は広告なしで提供する。 [FTCのCOPPAルール](https://www.ftc.gov/legal-library/browse/rules/childrens-online-privacy-protection-rule-coppa) · [GoogleのCOPPA対応](https://support.google.com/publisherpolicies/answer/10436800?hl=en) |
| その他・地域不明 | 適用条件と同意の運用を確認した市場だけを配信の候補にする。地域・同意・広告可否の判定が不明または失敗した場合も、ガイドと撮影・編集への遷移は利用できる。 |

## 配信の境界

| 案 | 判断 |
| --- | --- |
| 現行の同一オリジンで広告なし | 採用中。 `aipc.tk3.biz` の静的ガイドと写真アプリを継続する。 |
| 同じ `aipc.tk3.biz` 内で、パスだけ分けて広告を読み込む | 採用しない。パスが違っても、同一オリジンのスクリプトが使えるDOMや保存領域の境界にはならない。 |
| 撮影・編集と広告掲載ガイドで別オリジンと別配信を使う | 将来の導入候補。無料で利用できるドメイン、審査対象、無料枠を確認してから決定する。可能なら登録可能ドメインも分け、親ドメインCookieの共有を避ける。 |

広告付きガイドを配信する場合は、次を実装条件とする。

1. 撮影・編集は既存のアプリ用ホストで配信する。広告・CMP・計測タグやそれらへの事前接続は、ガイド専用の配信物だけに閉じる。アプリとガイドでバンドル、サービスワーカー、保存領域、親ドメイン指定Cookieを共有しない。
2. 両者の移動は写真・EXIF・ユーザーIDを含まない固定の通常リンクにする。ガイドにアプリを埋め込まず、アプリ側でもHTTPヘッダーの `frame-ancestors 'none'` で埋め込みを拒む。CORSで編集データを公開せず、ウィンドウ間メッセージで連携しない。アプリ側のCSPは、現行のページの `connect-src 'none'` と検出ワーカーの同一オリジン取得という境界を保つ。 [MDNの同一オリジンポリシー](https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/Same-origin_policy)
3. 配信とロールバックはガイド側だけで行えるようにする。Firebase Hostingの無料枠はサイト単位でなくプロジェクト単位で、データ転送は月10 GBまで。未課金プロジェクトで上限を超えると配信が停止し得るため、採用時はアプリとガイドのFirebaseプロジェクトも分ける案を優先する。広告を無効にしても固定リンクと本文を残し、ガイド配信が停止した場合もアプリの直接URLで撮影・編集・保存できることを確認する。 [Firebase Hostingの複数サイト](https://firebase.google.com/docs/hosting/multisites) · [Firebase Hostingの使用量と価格](https://firebase.google.com/docs/hosting/usage-quotas-pricing)

## Chromiumでの確認

- **現行構成。** `tests/check_public_guides.py` でガイドのリクエストを配信元の静的アセットに限定し、日英ガイドからの撮影・編集への遷移を確認した。`tests/check_photo_privacy.py` で写真・カメラ操作のHTTP通信、書き出しのメタデータ、モデル読み込み後のオフライン撮影を確認した。
- **別オリジンの比較。** ChromiumのPlaywrightで、合成の編集DOM、`localStorage` キー、IndexedDBを持つ編集ページを用意した。同一ホストのガイドからは3つにアクセスでき、別ホストのガイドからは編集フレームのDOMが `SecurityError` になり、編集ページのキーとDBも見えなかった。HTTPSの2ホストはPlaywrightが返す合成ページを使い、実広告や利用者データは使っていない。この結果は採用候補のオリジン境界の確認で、実際のAdSenseやCMPの通信の検証は導入判断後に行う。
- **導入を決めた場合。** 候補ガイドを実際の別オリジンに配信し、ChromiumでガイドからのDOM・保存域へのアクセス拒否と、アプリが埋め込みを拒むことを確認する。新規訪問、同意、拒否、撤回、CMPの読み込み失敗、広告ブロックの各状態で、ガイド側の広告・CMPの通信先と保存データ、アプリ側で広告通信が発生しないことを記録する。写真を選ぶ、手動で撮る、JPEGやZIPを保存する各操作は、ガイド側で広告が利用できない条件でも通ることを確認する。
