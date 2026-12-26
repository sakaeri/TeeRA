import { ConfirmEmailChangeForm } from "@/components/auth/ConfirmEmailChangeForm";
import { peekEmailChange } from "@/lib/domain/accountSecurity";

// メールの安全確認機能がリンクを自動で開いても変わらないよう、ボタンを押したときだけ変更する。
export default async function ConfirmEmailChangePage({ params }: PageProps<"/confirm-email-change/[token]">) {
  const { token } = await params;
  const newEmail = await peekEmailChange(token);

  return (
    <main className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center px-6 py-16">
      <div className="mb-8 text-center font-serif-jp text-2xl font-bold text-primary">TeeRA</div>
      <div className="rounded-2xl border border-border bg-white/60 p-6">
        <h1 className="mb-6 text-center text-lg font-semibold">メールアドレスの変更</h1>
        {newEmail ? (
          <>
            <p className="mb-6 break-all text-center text-sm font-semibold">{newEmail}</p>
            <ConfirmEmailChangeForm token={token} />
          </>
        ) : (
          <p className="text-sm text-red-600">このリンクは無効か、有効期限（1時間）が切れています。アカウント設定からもう一度お試しください。</p>
        )}
      </div>
    </main>
  );
}
