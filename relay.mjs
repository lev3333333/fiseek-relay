/**
 * FISEEK video relay — вытаскивает кадры из mp4 и отдаёт готовую сетку JPEG.
 * Нужен ffmpeg в системе (Dockerfile ставит его сам).
 *
 * GET /montage?url=<mp4 url>&n=4&size=640
 *   -> image/jpeg: сетка из n кадров
 * GET /health -> "ok"
 */
import http from "node:http";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const PORT = process.env.PORT || 8080;
const MAX_BYTES = 25 * 1024 * 1024;

function run(bin, args, timeout = 60000) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(String(stderr || err.message).slice(0, 400)));
      else resolve(stdout);
    });
  });
}

async function download(url) {
  const r = await fetch(url, { redirect: "follow" });
  if (!r.ok) throw new Error("download " + r.status);
  const len = Number(r.headers.get("content-length") || 0);
  if (len > MAX_BYTES) throw new Error("too big");
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > MAX_BYTES) throw new Error("too big");
  return buf;
}

async function montage(buffer, n, size) {
  const dir = await mkdtemp(path.join(tmpdir(), "relay-"));
  const inFile = path.join(dir, "in.mp4");
  try {
    await (await import("node:fs/promises")).writeFile(inFile, buffer);

    // длительность видео
    let dur = 0;
    try {
      const out = await run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", inFile]);
      dur = parseFloat(String(out).trim()) || 0;
    } catch (e) {}
    if (!dur || !isFinite(dur)) dur = n;

    const cols = n <= 1 ? 1 : (n <= 6 ? 2 : 4);
    const rows = Math.ceil(n / cols);
    const files = [];
    for (let i = 0; i < n; i++) {
      const t = Math.max(0, Math.min(dur - 0.05, (dur / (n + 0.5)) * (i + 0.5)));
      const out = path.join(dir, "f" + i + ".jpg");
      await run("ffmpeg", ["-y", "-ss", String(t), "-i", inFile, "-frames:v", "1", "-vf", "scale=" + size + ":" + size + ":force_original_aspect_ratio=decrease,pad=" + size + ":" + size + ":(ow-iw)/2:(oh-ih)/2:black", "-q:v", "4", out]);
      files.push(out);
    }
    const grid = path.join(dir, "grid.jpg");
    const inputs = files.flatMap((f) => ["-i", f]);
    const filter = files.map((_, i) => "[" + i + ":v]").join("") + "xstack=inputs=" + files.length +
      ":layout=" + files.map((_, i) => (i % cols) * size + "_" + Math.floor(i / cols) * size).join("|") + ":fill=black";
    await run("ffmpeg", ["-y"].concat(inputs).concat(["-filter_complex", filter, "-frames:v", "1", "-q:v", "3", grid]));
    return await readFile(grid);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname === "/health") {
    res.writeHead(200, { "content-type": "text/plain" });
    return res.end("ok");
  }
  if (url.pathname !== "/montage") {
    res.writeHead(404);
    return res.end("not found");
  }
  const src = url.searchParams.get("url") || "";
  const n = Math.min(12, Math.max(1, Number(url.searchParams.get("n") || 4)));
  const size = Math.min(800, Math.max(160, Number(url.searchParams.get("size") || 480)));
  if (!/^https?:\/\//.test(src)) {
    res.writeHead(400);
    return res.end("bad url");
  }
  try {
    const buf = await download(src);
    const jpg = await montage(buf, n, size);
    res.writeHead(200, { "content-type": "image/jpeg", "cache-control": "no-store" });
    res.end(jpg);
  } catch (e) {
    res.writeHead(500, { "content-type": "text/plain" });
    res.end(String(e.message || e).slice(0, 300));
  }
});

server.listen(PORT, () => console.log("relay on " + PORT));
