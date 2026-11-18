export const prerender = true;
// The service worker's scope is /replay/, so the address must keep its trailing slash
export const trailingSlash = "always";

// Only seen when the browser skips the service worker (a hard refresh); the viewer then reloads it
const placeholderPage = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Loading</title>
  </head>
  <body></body>
</html>
`;

export function GET() {
  return new Response(placeholderPage, { headers: { "Content-Type": "text/html; charset=utf-8" } });
}
