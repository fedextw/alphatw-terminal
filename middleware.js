export const config = {
  matcher: ["/data/ai_team_book.json", "/data/market_summary.json"],
};

export default function middleware(request) {
  const url = new URL(request.url);
  url.pathname = url.pathname.endsWith("ai_team_book.json") ? "/api/live-book" : "/api/live-summary";
  return Response.rewrite(url);
}
