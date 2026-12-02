"use client";

import { useSyncExternalStore } from "react";

const KEY = "teera:calendar:showCancelled";
const EVENT = "teera:showCancelled";
// ブラウザに保存できない環境（プライベートモードなど）では、開いている間だけ覚えておく
let memory = false;

function read() {
  try {
    const v = window.localStorage.getItem(KEY);
    return v === null ? memory : v === "1";
  } catch {
    return memory;
  }
}

function subscribe(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener(EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(EVENT, onChange);
  };
}

// カレンダーに「キャンセル済み・取消・変更前・削除」を出すか（ふだんは出さない）。
// 人ごと・端末ごとの見た目の好みなので、ブラウザに覚えておく
export function useShowCancelled() {
  const show = useSyncExternalStore(subscribe, read, () => false);
  function toggle() {
    memory = !show;
    try {
      window.localStorage.setItem(KEY, memory ? "1" : "0");
    } catch {
      // 保存できなくても、開いている間は切り替えたまま
    }
    window.dispatchEvent(new Event(EVENT));
  }
  return [show, toggle] as const;
}
