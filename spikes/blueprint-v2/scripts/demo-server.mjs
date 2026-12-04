// A tiny "real" backend + static host for dist/play, standing in for the app being recorded.
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { extname, join } from "node:path";

const root = new URL("../dist/play/", import.meta.url).pathname;
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
const todos = [{ id: 1, title: "Buy milk", done: false }, { id: 2, title: "Write the plan", done: true }];

export function startDemoServer(port) {
  const srv = createServer((req, res) => {
    const json = (status, body) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
    if (req.url === "/api/todos" && req.method === "GET") return json(200, { items: todos, total: todos.length });
    if (req.url === "/api/todos" && req.method === "POST") {
      let b = ""; req.on("data", (c) => (b += c));
      return req.on("end", () => {
        const title = (JSON.parse(b || "{}").title ?? "").trim();
        if (!title) return json(422, { error: "Title is required" });
        const t = { id: todos.length + 1, title, done: false }; todos.push(t); json(201, t);
      });
    }
    const f = join(root, req.url === "/" ? "real.html" : req.url.split("?")[0]);
    try { res.writeHead(200, { "content-type": types[extname(f)] ?? "application/octet-stream" }); res.end(readFileSync(f)); }
    catch { res.writeHead(404); res.end("not found"); }
  });
  return new Promise((ok) => srv.listen(port, "127.0.0.1", () => ok(srv)));
}
