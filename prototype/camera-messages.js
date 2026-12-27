"use strict";

// What the camera says when it has nothing to suggest. Suggestions are in camera-suggestions.js.
const messages = {
  idle: t("カメラを開始すると、構図と明るさのガイドが表示されます。"),
  ready: t("撮りたい位置でシャッターを押せます"),
  checking: t("位置と明るさを確認しています"),
  uncertain: t("グリッドを目安に構図を決めましょう"),
  eyesSet: t("目元が上の線に合っています"),
  marked: t("目印を見ながら位置を決めましょう"),
  framed: t("主役が中央付近に入っています"),
};

// The same after the capture.
const shotNotes = {
  eyesSet: t("目元が上の線の近くに入っています。"),
  framed: t("主役が中央付近に入っています。"),
};
