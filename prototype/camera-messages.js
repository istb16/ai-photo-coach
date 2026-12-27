"use strict";

// What the camera says about the live picture and about the photo just taken.
const messages = {
  idle: t("カメラを開始すると、構図と明るさのガイドが表示されます。"),
  ready: t("撮りたい位置でシャッターを押せます"),
  checking: t("位置と明るさを確認しています"),
  uncertain: t("グリッドを目安に構図を決めましょう"),
  right: t("カメラを少し右に向けましょう"),
  left: t("カメラを少し左に向けましょう"),
  up: t("カメラを少し上に向けましょう"),
  down: t("カメラを少し下に向けましょう"),
  closer: t("もう少し近づいてみましょう"),
  edge: t("枠の端にあります。少し引きましょう"),
  fullEdge: t("頭上と足元が入るよう引きましょう"),
  headTight: t("頭上が狭めです。少し上へ向けましょう"),
  headWide: t("頭上が広めです。少し下へ向けましょう"),
  eyesLow: t("目元を上の線へ。少し下に向けましょう"),
  eyesHigh: t("目元を上の線へ。少し上に向けましょう"),
  eyesSet: t("目元が上の線に合っています"),
  gazeRight: t("顔の向く側を広く。少し右に向けましょう"),
  gazeLeft: t("顔の向く側を広く。少し左に向けましょう"),
  groupEdge: t("端の人が切れそうです。少し引きましょう"),
  groupGap: t("端の人に少し寄ってもらいましょう"),
  faceDark: t("顔が暗めです。光の向きを変えましょう"),
  marked: t("目印を見ながら位置を決めましょう"),
  framed: t("主役が中央付近に入っています"),
  dark: t("暗めです。光のある方へ向けましょう"),
  backlit: t("中央が暗めです。光の向きを変えましょう"),
  bright: t("明るめです。光源を枠から外しましょう"),
};

const adviceIcons = {
  right: "right", left: "left", up: "up", down: "down", closer: "closer",
  edge: "wider", fullEdge: "wider", groupEdge: "wider",
  headTight: "up", headWide: "down", eyesHigh: "up", eyesLow: "down", gazeRight: "right", gazeLeft: "left",
  faceDark: "sun", dark: "sun", backlit: "sun", bright: "sun",
};

// The same observations after the capture, when the camera can no longer be moved for this photo.
const shotNotes = {
  right: t("主役が右寄りです。撮り直すなら、カメラを少し右へ向けましょう。"),
  left: t("主役が左寄りです。撮り直すなら、カメラを少し左へ向けましょう。"),
  up: t("主役が上寄りです。撮り直すなら、カメラを少し上へ向けましょう。"),
  down: t("主役が下寄りです。撮り直すなら、カメラを少し下へ向けましょう。"),
  closer: t("主役が小さめです。撮り直すなら、もう少し近づきましょう。"),
  edge: t("主役が枠の端にあります。全体を残すなら、少し引いて撮り直しましょう。"),
  fullEdge: t("頭上か足元の余白が少なめです。撮り直すなら、少し引きましょう。"),
  headTight: t("頭上の余白が少なめです。撮り直すなら、カメラを少し上へ向けましょう。"),
  headWide: t("頭上の余白が広めです。撮り直すなら、カメラを少し下へ向けましょう。"),
  eyesLow: t("目元が上の線より下にあります。撮り直すなら、カメラを少し下へ向けましょう。"),
  eyesHigh: t("目元が上の線より上にあります。撮り直すなら、カメラを少し上へ向けましょう。"),
  eyesSet: t("目元が上の線の近くに入っています。"),
  gazeRight: t("顔の向く側の余白が少なめです。撮り直すなら、カメラを少し右へ向けましょう。"),
  gazeLeft: t("顔の向く側の余白が少なめです。撮り直すなら、カメラを少し左へ向けましょう。"),
  groupEdge: t("端の人が枠の端に近めです。撮り直すなら、少し引きましょう。"),
  groupGap: t("端の人が少し離れています。撮り直すなら、少し寄ってもらいましょう。"),
  faceDark: t("顔が周りより暗めです。撮り直すなら、顔に光が当たる向きを試しましょう。"),
  framed: t("主役が中央付近に入っています。"),
  dark: t("暗めに写っています。撮り直すなら、光のある方へ向きを変えましょう。"),
  backlit: t("中央が周りより暗めです。撮り直すなら、主役に光が当たる向きを試しましょう。"),
  bright: t("明るい部分が広めです。撮り直すなら、光源を枠から外してみましょう。"),
};
