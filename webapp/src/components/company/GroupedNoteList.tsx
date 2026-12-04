"use client";

import { useId, useState, type ReactNode } from "react";
import { MAX_NOTE_TITLE_LENGTH } from "@/lib/noteAttachments";

// 社内メモ（スタッフ・依頼主）の一覧。同じタイトルのメモは1つの塊にまとめて古い順（時系列）に並べ、
// タイトルなしのメモは今まで通り1件ずつ並べる。塊もメモも、最後に書いた日が新しい順。
// 例：「請求書」→ 2026年はAさんにメール → 翌年はBさんにメール

export type GroupableNote = {
  id: string;
  title: string | null;
  // 固定（管理メモ）。固定した塊・メモはいちばん上に出す
  pinned?: boolean;
  authorName: string;
  createdAt: string;
};

type Item<N> = { kind: "group"; title: string; notes: N[] } | { kind: "single"; note: N };

const itemPinned = <N extends GroupableNote>(it: Item<N>) => (it.kind === "group" ? it.notes.some((n) => n.pinned) : Boolean(it.note.pinned));

// notes は新しい順で渡される
function groupNotes<N extends GroupableNote>(notes: N[]): Item<N>[] {
  const items: Item<N>[] = [];
  const groups = new Map<string, N[]>();
  for (const n of notes) {
    if (!n.title) {
      items.push({ kind: "single", note: n });
      continue;
    }
    const existing = groups.get(n.title);
    if (existing) {
      existing.push(n);
    } else {
      const list = [n];
      groups.set(n.title, list);
      items.push({ kind: "group", title: n.title, notes: list });
    }
  }
  // 塊の中は古い順（上から読むと経緯が分かる）。固定したものはいちばん上（並びは保ったまま）
  const ordered = items.map((it) => (it.kind === "group" ? { ...it, notes: [...it.notes].reverse() } : it));
  return [...ordered.filter(itemPinned), ...ordered.filter((it) => !itemPinned(it))];
}

export function noteTitles(notes: GroupableNote[]): string[] {
  return [...new Set(notes.map((n) => n.title).filter((t): t is string => Boolean(t)))];
}

// メモ作成のタイトル欄（既に使ったタイトルが候補に出る）
export function NoteTitleInput({ value, onChange, titles }: { value: string; onChange: (v: string) => void; titles: string[] }) {
  const listId = useId();
  return (
    <label className="mb-2 flex flex-col gap-1 text-xs text-muted">
      タイトル（任意・同じタイトルのメモは1つにまとまります）
      <input
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        list={listId}
        maxLength={MAX_NOTE_TITLE_LENGTH}
        placeholder="例：請求書"
        className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
        data-testid="note-title-input"
      />
      <datalist id={listId}>
        {titles.map((t) => (
          <option key={t} value={t} />
        ))}
      </datalist>
    </label>
  );
}

export function GroupedNoteList<N extends GroupableNote>({
  notes,
  renderBody,
  pending,
  onDelete,
  onSetTitle,
  onContinue,
  onTogglePin,
}: {
  notes: N[];
  renderBody: (note: N) => ReactNode;
  pending: boolean;
  onDelete: (note: N) => void;
  onSetTitle: (note: N, title: string | null) => void;
  onContinue: (title: string) => void;
  // 渡したときだけ「固定」「固定を外す」を出す（塊は塊ごと、タイトルなしはその1件）
  onTogglePin?: (note: N, pinned: boolean) => void;
}) {
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const [editingId, setEditingId] = useState<string | null>(null);
  const [titleDraft, setTitleDraft] = useState("");
  const listId = useId();
  const titles = noteTitles(notes);
  const items = groupNotes(notes);

  function toggle(title: string) {
    setClosed((prev) => {
      const next = new Set(prev);
      if (next.has(title)) next.delete(title);
      else next.add(title);
      return next;
    });
  }

  function footer(n: N) {
    if (editingId === n.id) {
      return (
        <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
          <input
            type="text"
            value={titleDraft}
            onChange={(e) => setTitleDraft(e.target.value)}
            list={listId}
            maxLength={MAX_NOTE_TITLE_LENGTH}
            placeholder="タイトル（空にするとタイトルなし）"
            className="min-w-0 flex-1 rounded-md border border-border px-2 py-1 text-sm"
            data-testid="note-title-edit"
            autoFocus
          />
          <button type="button" onClick={() => setEditingId(null)} className="rounded-md border border-border px-2 py-1">
            やめる
          </button>
          <button
            type="button"
            disabled={pending}
            onClick={() => {
              onSetTitle(n, titleDraft.trim() || null);
              setEditingId(null);
            }}
            className="rounded-md bg-primary px-2 py-1 font-semibold text-primary-foreground disabled:opacity-60"
          >
            保存
          </button>
        </div>
      );
    }
    return (
      <div className="mt-2 flex items-center justify-between gap-2 text-xs text-muted">
        <span>
          {n.createdAt} {n.authorName}
        </span>
        <span className="flex items-center gap-3">
          {onTogglePin && !n.title ? (
            <button type="button" disabled={pending} onClick={() => onTogglePin(n, !n.pinned)} className="text-primary hover:underline disabled:opacity-60">
              {n.pinned ? "固定を外す" : "固定"}
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => {
              setEditingId(n.id);
              setTitleDraft(n.title ?? "");
            }}
            className="text-primary hover:underline"
          >
            {n.title ? "タイトルを変える" : "タイトルを付ける"}
          </button>
          <button
            type="button"
            disabled={pending}
            onClick={() => onDelete(n)}
            aria-label="削除"
            className="hover:text-red-600 disabled:opacity-60"
          >
            ✕
          </button>
        </span>
      </div>
    );
  }

  return (
    <>
      <datalist id={listId}>
        {titles.map((t) => (
          <option key={t} value={t} />
        ))}
      </datalist>
      <ul className="flex flex-col gap-2">
        {items.map((it) =>
          it.kind === "single" ? (
            <li
              key={it.note.id}
              className={`rounded-lg border p-3 text-sm ${it.note.pinned ? "border-accent" : "border-border"}`}
              data-testid="note-single"
            >
              {it.note.pinned ? <PinnedBadge /> : null}
              {renderBody(it.note)}
              {footer(it.note)}
            </li>
          ) : (
            <li
              key={`g:${it.title}`}
              className={`rounded-lg border text-sm ${itemPinned(it) ? "border-accent" : "border-primary/40"}`}
              data-testid="note-group"
            >
              <button
                type="button"
                onClick={() => toggle(it.title)}
                className="flex w-full items-center justify-between gap-2 rounded-t-lg bg-primary/5 px-3 py-2 text-left"
                aria-expanded={!closed.has(it.title)}
              >
                <span className="min-w-0 truncate font-semibold text-primary">
                  {closed.has(it.title) ? "▶" : "▼"} {itemPinned(it) ? <PinnedBadge inline /> : null}
                  {it.title}
                </span>
                <span className="shrink-0 text-xs text-muted">
                  {it.notes.length}件・最終 {it.notes[it.notes.length - 1].createdAt}
                </span>
              </button>
              {closed.has(it.title) ? null : (
                <>
                  <ol className="divide-y divide-border/60">
                    {it.notes.map((n, i) => (
                      <li key={n.id} className="px-3 py-2.5" data-testid="note-group-entry">
                        {i === it.notes.length - 1 && it.notes.length > 1 ? (
                          <span className="mb-1 mr-1 inline-block rounded-full bg-primary px-2 py-0.5 text-[10px] font-semibold text-primary-foreground">
                            最新
                          </span>
                        ) : null}
                        {renderBody(n)}
                        {footer(n)}
                      </li>
                    ))}
                  </ol>
                  <div className="flex items-center justify-end gap-4 border-t border-border/60 px-3 py-2">
                    {onTogglePin ? (
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() => onTogglePin(it.notes[0], !itemPinned(it))}
                        className="text-xs text-primary hover:underline disabled:opacity-60"
                      >
                        {itemPinned(it) ? "固定を外す" : "この塊を固定"}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => onContinue(it.title)}
                      className="text-xs font-semibold text-primary hover:underline"
                    >
                      ＋ 続きを書く
                    </button>
                  </div>
                </>
              )}
            </li>
          ),
        )}
        {notes.length === 0 ? <p className="py-6 text-center text-sm text-muted">メモはまだありません。</p> : null}
      </ul>
    </>
  );
}

function PinnedBadge({ inline = false }: { inline?: boolean }) {
  return (
    <span
      className={`${inline ? "mr-1" : "mb-1"} inline-block rounded-md bg-accent/15 px-1.5 py-0.5 text-[11px] font-semibold text-accent`}
      data-testid="note-pinned"
    >
      📌 固定
    </span>
  );
}
