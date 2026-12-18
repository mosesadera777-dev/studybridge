// Tiny local server for the website that behaves like Cloudflare Pages (_redirects, pretty URLs, 404.html).
//   npm run serve            serves ./web on http://localhost:8788
import { createServer } from "node:http";
import { readFileSync, existsSync, statSync } from "node:fs";
import { join, extname, resolve } from "node:path";
import { redirects } from "./site-check.mjs";

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json", ".xml": "application/xml", ".txt": "text/plain", ".woff2": "font/woff2", ".webmanifest": "application/manifest+json" };

export function startServer(dir = "web", port = 8788) {
  const root = resolve(dir), rw = redirects(root);
  const server = createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, "http://x").pathname);
    const r = rw.get(p.replace(/\/$/, "") || "/");
    if (r) p = r;
    let f = join(root, p);
    if (!f.startsWith(root)) { res.writeHead(403).end(); return; }
    if (existsSync(f) && statSync(f).isDirectory()) f = join(f, "index.html");
    else if (!existsSync(f) && existsSync(f + ".html")) f += ".html";
    let status = 200;
    if (!existsSync(f)) { f = join(root, "404.html"); status = 404; }
    res.writeHead(status, { "content-type": TYPES[extname(f)] || "application/octet-stream" });
    res.end(readFileSync(f));
  });
  return new Promise((ok) => server.listen(port, () => ok(server)));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const dir = process.argv[2] || "web";
  await startServer(dir, Number(process.env.PORT) || 8788);
  console.log(`Serving ${dir} on http://localhost:${process.env.PORT || 8788}`);
}
