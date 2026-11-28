/**
 * Skill provider plugin for the bundle's own `skills/` directory.
 *
 * Registering a provider (instead of pointing @deepseek-ai/dsh-skill-filesystem at an
 * absolute path) keeps the bundle portable: every path is resolved from `import.meta.url`,
 * so the same package works in any profile on any machine.
 */
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

/** Name registered on `ctx.skills`; must stay unique inside the profile. */
const PROVIDER_NAME = "website-full-test";
/** Rank 600 is the "bundled" tier used by dsh's own bundled skill providers. */
const RANK = 600;
const SKILLS_DIR = new URL("./skills/", import.meta.url);

/** Parse the flat `key: value` YAML frontmatter these skills use. */
function readFrontmatter(text) {
  const block = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!block) return {};
  const fields = {};
  for (const line of block[1].split(/\r?\n/)) {
    const pair = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (pair && pair[2] !== "") fields[pair[1]] = pair[2].trim();
  }
  return fields;
}

/** Discover every `<name>/SKILL.md` under this package's `skills/` directory. */
async function discover() {
  const entries = [];
  let dirs;
  try {
    dirs = await readdir(SKILLS_DIR, { withFileTypes: true });
  } catch {
    return entries;
  }
  for (const dir of dirs) {
    if (!dir.isDirectory()) continue;
    const dirUrl = new URL(`${dir.name}/`, SKILLS_DIR);
    const fileUrl = new URL("SKILL.md", dirUrl);
    let text;
    try {
      text = await readFile(fileUrl, "utf8");
    } catch {
      continue;
    }
    const frontmatter = readFrontmatter(text);
    if (!frontmatter.name || !frontmatter.description) continue;
    entries.push({
      fileUrl,
      candidate: {
        name: frontmatter.name,
        description: frontmatter.description,
        ...(frontmatter.whenToUse ? { whenToUse: frontmatter.whenToUse } : {}),
        invocation: { modelInvocable: true, userInvocable: true },
        provider: PROVIDER_NAME,
        source: "bundled",
        rank: RANK,
        resourceBase: { kind: "directory", path: fileURLToPath(dirUrl) },
        locator: fileUrl,
      },
    });
  }
  return entries;
}

let entriesPromise;

const provider = {
  name: PROVIDER_NAME,
  async list() {
    entriesPromise ??= discover();
    return (await entriesPromise).map((entry) => entry.candidate);
  },
  async get(candidate) {
    entriesPromise ??= discover();
    const entry = (await entriesPromise).find((item) => item.candidate.name === candidate.name);
    if (!entry) return undefined;
    return { ...entry.candidate, content: await readFile(entry.fileUrl, "utf8") };
  },
};

/** Cordis plugin name. */
export const name = "website-full-test";
/** Services this plugin needs. */
export const inject = ["skills"];
/** Register the bundle's skill provider on `ctx.skills`. */
export function apply(ctx) {
  ctx.skills.registerProvider(() => provider);
}
