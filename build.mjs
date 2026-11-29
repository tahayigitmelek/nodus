import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { build } from "esbuild";

const { version } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));
const plugin = JSON.parse(readFileSync(new URL("./.claude-plugin/plugin.json", import.meta.url), "utf8"));
if (plugin.version !== version) {
  console.error(`version mismatch: package.json ${version}, .claude-plugin/plugin.json ${plugin.version}`);
  process.exit(1);
}

await build({
  entryPoints: ["src/interfaces/cli.ts"],
  bundle: true,
  platform: "node",
  target: "node18",
  format: "esm",
  outfile: "dist/nodusctl.mjs",
  define: { __NODUS_VERSION__: JSON.stringify(version) },
  banner: {
    js: "#!/usr/bin/env node\nimport { createRequire as __cr } from 'module'; const require = __cr(import.meta.url);",
  },
  logLevel: "info",
});

const gen = await build({
  entryPoints: ["scripts/assets.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  write: false,
  logLevel: "silent",
});
const tmp = new URL("./.assets-gen.mjs", import.meta.url);
writeFileSync(tmp, gen.outputFiles[0].text);
try {
  await import(tmp.href);
} finally {
  rmSync(tmp);
}

await import(new URL("./scripts/antigravity-plugin.mjs", import.meta.url).href);
