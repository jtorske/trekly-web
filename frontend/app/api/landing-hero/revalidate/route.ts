import { revalidateTag } from "next/cache";
import { HERO_CACHE_TAG } from "@/lib/landingHeroServer";

const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000";

/**
 * POST after a change on /admin/landing-hero: drops the landing page's
 * cached hero set, so the next visit shows the change. Only for admins: the
 * caller's own token must pass the API's admin check (GET /api/admin/me).
 */
export async function POST(request: Request): Promise<Response> {
  const authorization = request.headers.get("authorization");
  if (!authorization?.startsWith("Bearer ")) return new Response(null, { status: 401 });
  let allowed = false;
  try {
    const check = await fetch(`${API_BASE}/api/admin/me`, {
      headers: { Authorization: authorization },
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });
    allowed = check.ok;
  } catch {
    return new Response(null, { status: 502 });
  }
  if (!allowed) return new Response(null, { status: 403 });
  revalidateTag(HERO_CACHE_TAG, { expire: 0 });
  return new Response(null, { status: 204 });
}
