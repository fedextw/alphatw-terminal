export const config = {
  matcher: ["/data/ai_team_book.json", "/data/market_summary.json", "/data/all_stocks.json"],
};

export default function middleware(request) {
  const incoming = new URL(request.url);
  const read = incoming.pathname.endsWith("ai_team_book.json")
    ? "book"
    : incoming.pathname.endsWith("all_stocks.json")
    ? "all"
    : "summary";
  const dest = new URL("/api/intraday-tick", incoming.origin);
  dest.searchParams.set("read", read);
  return new Response(null, {
    headers: { "x-middleware-rewrite": dest.pathname + dest.search },
  });
}
