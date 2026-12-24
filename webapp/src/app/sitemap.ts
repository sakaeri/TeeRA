import type { MetadataRoute } from "next";
import { siteUrl } from "@/lib/siteUrl";

// 検索エンジンに載せるページ（ログインしなくても見られるもの）
export default function sitemap(): MetadataRoute.Sitemap {
  return ["", "/register", "/terms", "/privacy", "/tokushoho"].map((path) => ({ url: `${siteUrl()}${path || "/"}` }));
}
