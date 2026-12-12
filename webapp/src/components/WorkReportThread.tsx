"use client";

import { useState } from "react";

export type WorkReportThreadMessage = { id: string; author: "COMPANY" | "STAFF"; kind: string; body: string; at: string | null; by: string | null; legacy?: boolean };

// 業務報告の差し戻しのやりとりを、チャットのように出す（ふだんは▽で畳んでおく）。
// 自分の側（会社が見る時は会社、スタッフが見る時はスタッフ）が右
export function WorkReportThread({ messages, viewer, defaultOpen = false }: { messages: WorkReportThreadMessage[]; viewer: "COMPANY" | "STAFF"; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  if (messages.length === 0) return null;
  return (
    <div data-testid="work-report-thread">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="text-xs font-semibold text-primary">
        {open ? "▲" : "▽"} 差し戻しのやりとり（{messages.length}件）
      </button>
      {open ? (
        <ul className="mt-2 flex flex-col gap-2 rounded-xl bg-background px-3 py-3">
          {messages.map((m) => {
            const mine = m.author === viewer;
            return (
              <li key={m.id} className={`flex flex-col ${mine ? "items-end" : "items-start"}`} data-author={m.author}>
                <span className="mb-0.5 text-[10px] text-muted">
                  {m.author === "COMPANY" ? "会社" : "スタッフ"}
                  {m.by ? `（${m.by}）` : ""}
                  {/* 機能を入れる前の差し戻しは、いつ・誰が差し戻したかが残っていない */}
                  {m.legacy ? "　以前の差し戻し（日時の記録なし）" : m.at ? `　${m.at}` : ""}
                </span>
                <p
                  className={`max-w-[85%] whitespace-pre-wrap break-words rounded-2xl px-3 py-2 text-xs ${
                    mine ? "rounded-br-sm bg-primary text-primary-foreground" : "rounded-bl-sm border border-border bg-white text-foreground"
                  }`}
                >
                  {m.kind === "REJECT" ? <span className="mb-0.5 block text-[10px] font-semibold opacity-80">差し戻し</span> : null}
                  {m.kind === "WITHDRAW" ? <span className="mb-0.5 block text-[10px] font-semibold opacity-80">取り下げ</span> : null}
                  {m.body}
                </p>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
