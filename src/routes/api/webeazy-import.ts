import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { importedElementSchema } from "@/lib/importer/translate-imported-tree";

const API_KEY = process.env.GEMINI_API_KEY || process.env["Gemini-api-key"];
const MODEL = process.env.WEBEAZY_GEMINI_MODEL || "gemini-2.5-flash";

const requestSchema = z.object({
  projectContext: z.string().min(1).max(180_000),
}).strict();

const responseSchema = z.object({
  elements: z.array(importedElementSchema).max(2_000),
}).strict();

export const Route = createFileRoute("/api/webeazy-import")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        if (!API_KEY) {
          return Response.json({ error: "Gemini API key is not configured on the server." }, { status: 503 });
        }
        try {
          const body = requestSchema.parse(await request.json());
          const prompt = [
            "You are the source interpreter for WebEazy, a visual website builder.",
            "Analyze the supplied React/TypeScript project source and stylesheet context.",
            "Return ONLY JSON with this exact shape: {\"elements\":[{\"tag\":string,\"text\":string?,\"attributes\":Record<string,string>,\"styles\":Record<string,string|number>,\"children\":ImportedElement[],\"sourceFile\":string?,\"sourceComponent\":string?,\"hasInteractions\":boolean}]}",
            "Build a faithful visual DOM-like tree for the main page, not a new design.",
            "Use semantic HTML tags and include all visible content, nesting, image URLs, links, and inline style values where identifiable.",
            "Use sourceFile and sourceComponent for traceability. Set hasInteractions=true for stateful controls, forms, menus, carousels, event-driven elements, or data-dependent UI.",
            "Do not invent missing content, do not return executable code, do not include scripts, and do not claim interactive behaviour is editable.",
            "Keep the output below 2,000 elements. Prefer preserving complex widgets as a single component-level node with hasInteractions=true.",
            "PROJECT CONTEXT:",
            body.projectContext,
          ].join("\n\n");
          const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "x-goog-api-key": API_KEY },
            body: JSON.stringify({
              contents: [{ role: "user", parts: [{ text: prompt }] }],
              generationConfig: {
                responseMimeType: "application/json",
                temperature: 0.1,
                maxOutputTokens: 12_000,
              },
            }),
          });
          const raw = await response.text();
          if (!response.ok) {
            let message = raw;
            try { message = JSON.parse(raw)?.error?.message || raw; } catch { /* keep raw provider message */ }
            return Response.json({ error: `Gemini import failed: ${message}` }, { status: 502 });
          }
          const payload = JSON.parse(raw) as {
            candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
          };
          const output = payload.candidates?.[0]?.content?.parts?.map((part) => part.text || "").join("") || "";
          if (!output) return Response.json({ error: "Gemini returned an empty import result." }, { status: 502 });
          const parsed = responseSchema.parse(JSON.parse(output));
          return Response.json(parsed);
        } catch (error) {
          const message = error instanceof Error ? error.message : "Import interpretation failed.";
          const status = error instanceof z.ZodError ? 400 : 500;
          return Response.json({ error: message }, { status });
        }
      },
    },
  },
});
