import { translateImportedTree, type ImportTranslationResult } from "./translate-imported-tree";
import { buildImportAiContext, htmlToImportedTree } from "./source-analyzer";
import { readProjectZip, type ImportedProjectArchive } from "./zip-archive";

export interface ProjectImportResult extends ImportTranslationResult {
  project: ImportedProjectArchive;
  mode: "static-html" | "react-ai";
}

async function interpretReactProject(project: ImportedProjectArchive): Promise<unknown[]> {
  const projectContext = buildImportAiContext(project);
  if (projectContext.length > 180_000) {
    throw new Error("This project has too much source code for one AI import pass. Reduce the archive to the main app, components, styles and assets.");
  }
  const response = await fetch("/api/webeazy-import", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ projectContext }),
  });
  const payload = await response.json() as { elements?: unknown[]; error?: string };
  if (!response.ok) throw new Error(payload.error || "AI could not interpret this project.");
  if (!Array.isArray(payload.elements) || payload.elements.length === 0) {
    throw new Error("AI returned no page elements. Check the project entry point and try again.");
  }
  return payload.elements;
}

/** Imports a ZIP without executing its JavaScript, package scripts, or dependencies. */
export async function importWebsiteZip(file: File): Promise<ProjectImportResult> {
  const project = await readProjectZip(file);
  const needsAi = project.inspection.sourceFiles.length > 0 || project.inspection.styleFiles.length > 0;
  let elements: unknown[];
  let mode: ProjectImportResult["mode"];
  if (needsAi) {
    elements = await interpretReactProject(project);
    mode = "react-ai";
  } else if (project.htmlEntry) {
    elements = htmlToImportedTree(project.htmlEntry);
    mode = "static-html";
  } else {
    throw new Error("No HTML page or React/JavaScript source files were found. Include index.html or the src/app source folder.");
  }
  const translated = translateImportedTree(elements);
  if (translated.report.total === 0) throw new Error("The importer did not find any usable page elements.");
  return { ...translated, project, mode };
}
