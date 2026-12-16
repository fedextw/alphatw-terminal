export const config = {
  matcher: ["/data/ai_team_book.json", "/data/market_summary.json"],
};

export default function middleware(request) {
  const url = new URL(request.url);
  const read = url.pathname.endsWith("ai_team_book.json") ? "book" : "summary";
  url.pathname = "/api/intraday-tick";
  url.searchParams.set("read", read);
  return Response.rewrite(url);
}
