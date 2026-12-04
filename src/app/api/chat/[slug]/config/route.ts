import { channelSettings, helpdeskOrgBySlug } from "@/lib/helpdesk-inbound";

/** Public, non-sensitive: lets the embed script decide whether to show the chat bubble. */
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, OPTIONS" };

export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS });
}

export async function GET(_req: Request, ctx: { params: Promise<{ slug: string }> }) {
  const { slug } = await ctx.params;
  const org = await helpdeskOrgBySlug(slug);
  const settings = org ? await channelSettings(org.id) : null;
  return Response.json({ enabled: !!settings?.chatEnabled }, { headers: { ...CORS, "Cache-Control": "public, max-age=30, s-maxage=30" } });
}
