# 同梱コンポーネントの配布元

- OpenCV Zoo NanoDet-Plus 416 のINT8チェックポイント。リポジトリ内のモデル配布ディレクトリのライセンスはApache-2.0。チェックポイントは変更なしで配布し、前処理と出力の読み取りは掲載デモを参照して実装した。[配布元とモデルの説明](https://github.com/opencv/opencv_zoo/tree/510899a2a0adb8c25957915fd030d66dbd553919/models/object_detection_nanodet) · [配布物のライセンス](models/LICENSE.txt)
- OpenCV Zoo YuNet（`yunet-2026may.onnx`、元の名前は `face_detection_yunet_2026may.onnx`）。変更なしで配布する。SHA-256は `ebafce4e3c118d6554634be5c27ab333b4c047a9a8c3faf1d7cf93101c22f0f0`。[配布元とモデルの説明](https://github.com/opencv/opencv_zoo/tree/48b10fa505aeb51fbd127fc60a5c660040e823b7/models/face_detection_yunet) · [MIT License](models/LICENSE-yunet.txt)
- Microsoft ONNX Runtime Web 1.26.0。npmパッケージのWASM用ファイルを変更なしで配布する。[配布元](https://www.npmjs.com/package/onnxruntime-web/v/1.26.0) · [MIT License](vendor/onnxruntime/LICENSE.txt) · [Third-Party Notices](vendor/onnxruntime/ThirdPartyNotices.txt)
- Lucide 1.96.0の一部のアイコン。`index.html` と撮影ガイドにSVGとして埋め込む。[配布元](https://www.npmjs.com/package/lucide-static/v/1.96.0) · [ISC License](vendor/lucide/LICENSE.txt)
- Noto Sans JP。Google Fontsの可変フォントから、画面で使う文字と太さ400〜800だけを `scripts/build_ui_font.py` で取り出し、WOFF2に変換して配布する。元ファイルのSHA-256は `c2f3b4d463500a2ddcd3849cded1fceeb9fd6d1c32e6cbecd568453ba50fc68f`。[配布元](https://github.com/google/fonts/tree/main/ofl/notosansjp) · [SIL Open Font License 1.1](vendor/noto-sans-jp/LICENSE.txt)
- Shippori Mincho SemiBold。スプラッシュのアプリ名と「送られません」の文に使う文字だけを、同じスクリプトで取り出して配布する。元ファイルのSHA-256は `bc7925544894a91466449adb73c6d943f50c3e53eb1c74d0673fe2dbafcd4d2d`。[配布元](https://github.com/google/fonts/tree/main/ofl/shipporimincho) · [SIL Open Font License 1.1](vendor/shippori-mincho/LICENSE.txt)

NanoDetのチェックポイントのSHA-256は `8dd32b85f2d273e9047f1d6b59e0b2fd008b1076338107bb547ac28942cdf90b`。公開の試験写真は配布ファイルに含まない。
