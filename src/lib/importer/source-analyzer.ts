import type { ImportedElement } from "./translate-imported-tree";
import type { ImportedProjectArchive } from "./zip-archive";

const MAX_TREE_NODES = 2_000;
const MAX_TREE_DEPTH = 40;
const SAFE_ATTRIBUTES = new Set([
  "alt", "aria-label", "aria-hidden", "class", "className", "href", "src", "title",
  "role", "target", "rel", "width", "height", "loading", "poster", "controls",
  "type", "placeholder", "name", "value", "viewBox", "fill", "stroke",
]);

function parseInlineStyle(value: string): Record<string, string> {
  const styles: Record<string, string> = {};
  for (const declaration of value.split(";")) {
    const separator = declaration.indexOf(":");
    if (separator < 1) continue;
    const key = declaration.slice(0, separator).trim();
    const val = declaration.slice(separator + 1).trim();
    if (key && val && !/url\s*\(\s*['"]?\s*javascript:/i.test(val)) styles[key] = val.slice(0, 2_000);
  }
  return styles;
}

function convertElement(element: Element, state: { count: number }, depth: number, sourceFile: string): ImportedElement | null {
  if (depth > MAX_TREE_DEPTH || state.count >= MAX_TREE_NODES) return null;
  const tag = element.tagName.toLowerCase();
  if (["script", "style", "noscript", "meta", "link", "head"].includes(tag)) return null;
  state.count++;
  const attributes: Record<string, string> = {};
  let hasInteractions = ["form", "input", "select", "textarea"].includes(tag);
  for (const attribute of Array.from(element.attributes)) {
    const name = attribute.name;
    const value = attribute.value;
    if (/^on/i.test(name)) { hasInteractions = true; continue; }
    if (name === "style") continue;
    if (name.startsWith("data-")) {
      if (/action|state|toggle|modal|menu/i.test(name)) hasInteractions = true;
      continue;
    }
    if (!SAFE_ATTRIBUTES.has(name)) continue;
    if ((name === "href" || name === "src" || name === "poster") && /^\s*javascript:/i.test(value)) continue;
    attributes[name] = value.slice(0, 20_000);
  }
  const children: ImportedElement[] = [];
  for (const child of Array.from(element.children)) {
    const converted = convertElement(child, state, depth + 1, sourceFile);
    if (converted) children.push(converted);
  }
  const directText = Array.from(element.childNodes)
    .filter((node) => node.nodeType === Node.TEXT_NODE)
    .map((node) => node.textContent || "")
    .join(" ").replace(/\s+/g, " ").trim().slice(0, 100_000);
  return {
    id: element.id || undefined,
    tag,
    text: directText || undefined,
    attributes,
    styles: parseInlineStyle(element.getAttribute("style") || ""),
    children,
    sourceFile,
    hasInteractions,
  };
}

/** Converts static HTML into safe editor data. Scripts are never executed. */
export function htmlToImportedTree(html: string, sourceFile = "index.html"): ImportedElement[] {
  if (typeof DOMParser === "undefined") throw new Error("HTML parsing is unavailable in this browser.");
  if (html.length > 2 * 1024 * 1024) throw new Error("HTML entry file exceeds the 2 MB parsing limit.");
  const parsed = new DOMParser().parseFromString(html, "text/html");
  const state = { count: 0 };
  const roots: ImportedElement[] = [];
  const body = parsed.body;
  for (const element of Array.from(body.children)) {
    const converted = convertElement(element, state, 0, sourceFile);
    if (converted) roots.push(converted);
  }
  if (!roots.length) throw new Error("No usable page structure was found in index.html.");
  return roots;
}

export interface ReactSourceSignal {
  path: string;
  components: string[];
  hooks: string[];
  hasRouting: boolean;
  hasEventHandlers: boolean;
  hasForms: boolean;
  hasDynamicRendering: boolean;
  sourceExcerpt: string;
}

function prioritizeSourcePaths(project: ImportedProjectArchive): string[] {
  const sourceFiles = project.files.filter((file) => /\.(tsx?|jsx?)$/i.test(file.path) && file.text);
  const byPath = new Map<string, (typeof sourceFiles)[number]>(sourceFiles.map((file) => [file.path, file] as const));
  const extensions = ["", ".tsx", ".ts", ".jsx", ".js", "/index.tsx", "/index.ts", "/index.jsx", "/index.js"];
  const resolveImport = (from: string, specifier: string): string | undefined => {
    if (!specifier.startsWith(".") && !specifier.startsWith("@/") && !specifier.startsWith("~/")) return undefined;
    const base = specifier.startsWith("@/") ? "src/" + specifier.slice(2)
      : specifier.startsWith("~/") ? "src/" + specifier.slice(2)
      : from.split("/").slice(0, -1).concat(specifier.split("/")).join("/");
    const parts: string[] = [];
    for (const part of base.split("/")) {
      if (!part || part === ".") continue;
      if (part === "..") parts.pop();
      else parts.push(part);
    }
    const normalized = parts.join("/");
    return extensions.map((extension) => normalized + extension).find((candidate) => byPath.has(candidate));
  };
  const queue = [...project.inspection.entryCandidates];
  const visited = new Set<string>();
  const ordered: string[] = [];
  while (queue.length && ordered.length < 250) {
    const current = queue.shift()!;
    const file = byPath.get(current);
    if (!file || visited.has(current)) continue;
    visited.add(current);
    ordered.push(current);
    const imports = file.text?.matchAll(/(?:from\s*|import\s*\(|require\s*\()\s*["']([^"']+)["']/g) || [];
    for (const match of imports) {
      const resolved = resolveImport(current, match[1]);
      if (resolved && !visited.has(resolved)) queue.push(resolved);
    }
  }
  for (const file of sourceFiles) if (!visited.has(file.path)) ordered.push(file.path);
  return ordered;
}

/** Static signal extraction only. This does not compile or execute imported React code. */
export function analyzeReactSources(project: ImportedProjectArchive): ReactSourceSignal[] {
  const priority = prioritizeSourcePaths(project);
  const entryPriority = new Map<string, number>(priority.map((path, index) => [path, index] as const));
  return project.files
    .filter((file) => /\.(tsx?|jsx?)$/i.test(file.path) && file.text)
    .sort((a, b) => (entryPriority.get(a.path) ?? 1_000) - (entryPriority.get(b.path) ?? 1_000))
    .slice(0, 250)
    .map((file) => {
      const source = file.text || "";
      const components = [...source.matchAll(/(?:export\s+)?(?:default\s+)?function\s+([A-Z][A-Za-z0-9_]*)\s*\(|(?:const|let)\s+([A-Z][A-Za-z0-9_]*)\s*=\s*(?:\([^)]*\)\s*=>|function)/g)]
        .map((match) => match[1] || match[2]).filter(Boolean).slice(0, 80) as string[];
      const hooks = [...source.matchAll(/\b(use[A-Z][A-Za-z0-9_]*)\s*\(/g)].map((match) => match[1]).filter((value, index, all) => all.indexOf(value) === index).slice(0, 40);
      return {
        path: file.path,
        components,
        hooks,
        hasRouting: /react-router|@tanstack\/react-router|next\/navigation|createBrowserRouter|Routes\b/.test(source),
        hasEventHandlers: /\bon[A-Z][A-Za-z]+\s*=|addEventListener\s*\(/.test(source),
        hasForms: /<form\b|useForm\s*\(/i.test(source),
        hasDynamicRendering: /\b(useState|useEffect|useMemo|useContext|useReducer)\s*\(|\{\s*[A-Za-z_$][\w$]*(?:\.[\w$]+)?\s*\}/.test(source),
        sourceExcerpt: source.slice(0, 6_000),
      };
    });
}

export function buildImportAiContext(project: ImportedProjectArchive): string {
  const signals = analyzeReactSources(project);
  return JSON.stringify({
    project: project.inspection,
    sourceSignals: signals.map(({ sourceExcerpt, ...signal }) => signal),
    sourceFiles: signals.slice(0, 20).map(({ path, sourceExcerpt }) => ({ path, source: sourceExcerpt })),
    html: project.files.find((file) => file.path.toLowerCase().endsWith("index.html"))?.text?.slice(0, 12_000),
    stylesheets: project.files
      .filter((file) => /\.(css|scss|sass|less)$/i.test(file.path) && file.text)
      .sort((a, b) => Number(/(index|global|app)\.(css|scss|sass|less)$/i.test(b.path)) - Number(/(index|global|app)\.(css|scss|sass|less)$/i.test(a.path)))
      .slice(0, 12)
      .map((file) => ({ path: file.path, source: (file.text || "").slice(0, 4_000) })),
    instruction: "Interpret the website as a visual page tree. Return safe JSON data only. Never execute source code. Preserve interactive or data-driven components as preserved component references rather than inventing static behaviour.",
  });
}
