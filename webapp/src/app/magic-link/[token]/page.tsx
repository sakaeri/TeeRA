import { MagicLinkLogin } from "@/components/auth/MagicLinkLogin";

export default async function MagicLinkPage({ params }: PageProps<"/magic-link/[token]">) {
  const { token } = await params;

  return (
    <main className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center px-6 py-16">
      <div className="mb-8 text-center font-serif-jp text-2xl font-bold text-primary">TeeRA</div>
      <MagicLinkLogin token={token} />
    </main>
  );
}
