// Generates 100% crisp pixel-art SVG assets in assets/ using pixelkit bitmaps & 5x7 glyphs.
// Run through `npm run build` (build.mjs bundles and executes this file).
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type Bitmap, ICONS, wordmark } from "pixelkit";
import { NODUS_ACCENT, NODUS_MARK } from "../src/core/brand.js";

const C = {
  bg: "#111318",
  surface: "#20232A",
  line: "#34363D",
  text: "#F4F4F5",
  dim: "#9699A3",
  accent: NODUS_ACCENT,
  shadow: "#08090C",
};

function rects(b: Bitmap, ox: number, oy: number, px: number, fill: string): string {
  const out: string[] = [];
  b.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      if (row[x] !== "#") {
        x++;
        continue;
      }
      let e = x;
      while (row[e] === "#") e++;
      out.push(`<rect x="${ox + x * px}" y="${oy + y * px}" width="${(e - x) * px}" height="${px}" fill="${fill}"/>`);
      x = e;
    }
  });
  return out.join("");
}

const width = (b: Bitmap) => Math.max(...b.map((r) => r.length));

function pxText(text: string, x: number, y: number, px: number, fill: string): string {
  return rects(wordmark(text), x, y, px, fill);
}

function pxBox(
  x: number,
  y: number,
  w: number,
  h: number,
  border: string,
  fill = C.surface,
  b = 2,
): string {
  return [
    `<rect x="${x + 4}" y="${y + 4}" width="${w}" height="${h}" fill="${C.shadow}"/>`,
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}"/>`,
    `<rect x="${x}" y="${y}" width="${w}" height="${b}" fill="${border}"/>`,
    `<rect x="${x}" y="${y + h - b}" width="${w}" height="${b}" fill="${border}"/>`,
    `<rect x="${x}" y="${y}" width="${b}" height="${h}" fill="${border}"/>`,
    `<rect x="${x + w - b}" y="${y}" width="${b}" height="${h}" fill="${border}"/>`,
  ].join("");
}

function logoSvg(): string {
  const px = 8;
  const w = width(NODUS_MARK) * px;
  const h = NODUS_MARK.length * px;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" shape-rendering="crispEdges" role="img" aria-label="nodus">
<rect width="${w}" height="${h}" fill="${C.bg}"/>
${rects(NODUS_MARK, 0, 0, px, C.accent)}
</svg>
`;
}

function bannerSvg(): string {
  const W = 1280;
  const H = 320;
  const wm = wordmark("NODUS");

  const dots: string[] = [];
  for (let y = 16; y < H - 8; y += 16) {
    for (let x = 16; x < W - 8; x += 16) {
      dots.push(`<rect x="${x}" y="${y}" width="2" height="2" fill="${C.surface}"/>`);
    }
  }

  const nodeCard = (
    x: number,
    y: number,
    w: number,
    h: number,
    ico: Bitmap,
    label: string,
    active = false,
  ) => [
    pxBox(x, y, w, h, active ? C.accent : C.line),
    rects(ico, x + 12, y + 10, 3, active ? C.accent : C.dim),
    pxText(label, x + 46, y + 15, 2, active ? C.accent : C.text),
  ].join("");

  const connectors = [
    `<rect x="866" y="70" width="58" height="4" fill="${C.accent}"/>`,
    `<rect x="810" y="92" width="4" height="54" fill="${C.accent}"/>`,
    `<rect x="810" y="146" width="66" height="4" fill="${C.accent}"/>`,
    `<rect x="1028" y="70" width="48" height="4" fill="${C.line}"/>`,
    `<rect x="1076" y="70" width="4" height="76" fill="${C.line}"/>`,
    `<rect x="1032" y="146" width="58" height="4" fill="${C.accent}"/>`,
    `<rect x="954" y="170" width="4" height="58" fill="${C.line}"/>`,
    `<rect x="954" y="228" width="68" height="4" fill="${C.line}"/>`,
  ].join("");

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" shape-rendering="crispEdges" role="img" aria-label="nodus — persistent project memory and architecture governance">
<rect width="${W}" height="${H}" fill="${C.bg}"/>
${dots.join("")}
<rect x="0" y="0" width="8" height="${H}" fill="${C.accent}"/>
<rect x="0" y="0" width="${W}" height="2" fill="${C.line}"/>
<rect x="0" y="${H - 2}" width="${W}" height="2" fill="${C.line}"/>
<rect x="${W - 2}" y="0" width="2" height="${H}" fill="${C.line}"/>

<!-- Left: pixel emblem + 5x7 NODUS wordmark + pixel subtitle + pixel badges -->
${rects(NODUS_MARK, 64, 68, 9, C.accent)}
${rects(wm, 160, 68, 10, C.text)}
<rect x="64" y="160" width="460" height="4" fill="${C.line}"/>
<rect x="64" y="160" width="128" height="4" fill="${C.accent}"/>
${pxText("PROJECT MEMORY AND ADR GOVERNANCE", 64, 184, 2, C.dim)}

<!-- Pixel badges -->
<rect x="64" y="222" width="144" height="30" fill="${C.accent}"/>
${pxText("MARKDOWN", 86, 230, 2, C.bg)}
${pxBox(222, 222, 128, 30, C.line)}
${pxText("MCP", 268, 230, 2, C.text)}
${pxBox(364, 222, 148, 30, C.line)}
${pxText("DRIFT", 408, 230, 2, C.text)}

<!-- Right: 100% pixel-art node graph -->
${connectors}
${nodeCard(714, 48, 152, 44, ICONS.summary, "PROJECT", true)}
${nodeCard(924, 48, 134, 44, ICONS.task, "TASKS")}
${nodeCard(876, 126, 156, 44, ICONS.adr, "ADR-0001", true)}
${nodeCard(1090, 126, 134, 44, ICONS.audit, "AUDIT")}
${nodeCard(1022, 206, 152, 44, ICONS.session, "SESSION")}
</svg>
`;
}

function architectureSvg(): string {
  const W = 1040;
  const H = 300;
  const dots: string[] = [];
  for (let y = 16; y < H - 8; y += 16) {
    for (let x = 16; x < W - 8; x += 16) {
      dots.push(`<rect x="${x}" y="${y}" width="2" height="2" fill="${C.surface}"/>`);
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" shape-rendering="crispEdges" role="img" aria-label="nodus pixel architecture and human ADR gate">
<rect width="${W}" height="${H}" fill="${C.bg}"/>
${dots.join("")}
<rect x="0" y="0" width="${W}" height="2" fill="${C.line}"/>
<rect x="0" y="${H - 2}" width="${W}" height="2" fill="${C.line}"/>
<rect x="0" y="0" width="2" height="${H}" fill="${C.line}"/>
<rect x="${W - 2}" y="0" width="2" height="${H}" fill="${C.line}"/>

<!-- Column headers in 5x7 pixel font -->
${pxText("AGENTS", 36, 22, 2, C.dim)}
${pxText("MCP SERVER", 296, 22, 2, C.dim)}
${pxText("STORE", 582, 22, 2, C.dim)}
${pxText("HUMAN GATE", 838, 22, 2, C.dim)}

<!-- Agents -->
${pxBox(36, 48, 198, 44, C.line)}
${rects(ICONS.agent, 48, 58, 3, C.dim)}
${pxText("CLAUDE", 84, 63, 2, C.text)}

${pxBox(36, 106, 198, 44, C.accent)}
${rects(ICONS.agent, 48, 116, 3, C.accent)}
${pxText("CODEX AGY", 84, 121, 2, C.text)}

${pxBox(36, 164, 198, 44, C.line)}
${rects(ICONS.agent, 48, 174, 3, C.dim)}
${pxText("CURSOR", 84, 179, 2, C.text)}

<!-- Pixel connectors -->
<rect x="234" y="68" width="32" height="4" fill="${C.line}"/>
<rect x="262" y="68" width="4" height="120" fill="${C.line}"/>
<rect x="234" y="126" width="62" height="4" fill="${C.accent}"/>
<rect x="234" y="184" width="32" height="4" fill="${C.line}"/>

<!-- MCP + Mutex -->
${pxBox(296, 76, 214, 104, C.accent)}
${rects(ICONS.terminal, 312, 92, 3, C.accent)}
${pxText("NODUSCTL", 348, 97, 2, C.accent)}
${pxText("STDIO MCP", 312, 130, 2, C.text)}
${pxText("MUTEX", 312, 152, 2, C.dim)}

<!-- Pixel arrow -->
<rect x="510" y="126" width="64" height="4" fill="${C.accent}"/>
<rect x="568" y="120" width="4" height="16" fill="${C.accent}"/>
<rect x="572" y="124" width="4" height="8" fill="${C.accent}"/>

<!-- .nodus/ Store -->
${pxBox(582, 48, 204, 188, C.line)}
${rects(ICONS.file, 598, 62, 3, C.accent)}
${pxText("NODUS", 634, 67, 2, C.accent)}
${pxText("PROJECT", 598, 102, 2, C.text)}
${pxText("TASKS", 598, 126, 2, C.text)}
${pxText("ARCH", 598, 150, 2, C.text)}
${pxText("ADRS", 598, 174, 2, C.text)}
${pxText("SESSIONS", 598, 198, 2, C.dim)}

<!-- Dashed pixel link to Human Gate -->
<rect x="792" y="156" width="10" height="4" fill="${C.accent}"/>
<rect x="810" y="156" width="10" height="4" fill="${C.accent}"/>
<rect x="828" y="156" width="8" height="4" fill="${C.accent}"/>

<!-- Human Gate -->
${pxBox(838, 92, 168, 118, C.accent)}
${rects(ICONS.lock, 854, 108, 3, C.accent)}
${pxText("APPROVE", 890, 113, 2, C.accent)}
${pxText("CLI TTY", 854, 148, 2, C.text)}
${pxText("UI NONCE", 854, 172, 2, C.text)}

<!-- Bottom pixel bar -->
<rect x="36" y="256" width="970" height="2" fill="${C.line}"/>
${pxText("PRETOOLUSE HOOKS BLOCK AGENT ADR APPROVAL", 36, 270, 2, C.dim)}
</svg>
`;
}

const outDir = path.resolve(process.cwd(), "assets");
mkdirSync(outDir, { recursive: true });
writeFileSync(path.join(outDir, "logo.svg"), logoSvg());
writeFileSync(path.join(outDir, "banner.svg"), bannerSvg());
writeFileSync(path.join(outDir, "architecture.svg"), architectureSvg());
console.log("100% pixel-art assets/logo.svg, assets/banner.svg, and assets/architecture.svg written");
