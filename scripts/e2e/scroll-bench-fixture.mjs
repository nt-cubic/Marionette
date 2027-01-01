/**
 * Seeded transcript for the scroll bench (`verify-durability-e2e.mjs --scroll`):
 * many finished turns with rich replies, tool runs and full-size screenshots,
 * the mix that makes a reader feel a stutter. Deterministic, so runs compare.
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { RICH_REPLY } from "./stream-bench-fixture.mjs";

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (buffer) => {
  let c = 0xffffffff;
  for (const byte of buffer) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const head = Buffer.alloc(4);
  head.writeUInt32BE(data.length);
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc(body));
  return Buffer.concat([head, body, tail]);
};

/** A screenshot-sized PNG with enough noise to weigh about what a real one does. */
export function writePng(file, width, height, seed) {
  const stride = width * 3 + 1;
  const raw = Buffer.alloc(stride * height);
  let state = seed * 7919 + 1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const at = y * stride + 1 + x * 3;
      state = (state * 1103515245 + 12345) & 0x7fffffff;
      const noise = (x >> 6) % 3 === 0 ? (state >> 16) & 31 : 0;
      raw[at] = ((x * 255) / width + noise) & 255;
      raw[at + 1] = ((y * 255) / height + seed * 40) & 255;
      raw[at + 2] = (seed * 60 + noise) & 255;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  fs.writeFileSync(
    file,
    Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      chunk("IHDR", header),
      chunk("IDAT", zlib.deflateSync(raw, { level: 1 })),
      chunk("IEND", Buffer.alloc(0)),
    ]),
  );
}

/** Writes the images into `appDir` and returns the transcript rows. */
export function buildScrollTranscript({ sessionId, appDir, turns = 60, images = 20 }) {
  const shots = path.join(appDir, "shots");
  fs.mkdirSync(shots, { recursive: true });
  const sizes = [[2560, 1440], [1080, 1920], [1920, 1080], [800, 600]];
  for (let i = 0; i < images; i += 1) {
    const [width, height] = sizes[i % sizes.length];
    writePng(path.join(shots, `shot-${i}.png`), width, height, i);
  }
  const base = Date.now() - turns * 60_000;
  const rows = [];
  for (let turn = 0; turn < turns; turn += 1) {
    const at = (offset) => new Date(base + turn * 60_000 + offset).toISOString();
    const image = turn % images;
    rows.push({ type: "user_message", sessionId, text: `第 ${turn + 1} 个问题：检查一下这一版的界面。`, messageId: `user-${turn}`, createdAt: at(0), sentAt: at(0) });
    for (let tool = 0; tool < 4; tool += 1) {
      const shot = turn % 2 === 0 && tool === 3;
      rows.push({
        type: "tool_call", sessionId, text: shot ? `Read shots/shot-${image}.png` : `Read src/file-${tool}.ts`,
        toolCallId: `tool-${turn}-${tool}`, status: "completed", title: shot ? `Read shots/shot-${image}.png` : `Read src/file-${tool}.ts`,
        toolName: "read", path: shot ? `shots/shot-${image}.png` : `src/file-${tool}.ts`,
        createdAt: at(1000 + tool * 1000), completedAt: at(1500 + tool * 1000),
      });
    }
    const picture = turn % 2 === 1 ? `\n\n![第 ${turn + 1} 版截图](shots/shot-${image}.png)\n\n` : "\n\n";
    const body = turn % 5 === 0 ? RICH_REPLY : `这是第 ${turn + 1} 轮的说明。${"布局已经对齐，列表与卡片的间距统一。".repeat(1 + (turn % 4) * 3)}`;
    rows.push({ type: "assistant_message", sessionId, text: `${body}${picture}以上是第 ${turn + 1} 轮的结果。`, messageId: `reply-${turn}`, createdAt: at(8000), endedAt: at(20_000), durationMs: 20_000, agentId: "custom-fake", agentLabel: "E2E Fake Agent" });
  }
  return rows;
}
