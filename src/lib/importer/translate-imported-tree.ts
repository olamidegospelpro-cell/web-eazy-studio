import { z } from "zod";
import { createStarterDocument } from "@/lib/editor/document-factory";
import { appendChild, createEditorNode, createNodeId } from "@/lib/editor/node-factory";
import type { EditorDocument, EditorNode, EditorNodeType, NodeId } from "@/lib/editor/document-types";

/**
 * Safe, framework-neutral representation of a rendered/imported element.
 * This is data only: it must never contain executable source or event handlers.
 */
export const importedElementSchema: z.ZodType<ImportedElement> = z.lazy(() =>
  z.object({
    id: z.string().min(1).max(200).optional(),
    tag: z.string().min(1).max(80),
    text: z.string().max(100_000).optional(),
    attributes: z.record(z.string(), z.string().max(20_000)).default({}),
    styles: z.record(z.string(), z.union([z.string(), z.number()])).default({}),
    children: z.array(importedElementSchema).max(2_000).default([]),
    sourceFile: z.string().max(1_000).optional(),
    sourceComponent: z.string().max(500).optional(),
    hasInteractions: z.boolean().default(false),
  }).strict(),
);

export interface ImportedElement {
  id?: string;
  tag: string;
  text?: string;
  attributes: Record<string, string>;
  styles: Record<string, string | number>;
  children: ImportedElement[];
  sourceFile?: string;
  sourceComponent?: string;
  hasInteractions: boolean;
}

export type ImportClassification = "EDITABLE" | "PARTIAL" | "PRESERVED" | "RASTERIZED" | "UNSUPPORTED";

export interface ImportTranslationReport {
  total: number;
  editable: number;
  partial: number;
  preserved: number;
  rasterized: number;
  unsupported: number;
  items: Array<{ sourceId?: string; sourceFile?: string; tag: string; classification: ImportClassification; reason: string }>;
}

export interface ImportTranslationResult {
  document: EditorDocument;
  report: ImportTranslationReport;
}

const sectionTags = new Set(["section", "main", "header", "footer", "nav", "article", "aside"]);
const textTags = new Set(["p", "span", "label", "small", "strong", "em", "blockquote", "dt", "dd"]);
const containerTags = new Set(["ul", "ol", "li", "table", "thead", "tbody", "tfoot", "tr", "td", "th", "figure", "figcaption", "form", "fieldset", "details", "summary", "dl"]);
const headingTags = new Set(["h1", "h2", "h3", "h4", "h5", "h6"]);

function mapTag(tag: string): EditorNodeType {
  const normalized = tag.toLowerCase();
  if (sectionTags.has(normalized)) return "section";
  if (normalized === "div" || containerTags.has(normalized)) return "container";
  if (headingTags.has(normalized)) return "heading";
  if (textTags.has(normalized)) return "text";
  if (normalized === "img" || normalized === "picture") return "image";
  if (normalized === "video") return "video";
  if (normalized === "button" || normalized === "a") return "button";
  if (normalized === "hr") return "divider";
  return "custom";
}

function classify(element: ImportedElement, type: EditorNodeType): { classification: ImportClassification; reason: string } {
  if (element.hasInteractions) {
    return { classification: "PARTIAL", reason: "Interactive behaviour needs source-component preservation; visual properties may be editable." };
  }
  if (type === "custom") {
    return { classification: "PARTIAL", reason: "Custom element is represented as a placeholder with source traceability; its original runtime is not executed or recreated." };
  }
  if (type === "image" && !element.attributes.src) {
    return { classification: "PARTIAL", reason: "Image source is missing or unresolved." };
  }
  return { classification: "EDITABLE", reason: "Mapped to a supported WebEazy canvas node." };
}

function safeName(element: ImportedElement, type: EditorNodeType): string {
  const explicit = element.attributes["aria-label"] || element.attributes.alt || element.attributes.title;
  return (explicit || element.tag).slice(0, 120);
}

function safeUrl(value: string | undefined): string {
  if (!value) return "";
  const trimmed = value.trim();
  return /^(javascript|vbscript|file):/i.test(trimmed) ? "" : trimmed.slice(0, 20_000);
}

function nodeProps(element: ImportedElement, type: EditorNodeType): Record<string, unknown> {
  const props: Record<string, unknown> = {};
  const text = element.text?.trim();
  if (type === "heading" || type === "text" || type === "button") {
    props.text = text || element.attributes["aria-label"] || safeName(element, type);
  }
  if (type === "heading") props.level = Number(element.tag.slice(1)) || 2;
  if (type === "button" && element.attributes.href) props.href = safeUrl(element.attributes.href);
  if (type === "image") {
    props.src = safeUrl(element.attributes.src);
    props.alt = element.attributes.alt || "";
    props.originalSrc = element.attributes["data-original-src"] || "";
  }
  if (type === "video") props.src = safeUrl(element.attributes.src);
  if (type === "custom") {
    props.originalTag = element.tag;
    props.textPreview = text?.slice(0, 500) || "";
  }
  return props;
}

function cleanStyles(styles: Record<string, string | number>): Record<string, unknown> {
  const output: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(styles)) {
    if (key.startsWith("on") || key === "behavior" || key === "srcdoc") continue;
    if (typeof value === "string" && value.length <= 2_000 && !/(javascript:|vbscript:|expression\s*\()/i.test(value)) output[key] = value;
    else if (typeof value === "number" && Number.isFinite(value)) output[key] = value;
  }
  return output;
}

/**
 * Converts an already-inspected element tree into the existing editor document.
 * It does not parse source code, execute imported code, or claim to preserve JS behaviour.
 */
export function translateImportedTree(input: unknown): ImportTranslationResult {
  const stack: Array<{ value: unknown; depth: number }> = Array.isArray(input) ? input.map((value) => ({ value, depth: 1 })) : [];
  let inspected = 0;
  while (stack.length) {
    const current = stack.pop()!;
    inspected++;
    if (inspected > 2_000 || current.depth > 40) throw new Error("Imported page tree exceeds safe complexity limits.");
    if (current.value && typeof current.value === "object" && "children" in current.value) {
      const children = (current.value as { children?: unknown }).children;
      if (Array.isArray(children)) for (const child of children) stack.push({ value: child, depth: current.depth + 1 });
    }
  }
  const elements = z.array(importedElementSchema).max(2_000).parse(input);
  const document = createStarterDocument();
  const rootId = document.rootNodeId;
  const nodes: Record<NodeId, EditorNode> = {
    [rootId]: { ...document.nodes[rootId], name: "Imported Website", childIds: [] },
  };
  const items: ImportTranslationReport["items"] = [];

  const visit = (element: ImportedElement, parentId: NodeId): NodeId => {
    const type = mapTag(element.tag);
    const status = classify(element, type);
    const node = createEditorNode(type, {
      id: createNodeId("import"),
      name: safeName(element, type),
      parentId,
      props: nodeProps(element, type),
      styles: cleanStyles(element.styles),
    });
    node.metadata = {
      import: {
        sourceId: element.id,
        sourceFile: element.sourceFile,
        sourceComponent: element.sourceComponent,
        originalTag: element.tag,
        classification: status.classification,
        reason: status.reason,
      },
    };
    nodes[node.id] = node;
    items.push({
      sourceId: element.id,
      sourceFile: element.sourceFile,
      tag: element.tag,
      classification: status.classification,
      reason: status.reason,
    });
    for (const child of element.children) {
      const childId = visit(child, node.id);
      Object.assign(nodes, appendChild(nodes, node.id, childId));
    }
    return node.id;
  };

  const rootChildren = elements.map((element) => visit(element, rootId));
  nodes[rootId] = { ...nodes[rootId], childIds: rootChildren };
  const counts = (classification: ImportClassification) =>
    items.filter((item) => item.classification === classification).length;

  return {
    document: {
      ...document,
      nodes,
      selectedNodeIds: [],
      updatedAt: new Date().toISOString(),
    },
    report: {
      total: items.length,
      editable: counts("EDITABLE"),
      partial: counts("PARTIAL"),
      preserved: counts("PRESERVED"),
      rasterized: counts("RASTERIZED"),
      unsupported: counts("UNSUPPORTED"),
      items,
    },
  };
}
