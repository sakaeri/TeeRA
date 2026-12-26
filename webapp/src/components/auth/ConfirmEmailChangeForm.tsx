"use client";

import { useFormStatus } from "react-dom";
import { confirmEmailChangeAction } from "@/app/actions/account";

export function ConfirmEmailChangeForm({ token }: { token: string }) {
  return (
    <form action={confirmEmailChangeAction.bind(null, token)}>
      <SubmitButton />
    </form>
  );
}

function SubmitButton() {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={pending}
      className="w-full rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground disabled:opacity-60"
    >
      {pending ? "変更中…" : "変更を確定する"}
    </button>
  );
}
