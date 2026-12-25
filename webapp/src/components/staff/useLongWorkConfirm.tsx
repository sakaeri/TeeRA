"use client";

import { useState, type ReactNode } from "react";
import { ConfirmDialog } from "@/components/ConfirmDialog";

// 長すぎる勤務を出す前に一度だけ確かめる。questionがnullなら聞かずにそのまま進める
export function useLongWorkConfirm(): { confirmLongWork: (question: string | null, run: () => void) => void; longWorkDialog: ReactNode } {
  const [asking, setAsking] = useState<{ question: string; run: () => void } | null>(null);
  return {
    confirmLongWork: (question, run) => (question ? setAsking({ question, run }) : run()),
    longWorkDialog: asking ? (
      <ConfirmDialog
        message={`${asking.question}合っていますか？`}
        confirmLabel="合っています"
        cancelLabel="時刻を直す"
        danger={false}
        pending={false}
        onConfirm={() => {
          setAsking(null);
          asking.run();
        }}
        onCancel={() => setAsking(null)}
      />
    ) : null,
  };
}
