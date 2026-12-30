# 資料の案内

## 現在の設計

- [設計の入口](DESIGN.md) — 目的、提供する範囲、全体の決まり、公開の条件
- [撮影](design/camera.md) — 撮影中の案内、撮影画面の道具、撮影直後の画面、練習
- [編集と保存](design/editing.md) — 補正、比較、カルーセル、思い出レシート、保存
- [構成とデータ](design/architecture.md) — 配信、通信、検出、英語表示、コードのファイル一覧

仕様が変わったら、該当する文書を同じPRで更新します。

## 基準と検証の結果

- [ライブ構図ガイド](verification/live-composition.md)
- [撮影後の写真の提案](verification/photo-review.md)
- [認識と提案の精度](verification/detection-accuracy.md)
- [写真の通信と書き出し](verification/photo-privacy.md)

## 配信と公開

- [無料配信の設定と、公開の手順](verification/free-release.md)
- [撮影ガイドの公開と検証](verification/public-guides.md)
- [撮影ガイドのアクセス計測](verification/guide-analytics.md)
- [AdSenseの導入条件と、撮影・編集との分離](verification/adsense-isolation.md)

## iPhoneで不具合を再現するための資料

- [iPhone 15 Proでの確認手順](verification/ai-photo-coach-iphone15pro-checklist.md)
- [合成入力画像](verification/ai-photo-coach-iphone15pro-fixtures.zip)と[期待する書き出し画像](verification/ai-photo-coach-export-reference.zip)（合成入力画像は自動テストでも使います）
- [Instagramで比率を確かめるカード](verification/ai-photo-coach-instagram-cards.zip)
- [導線の静止モック](verification/ai-photo-coach-storyboards.pdf)と[3モードの静止見本](verification/ai-photo-coach-output-modes.pdf)

## 判断の経緯

公開前の検討の記録です。今の仕様とは違う部分があります。

- [市場・競合・研究・技術の調査](history/ai-photo-coach-research.md)
- [企画検証の初期案](history/ai-photo-coach-preimplementation.md)と[利用者確認の計画](history/ai-photo-coach-validation-plan.md)
- [投稿枠と範囲指定](history/ai-photo-coach-design-review.md)と[撮影助言の反例](history/ai-photo-coach-advice-review.md)
- [Safariでの入出力・復帰](history/ai-photo-coach-safari-design.md)
- [Instagram公式情報の照合](history/ai-photo-coach-instagram-output.md)と[投稿モードの詳細案](history/ai-photo-coach-output-modes.md)
- [初期のIssueの登録内容](history/backlog.md)
