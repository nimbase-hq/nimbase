import { Document, isMap, isNode, parseDocument } from "yaml";
import { skillName, description as descriptionSchema } from "./skills.js";

export const header = /^---\r?\n([\s\S]*?)^---\r?$(?:\n|$)(\r?\n)?/m;
function frontMatter(raw: string) {
  if (new TextEncoder().encode(raw).length > 8192)
    throw new Error("Keep front matter within 8 KB.");
  const doc = parseDocument(raw);
  if (doc.errors.length || (doc.contents && !isMap(doc.contents)))
    throw new Error("Fix the YAML in SKILL.md.");
  return doc;
}
function render(doc: Document, body: string) {
  const raw = doc.toString({ lineWidth: 0 });
  if (new TextEncoder().encode(raw).length > 8192)
    throw new Error("Keep front matter within 8 KB.");
  return "---\n" + raw + "---\n" + body;
}
export function editDocument(
  content: string,
  name: string,
  description: string,
  body: string,
  optional?: { tools?: string; model?: string },
) {
  const match = header.exec(content);
  const doc = match?.index === 0 ? frontMatter(match[1]) : new Document({});
  doc.set("name", name);
  doc.set("description", description);
  for (const [key, value] of Object.entries(optional ?? {})) {
    const previous = doc.toJS()?.[key];
    if (Array.isArray(previous) && previous.join(", ") === value) continue;
    if (value) doc.set(key, value);
    else doc.delete(key);
  }
  return render(doc, (match?.index === 0 ? (match[2] ?? "") : "\n") + body);
}
function shorten(value: string) {
  if (value.length <= 1024) return value;
  const prefix = value.slice(0, 1024).replace(/[\uD800-\uDBFF]$/u, "");
  return (
    (/\s/u.test(value[1024])
      ? prefix
      : prefix.replace(/\s+\S*$/u, "")
    ).trimEnd() || prefix
  );
}
function normalizeImportName(v: string) {
  return v
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 64)
    .replace(/^-|-$/g, "");
}
export function importAgent(content: string, filename: string) {
  const match = header.exec(content);
  if (match?.index !== 0) throw new Error("Missing front matter.");
  const doc = frontMatter(match[1]);
  const original = doc.get("name");
  const name =
    (typeof original === "string" && normalizeImportName(original)) ||
    normalizeImportName(filename);
  if (!skillName.safeParse(name).success) throw new Error("Invalid file name.");
  const notes: string[] = [];
  let raw = match[1];
  const newline = content.startsWith("---\r\n") ? "\r\n" : "\n";
  const changes: { start: number; end: number; text: string }[] = [];
  const missing: string[] = [];
  function set(key: string, value: string) {
    const node = doc.get(key, true);
    if (!isNode(node) || !node.range) {
      missing.push(key + ": " + JSON.stringify(value));
      return;
    }
    const [start, end] = node.range;
    const prefix = raw[start - 1] === ":" ? " " : "";
    const suffix = raw.slice(start, end).endsWith("\n") ? newline : "";
    changes.push({ start, end, text: prefix + JSON.stringify(value) + suffix });
  }
  if (filename !== name) notes.push("Renamed from " + filename);
  if (original !== name) {
    if (!notes.length)
      notes.push(
        typeof original === "string" && original
          ? "Renamed from " + original.trim()
          : "Added a name",
      );
    set("name", name);
  }
  let description = doc.get("description");
  if (description == null || description === "") {
    const added = shorten(
      content
        .slice(match[0].length)
        .split(/\r?\n/)
        .map((line) => line.replace(/^[\s#]+/u, "").trim())
        .find(Boolean) ?? "",
    );
    description = added;
    set("description", added);
    notes.push("Added a description");
  }
  if (missing.length) {
    const map = doc.contents;
    if (isMap(map) && map.flow && map.range) {
      const end = map.range[1] - 1;
      changes.push({
        start: end,
        end,
        text: (map.items.length ? ", " : "") + missing.join(", "),
      });
    } else
      changes.push({
        start: raw.length,
        end: raw.length,
        text: missing.join(newline) + newline,
      });
  }
  for (const change of changes.sort((a, b) => b.start - a.start))
    raw = raw.slice(0, change.start) + change.text + raw.slice(change.end);
  const offset = 3 + newline.length;
  return {
    name,
    description: descriptionSchema.parse(description),
    notes,
    content:
      content.slice(0, offset) + raw + content.slice(offset + match[1].length),
  };
}
export function importDocument(
  files: { path: string; content: string }[],
  ...fallback: string[]
) {
  const file = files.find((f) => f.path === "SKILL.md");
  if (!file?.content.trim())
    throw new Error("Start SKILL.md with YAML front matter.");
  const match = header.exec(file.content);
  const found = match?.index === 0;
  const doc = found ? frontMatter(match[1]) : new Document({});
  const body = found ? file.content.slice(match[0].length) : file.content;
  const notes: string[] = found ? [] : ["Added front matter"];
  const meta = doc.toJS() ?? {};
  let name = meta.name;
  if (!skillName.safeParse(name).success) {
    name = [name, ...fallback]
      .filter((v): v is string => typeof v === "string")
      .map(normalizeImportName)
      .find(Boolean);
    if (!name) throw new Error("Add a name.");
    if (found)
      notes.push(meta.name ? "Renamed from " + meta.name : "Added a name");
    doc.set("name", name);
  }
  let description = meta.description;
  if (description == null || description === "") {
    description = shorten(
      body
        .split(/\r?\n/)
        .map((line) => line.replace(/^[\s#]+/u, "").trim())
        .find(Boolean) ?? "",
    );
    if (found) notes.push("Added a description");
    doc.set("description", description);
  }
  if (notes.length)
    file.content = render(
      doc,
      (match?.index === 0 ? (match[2] ?? "") : "") + body,
    );
  if (typeof description === "string" && description.length > 1024) {
    description = shorten(description);
    notes.push("Shortened the description");
  }
  const parsed = descriptionSchema.safeParse(description);
  if (!parsed.success) throw new Error(parsed.error.issues[0].message);
  return { name: name as string, description: parsed.data, notes };
}
