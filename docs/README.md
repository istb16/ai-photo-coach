# 設計資料

## 現在の設計

- [DESIGN.md](DESIGN.md) — サービスの目的、初版の範囲、構成、公開判断。仕様が変わった場合はこの文書を更新します。
- [BACKLOG.md](BACKLOG.md) — 基本機能と追加機能のIssue本文。各項目に完了条件を記載しています。

## 判断の経緯

- [市場・競合・研究・技術の調査](history/ai-photo-coach-research.md)
- [企画検証の初期案](history/ai-photo-coach-preimplementation.md)と[利用者確認の計画](history/ai-photo-coach-validation-plan.md)
- [投稿枠と範囲指定](history/ai-photo-coach-design-review.md)と[撮影助言の反例](history/ai-photo-coach-advice-review.md)
- [Safariでの入出力・復帰](history/ai-photo-coach-safari-design.md)
- [Instagram公式情報の照合](history/ai-photo-coach-instagram-output.md)と[投稿モードの詳細案](history/ai-photo-coach-output-modes.md)

## 検証資料

- [無料配信と初回公開の確認](verification/free-release.md)
- [AdSenseの導入条件と撮影・編集の分離](verification/adsense-isolation.md)
- [ライブ構図ガイドの基準とChromiumでの検証](verification/live-composition.md)
- [撮影後の写真の提案の基準と検証](verification/photo-review.md)
- [認識と提案の精度の測り方と結果](verification/detection-accuracy.md)
- [写真の通信と書き出しの自動検証](verification/photo-privacy.md)
- [iPhone 15 Proで不具合を再現するための資料](verification/ai-photo-coach-iphone15pro-checklist.md)
- [合成入力画像](verification/ai-photo-coach-iphone15pro-fixtures.zip)と[期待する書き出し画像](verification/ai-photo-coach-export-reference.zip)
- [Instagramで比率を確かめるカード](verification/ai-photo-coach-instagram-cards.zip)
- [導線の静止モック](verification/ai-photo-coach-storyboards.pdf)と[3モードの静止見本](verification/ai-photo-coach-output-modes.pdf)
