import {
  createSharedSignupCode,
  disableSharedSignupCode,
  listSignupSummary,
} from "@/lib/domain/signupCodes";
import { siteUrl } from "@/lib/siteUrl";

// 営業代行などに渡す、会社の登録用URLを作る・一覧を見る・止める（運営者だけ）。
// .github/workflows/signup-links.yml から、通知のCronと同じ共有シークレットで動かす。
export async function POST(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return new Response("cron not configured", { status: 500 });
  if (request.headers.get("authorization") !== `Bearer ${secret}`) return new Response("unauthorized", { status: 401 });

  const form = await request.formData();
  const text = (key: string) => String(form.get(key) ?? "").trim();
  const urlOf = (code: string) => `${siteUrl()}/register?code=${code}`;

  switch (text("action")) {
    case "create": {
      const label = text("label").slice(0, 100);
      if (!label) return new Response("label required", { status: 400 });
      const created = await createSharedSignupCode(label);
      return Response.json({ ok: true, label, url: urlOf(created.code) });
    }
    case "disable": {
      // URLを丸ごと貼っても、コードだけでもよい
      const code = text("code").replace(/^.*[?&]code=/, "").replace(/&.*$/, "");
      if (!(await disableSharedSignupCode(code))) return new Response("not found", { status: 404 });
      return Response.json({ ok: true });
    }
    case "list": {
      const summary = await listSignupSummary();
      return Response.json({
        ok: true,
        links: summary.links.map(({ code, ...rest }) => ({ ...rest, url: urlOf(code) })),
        topPage: summary.topPage,
      });
    }
    default:
      return new Response("unknown action", { status: 400 });
  }
}
