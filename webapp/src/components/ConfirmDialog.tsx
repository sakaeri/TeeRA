"use client";

export function ConfirmDialog({
  message,
  extra,
  confirmLabel,
  cancelLabel = "キャンセル",
  pending,
  danger = true,
  onConfirm,
  onCancel,
}: {
  message: string;
  // 文の下に出すもの（一緒にすることのチェックなど）
  extra?: React.ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  pending: boolean;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/30 p-4" onClick={onCancel}>
      <div className="max-h-popup w-full overflow-y-auto max-w-sm rounded-2xl bg-white p-6 shadow-lg" onClick={(e) => e.stopPropagation()}>
        <p className={`${extra ? "mb-3" : "mb-5"} text-sm leading-relaxed`}>{message}</p>
        {extra ? <div className="mb-5 empty:hidden">{extra}</div> : null}
        <div className="flex gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="flex-1 rounded-lg border border-border px-4 py-2 text-sm font-semibold"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            disabled={pending}
            onClick={onConfirm}
            className={`flex-1 rounded-lg px-4 py-2 text-sm font-semibold text-white disabled:opacity-60 ${
              danger ? "bg-red-600" : "bg-primary"
            }`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
