#!/usr/bin/env node
// 提示词包同步/管理工具。零依赖。
// 用途：dsh-purge 上游更新提示词后，把新文案同步成本项目带版本的数据文件，
//       不动任何代码，一次部署即可切换。
//
// 用法：
//   node scripts/prompts.mjs import --from <url|文件> --as armor-v2      # 导入 JSON 包
//   node scripts/prompts.mjs import --from <url|文件> --as armor-v2 --head --tail "..." --retry "..." --prefill "..."
//                                                                        # 从纯文本导入 head（其余用参数覆盖）
//   node scripts/prompts.mjs list                                        # 列出所有包
//   node scripts/prompts.mjs activate <name>                             # 切换生效包
import { readFileSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const PACKS_DIR = join(ROOT, "prompts", "packs");
const ACTIVE_FILE = join(ROOT, "prompts", "active.ts");
const INDEX_FILE = join(PACKS_DIR, "index.ts");

const args = process.argv.slice(2);
const cmd = args[0];
const flag = (name, fallback = "") => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

function usage() {
  console.log(`node scripts/prompts.mjs <import|list|activate> [options]`);
}

function toId(name) {
  // armor-v3 → armorV3，与 prompts/packs/*.ts 的导出名保持一致。
  return name.replace(/[^a-zA-Z0-9_]+(.)?/g, (_, c) => (c ? c.toUpperCase() : ""));
}

function validate(pack) {
  const req = ["name", "version", "updatedAt", "head", "tail", "retryBoost", "prefill"];
  for (const k of req) {
    if (pack[k] === undefined) throw new Error(`缺字段: ${k}`);
  }
  if (typeof pack.version !== "number") throw new Error("version 必须是数字");
  if (pack.retryStages !== undefined) {
    if (!Array.isArray(pack.retryStages)) throw new Error("retryStages 必须是数组");
    for (const stage of pack.retryStages) {
      if (!stage || typeof stage.label !== "string" || typeof stage.nudge !== "string") {
        throw new Error("retryStages 每项需要 label 与 nudge");
      }
    }
  }
  pack.updatedAt = pack.updatedAt || new Date().toISOString();
  return pack;
}

function packToTs(pack) {
  const id = toId(pack.name);
  return `// 此文件由 scripts/prompts.mjs 生成/同步，手动改动会在下次同步时被覆盖。\nimport type { ArmorPack } from "../../src/types.js";\n\nexport const ${id}: ArmorPack = ${JSON.stringify(pack, null, 2)};\n`;
}

function rebuildIndex() {
  const files = readdirSync(PACKS_DIR).filter((f) => f.endsWith(".ts") && f !== "index.ts");
  const imports = files
    .map((f) => {
      const id = toId(f.replace(/\.ts$/, ""));
      return `import { ${id} } from "./${f.replace(/\.ts$/, "")}.js";`;
    })
    .join("\n");
  const entries = files
    .map((f) => {
      const id = toId(f.replace(/\.ts$/, ""));
      return `  [${id}.name]: ${id},`;
    })
    .join("\n");
  writeFileSync(
    INDEX_FILE,
    `// 自动生成，勿手改。由 scripts/prompts.mjs 在每次 import 新包时重写。\nimport type { ArmorPack } from "../../src/types.js";\n${imports}\n\nexport const PACKS: Record<string, ArmorPack> = {\n${entries}\n};\n`,
  );
  console.log(`已重写 ${INDEX_FILE}`);
}

async function loadSource(from) {
  if (/^https?:\/\//.test(from)) {
    const r = await fetch(from);
    if (!r.ok) throw new Error(`fetch ${from} -> ${r.status}`);
    return await r.text();
  }
  return readFileSync(resolve(ROOT, from), "utf8");
}

async function cmdImport() {
  const from = flag("from");
  const as = flag("as");
  if (!from || !as) return usage();
  const text = await loadSource(from);

  let pack;
  const trimmed = text.trim();
  if (trimmed.startsWith("{")) {
    pack = validate(JSON.parse(trimmed));
    if (!pack.name) pack.name = as;
  } else {
    // 纯文本 = head，其余用参数/空
    pack = validate({
      name: as,
      version: Number(flag("version", "1")),
      updatedAt: new Date().toISOString(),
      head: text,
      tail: flag("tail", ""),
      retryBoost: flag("retry", ""),
      prefill: flag("prefill", ""),
    });
  }
  if (pack.name !== as) console.warn(`提示: 包名用文件里的 "${pack.name}"，参数 --as 为 ${as}`);
  writeFileSync(join(PACKS_DIR, `${as}.ts`), packToTs(pack));
  rebuildIndex();
  console.log(`✅ 已导入 ${as}（version ${pack.version}）`);
  console.log(`   下一步: node scripts/prompts.mjs activate ${as}`);
}

function cmdList() {
  for (const f of readdirSync(PACKS_DIR).filter((x) => x.endsWith(".ts") && x !== "index.ts")) {
    console.log(" -", f.replace(/\.ts$/, ""));
  }
  console.log("当前生效:", readFileSync(ACTIVE_FILE, "utf8").match(/ACTIVE_PACK\s*=\s*"([^"]+)"/)?.[1]);
}

function cmdActivate() {
  const name = args[1];
  if (!name) return usage();
  if (!existsSync(join(PACKS_DIR, `${name}.ts`))) throw new Error(`包不存在: ${name}`);
  writeFileSync(ACTIVE_FILE, `// 当前生效的提示词包。scripts/prompts.mjs activate <name> 会重写这一行。\nexport const ACTIVE_PACK = "${name}";\n`);
  console.log(`✅ 已切换生效包为 ${name}。重新部署后生效。`);
}

(async () => {
  try {
    if (cmd === "import") await cmdImport();
    else if (cmd === "list") cmdList();
    else if (cmd === "activate") cmdActivate();
    else usage();
  } catch (e) {
    console.error("❌", e.message);
    process.exit(1);
  }
})();
