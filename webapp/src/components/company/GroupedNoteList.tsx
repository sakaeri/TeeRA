"use client";

import { useId, useState, type ReactNode } from "react";
import { MAX_NOTE_TITLE_LENGTH } from "@/lib/noteAttachments";

// 社内メモ（スタッフ・依頼主）の一覧。同じタイトルのメモは1つの塊にまとめて新しい順（上が最新）に並べ、
// タイトルなしのメモは今まで通り1件ずつ並べる。塊もメモも、最後に書いた日が新しい順。
// 例：「請求書」→ 2026年はAさんにメール → 翌年はBさんにメール

export type GroupableNote = {
  id: string;
  title: string | null;
  authorName: string;
  createdAt: string;
  // 並べ替え用の日時（ISO）。お知らせなどと混ぜて並べるとき、同じ日の中でも書いた順に並ぶように
  sortAt?: string;
};

type Item<N> = { kind: "group"; title: string; notes: N[] } | { kind: "single"; note: N };

// notes は新しい順で渡される。塊の中も新しい順のまま（いちばん上が最新）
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
  return items;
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

// メモ以外のもの（スタッフに送ったお知らせなど）を同じ一覧に日時順で混ぜるとき。date は並べ替え用の日時（ISO）
export type ExtraListItem = { id: string; date: string; node: ReactNode };

// メモにだけ付けるタグ（お知らせと混ぜて並べるとき、本人に見えないメモだと分かるように）
function MemoTag() {
  return <span className="shrink-0 rounded bg-muted/15 px-1.5 py-0.5 text-[10px] font-semibold text-muted">社内メモ</span>;
}

export function GroupedNoteList<N extends GroupableNote>({
  notes,
  extraItems,
  emptyText = "メモはまだありません。",
  renderBody,
  pending,
  onDelete,
  onSetTitle,
  onContinue,
}: {
  notes: N[];
  extraItems?: ExtraListItem[];
  emptyText?: string;
  renderBody: (note: N) => ReactNode;
  pending: boolean;
  onDelete: (note: N) => void;
  // タイトルを付ける・変える。塊なら塊のメモ全部、タイトルなしのメモはその1件
  onSetTitle: (notes: N[], title: string | null) => void;
  onContinue: (title: string) => void;
}) {
  // 開いている塊のタイトル。塊は最初は閉じておき、タイトルと件数だけを並べて探しやすくする
  const [opened, setOpened] = useState<Set<string>>(new Set());
  // 新しく書いたメモの塊は開く（書いたものがすぐ見えるように）。最初に表示した時のメモは閉じたまま
  const [knownIds, setKnownIds] = useState<Set<string>>(() => new Set(notes.map((n) => n.id)));
  const added = notes.filter((n) => !knownIds.has(n.id));
  if (added.length > 0) {
    setKnownIds(new Set(notes.map((n) => n.id)));
    const titlesToOpen = added.map((n) => n.title).filter((t): t is string => Boolean(t));
    if (titlesToOpen.some((t) => !opened.has(t))) setOpened(new Set([...opened, ...titlesToOpen]));
  }
  // タイトルを編集中のもの（塊は "g:タイトル"、タイトルなしのメモはそのid）
  const [editingId, setEditingId] = useState<string | null>(null);
  const [titleDraft, setTitleDraft] = useState("");
  const listId = useId();
  const titles = noteTitles(notes);
  // お知らせなどを混ぜるときは、メモに「社内メモ」のタグを付け、塊はいちばん新しいメモの日付の位置に並べる
  const tagged = Boolean(extraItems);
  type Row = { kind: "note"; item: Item<N>; date: string } | { kind: "extra"; extra: ExtraListItem; date: string };
  const rows: Row[] = [
    ...(extraItems ?? []).map((extra): Row => ({ kind: "extra", extra, date: extra.date })),
    ...groupNotes(notes).map((item): Row => ({ kind: "note", item, date: item.kind === "single" ? (item.note.sortAt ?? item.note.createdAt) : (item.notes[0].sortAt ?? item.notes[0].createdAt) })),
  ];
  // 新しいものが上（並べ替えは安定なので、同じ日時ならそれぞれの中の順はそのまま）
  rows.sort((a, b) => (a.date === b.date ? 0 : a.date < b.date ? 1 : -1));

  function toggle(title: string) {
    setOpened((prev) => {
      const next = new Set(prev);
      if (next.has(title)) next.delete(title);
      else next.add(title);
      return next;
    });
  }

  // 書き足した・タイトルを付けた/変えた塊は開いておく（今さわったものがすぐ見えるように）
  function keepOpen(title: string | null) {
    if (!title) return;
    setOpened((prev) => (prev.has(title) ? prev : new Set(prev).add(title)));
  }

  function titleEditor(key: string, targets: N[]) {
    if (editingId !== key) return null;
    return (
      <div className="flex flex-wrap items-center gap-1.5 text-xs">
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
            onSetTitle(targets, titleDraft.trim() || null);
            keepOpen(titleDraft.trim() || null);
            setEditingId(null);
          }}
          className="rounded-md bg-primary px-2 py-1 font-semibold text-primary-foreground disabled:opacity-60"
        >
          保存
        </button>
      </div>
    );
  }

  function startEdit(key: string, title: string) {
    setEditingId(key);
    setTitleDraft(title);
  }

  // メモの下の行（日付・書いた人・削除）。タイトルの付け外しはタイトルなしのメモだけここに出す（塊は塊の下）
  function footer(n: N) {
    if (!n.title && editingId === n.id) return <div className="mt-2">{titleEditor(n.id, [n])}</div>;
    return (
      <div className="mt-2 flex items-center justify-between gap-2 text-xs text-muted">
        <span>
          {n.createdAt} {n.authorName}
        </span>
        <span className="flex items-center gap-3">
          {!n.title ? (
            <button type="button" onClick={() => startEdit(n.id, "")} className="text-primary hover:underline">
              タイトルを付ける
            </button>
          ) : null}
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
        {rows.map((row) => {
          if (row.kind === "extra") return <li key={`x:${row.extra.id}`}>{row.extra.node}</li>;
          const it = row.item;
          return it.kind === "single" ? (
            <li key={it.note.id} className="rounded-lg border border-border p-3 text-sm" data-testid="note-single">
              {tagged ? (
                <div className="mb-1">
                  <MemoTag />
                </div>
              ) : null}
              {renderBody(it.note)}
              {footer(it.note)}
            </li>
          ) : (
            <li key={`g:${it.title}`} className="rounded-lg border border-border text-sm" data-testid="note-group">
              <button
                type="button"
                onClick={() => toggle(it.title)}
                className="flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left"
                aria-expanded={opened.has(it.title)}
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  {tagged ? <MemoTag /> : null}
                  <span className="min-w-0 truncate font-semibold text-primary">{it.title}</span>
                </span>
                <span className="flex shrink-0 items-center gap-2">
                  <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs font-semibold text-primary">{it.notes.length}件</span>
                  <svg
                    viewBox="0 0 20 20"
                    aria-hidden="true"
                    className={`h-4 w-4 text-muted transition-transform ${opened.has(it.title) ? "" : "-rotate-90"}`}
                  >
                    <path d="M5 8l5 5 5-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </span>
              </button>
              {!opened.has(it.title) ? null : (
                <>
                  <ol className="divide-y divide-border/60 border-t border-border/60">
                    {it.notes.map((n) => (
                      <li key={n.id} className="px-3 py-2.5" data-testid="note-group-entry">
                        {renderBody(n)}
                        {footer(n)}
                      </li>
                    ))}
                  </ol>
                  <div className="border-t border-border/60 px-3 py-2">
                    {editingId === `g:${it.title}` ? (
                      titleEditor(`g:${it.title}`, it.notes)
                    ) : (
                      <div className="flex items-center justify-end gap-4">
                        <button
                          type="button"
                          onClick={() => startEdit(`g:${it.title}`, it.title)}
                          className="text-xs text-primary hover:underline"
                        >
                          タイトルを変える
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            keepOpen(it.title);
                            onContinue(it.title);
                          }}
                          className="text-xs font-semibold text-primary hover:underline"
                        >
                          ＋ 続きを書く
                        </button>
                      </div>
                    )}
                  </div>
                </>
              )}
            </li>
          );
        })}
        {rows.length === 0 ? <p className="py-6 text-center text-sm text-muted">{emptyText}</p> : null}
      </ul>
    </>
  );
}
