"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { NoteAttachmentList, NoteAttachmentPicker } from "@/components/NoteAttachments";
import { GroupedNoteList, NoteTitleInput, noteTitles } from "@/components/company/GroupedNoteList";
import type { NoteAttachmentInput, NoteAttachmentView } from "@/lib/noteAttachments";
import {
  addManagerNoteAction,
  deleteManagerNoteAction,
  setManagerNotePinnedAction,
  setManagerNoteTitleAction,
} from "@/app/company/manager-notes/actions";

export type ManagerNoteView = {
  id: string;
  title: string | null;
  content: string;
  pinned: boolean;
  authorName: string;
  createdAt: string;
  attachments: NoteAttachmentView[];
};

// ホームの「管理メモ」：本部の管理者・編集者とマネージャーだけが見る・書く会社内の情報共有。
// スタッフ詳細の社内メモと同じく、同じタイトルのメモは1つの塊にまとめて時系列で見せる
export function ManagerNotesPanel({ notes }: { notes: ManagerNoteView[] }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [formOpen, setFormOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [attachments, setAttachments] = useState<NoteAttachmentInput[]>([]);
  const [uploading, setUploading] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ManagerNoteView | null>(null);

  function run(fn: () => Promise<void>) {
    startTransition(async () => {
      await fn();
      router.refresh();
    });
  }

  function openForm(initialTitle: string) {
    setTitle(initialTitle);
    setContent("");
    setAttachments([]);
    setFormOpen(true);
  }

  return (
    <div data-testid="manager-notes">
      <div className="mb-3 flex items-center justify-between gap-2">
        <p className="text-xs text-muted">本部とマネージャーだけが見られます。同じタイトルのメモは1つにまとまります。</p>
        <button
          type="button"
          onClick={() => openForm("")}
          className="shrink-0 rounded-lg bg-primary px-3 py-1.5 text-sm font-semibold text-primary-foreground"
        >
          ＋メモ作成
        </button>
      </div>
      <GroupedNoteList
        notes={notes}
        pending={pending}
        renderBody={(n) => (
          <>
            {n.content ? <p className="whitespace-pre-wrap wrap-anywhere">{n.content}</p> : null}
            <NoteAttachmentList attachments={n.attachments} />
          </>
        )}
        onDelete={(n) => setDeleteTarget(n)}
        onSetTitle={(n, t) => run(() => setManagerNoteTitleAction(n.id, t))}
        onContinue={(t) => openForm(t)}
        onTogglePin={(n, pinned) => run(() => setManagerNotePinnedAction(n.id, pinned))}
      />

      {formOpen ? (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/30 p-4" onClick={() => setFormOpen(false)}>
          <div className="max-h-popup w-full max-w-sm overflow-y-auto rounded-2xl bg-white p-5 shadow-lg" onClick={(e) => e.stopPropagation()}>
            <div className="mb-3 flex items-center justify-between">
              <h4 className="font-serif-jp text-base font-bold text-primary">管理メモを作成</h4>
              <button type="button" onClick={() => setFormOpen(false)} aria-label="閉じる" className="text-muted hover:text-primary">
                ✕
              </button>
            </div>
            <NoteTitleInput value={title} onChange={setTitle} titles={noteTitles(notes)} />
            <textarea
              value={content}
              onChange={(e) => setContent(e.target.value)}
              rows={6}
              placeholder="本部・マネージャーに共有したいことを入力"
              className="w-full rounded-lg border border-border px-3 py-2 text-sm text-foreground"
            />
            <NoteAttachmentPicker value={attachments} onChange={setAttachments} onUploadingChange={setUploading} />
            <button
              type="button"
              disabled={pending || uploading || (!content.trim() && attachments.length === 0)}
              onClick={() =>
                startTransition(async () => {
                  await addManagerNoteAction({ title: title.trim() || null, content, attachments });
                  setFormOpen(false);
                  router.refresh();
                })
              }
              className="mt-3 w-full rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-60"
            >
              作成
            </button>
          </div>
        </div>
      ) : null}

      {deleteTarget ? (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/30 p-4" onClick={() => setDeleteTarget(null)}>
          <div className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-lg" onClick={(e) => e.stopPropagation()}>
            <p className="text-sm">このメモを削除します。よろしいですか？</p>
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" onClick={() => setDeleteTarget(null)} className="rounded-lg border border-border px-3 py-1.5 text-sm">
                やめる
              </button>
              <button
                type="button"
                disabled={pending}
                onClick={() => {
                  const id = deleteTarget.id;
                  setDeleteTarget(null);
                  run(() => deleteManagerNoteAction(id));
                }}
                className="rounded-lg bg-red-600 px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-60"
              >
                削除する
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
