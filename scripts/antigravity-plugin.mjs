import { chmodSync, copyFileSync, cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const out = path.join(root, "antigravity");
const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
const claude = JSON.parse(readFileSync(path.join(root, ".claude-plugin/plugin.json"), "utf8"));

rmSync(out, { recursive: true, force: true });
mkdirSync(path.join(out, "scripts"), { recursive: true });
mkdirSync(path.join(out, "assets"), { recursive: true });

writeFileSync(
  path.join(out, "plugin.json"),
  JSON.stringify(
    {
      name: "nodus",
      version: pkg.version,
      description: claude.description,
      logo: "assets/logo.svg",
      author: claude.author,
      homepage: claude.homepage,
      license: claude.license,
    },
    null,
    2,
  ) + "\n",
);

copyFileSync(path.join(root, "assets/logo.svg"), path.join(out, "assets/logo.svg"));
copyFileSync(path.join(root, "dist/nodusctl.mjs"), path.join(out, "scripts/nodusctl.mjs"));

writeFileSync(
  path.join(out, "scripts/nodus"),
  `#!/bin/sh
DIR="$(cd "$(dirname "$0")" && pwd)"
NODE="$(command -v node 2>/dev/null)"
if [ -z "$NODE" ]; then
  NODE="$(ls -d "$HOME"/.nvm/versions/node/*/bin/node 2>/dev/null | sort -V | tail -n 1)"
fi
for n in /opt/homebrew/bin/node /usr/local/bin/node "$HOME/.volta/bin/node" "$HOME/.local/share/fnm/aliases/default/bin/node" /usr/bin/node; do
  [ -n "$NODE" ] && break
  [ -x "$n" ] && NODE="$n"
done
if [ -z "$NODE" ]; then
  echo "nodus: node not found; install Node.js 18+" >&2
  exit 127
fi
exec "$NODE" "$DIR/nodusctl.mjs" "$@"
`,
);
chmodSync(path.join(out, "scripts/nodus"), 0o755);

writeFileSync(
  path.join(out, "mcp_config.json"),
  JSON.stringify(
    {
      mcpServers: {
        nodus: {
          command: "sh",
          args: ["${PLUGIN_ROOT}/scripts/nodus", "mcp"],
          env: { NODUS_AGENT: "antigravity" },
        },
      },
    },
    null,
    2,
  ) + "\n",
);

const hook = (name) => `./scripts/nodus hook ${name} --agent antigravity --format antigravity`;
writeFileSync(
  path.join(out, "hooks.json"),
  JSON.stringify(
    {
      nodus: {
        SessionStart: [{ type: "command", command: hook("session-start"), timeout: 10 }],
        Stop: [{ type: "command", command: hook("turn-end"), timeout: 15 }],
        PreToolUse: [
          {
            matcher: "run_command|write_to_file|replace_file_content|multi_replace_file_content",
            hooks: [{ type: "command", command: hook("pre-tool-use"), timeout: 10 }],
          },
        ],
      },
    },
    null,
    2,
  ) + "\n",
);

const frontmatter = (text) => {
  const m = /^---\n([\s\S]*?)\n---\n?/.exec(text);
  const meta = Object.fromEntries(
    (m?.[1] ?? "")
      .split("\n")
      .map((l) => /^(\w[\w-]*):\s*(.*)$/.exec(l))
      .filter(Boolean)
      .map((x) => [x[1], x[2].replace(/^"(.*)"$/, "$1")]),
  );
  return { meta, body: m ? text.slice(m[0].length) : text };
};

for (const file of readdirSync(path.join(root, "commands")).filter((f) => f.endsWith(".md"))) {
  const name = path.basename(file, ".md");
  const { meta, body } = frontmatter(readFileSync(path.join(root, "commands", file), "utf8"));
  const text = body.replaceAll("$ARGUMENTS", "(whatever the user typed after the command, if anything)");
  mkdirSync(path.join(out, "skills", name), { recursive: true });
  writeFileSync(
    path.join(out, "skills", name, "SKILL.md"),
    `---\nname: ${name}\ndescription: ${JSON.stringify(meta.description ?? name)}\n---\n\n${text.trim()}\n`,
  );
}
cpSync(path.join(root, "skills"), path.join(out, "skills"), { recursive: true });
console.log("antigravity plugin written to antigravity/");
