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

export async function importWebsiteFromGitHub(repositoryUrl: string): Promise<ProjectImportResult> {
  let parsed: URL;
  try { parsed = new URL(repositoryUrl.trim()); }
  catch { throw new Error("Enter a valid public GitHub repository URL."); }
  if (parsed.hostname !== "github.com" || parsed.protocol !== "https:") {
    throw new Error("Only public github.com repository URLs are supported.");
  }
  const parts = parsed.pathname.split("/").filter(Boolean);
  if (parts.length < 2 || !/^[A-Za-z0-9_.-]+$/.test(parts[0]) || !/^[A-Za-z0-9_.-]+$/.test(parts[1])) {
    throw new Error("Use a repository URL like https://github.com/owner/repository.");
  }
  const owner = parts[0];
  const repository = parts[1].replace(/\.git$/i, "");
  const requestedRef = parts[2] === "tree" ? parts[3] : undefined;
  const metadataResponse = await fetch(`https://api.github.com/repos/${owner}/${repository}`, {
    headers: { Accept: "application/vnd.github+json" },
  });
  if (!metadataResponse.ok) {
    throw new Error(metadataResponse.status === 404
      ? "Repository not found or it is private. This importer currently supports public GitHub repositories."
      : `GitHub repository lookup failed (${metadataResponse.status}).`);
  }
  const metadata = await metadataResponse.json() as { default_branch?: string };
  const ref = requestedRef || metadata.default_branch;
  if (!ref) throw new Error("Could not determine the repository's default branch.");
  const archiveResponse = await fetch(`https://api.github.com/repos/${owner}/${repository}/zipball/${encodeURIComponent(ref)}`, {
    headers: { Accept: "application/vnd.github+json" },
  });
  if (!archiveResponse.ok) throw new Error(`GitHub could not provide the repository archive (${archiveResponse.status}).`);
  const blob = await archiveResponse.blob();
  if (blob.size > 50 * 1024 * 1024) throw new Error("Repository ZIP exceeds the 50 MB import limit.");
  const archive = new File([blob], `${repository}.zip`, { type: "application/zip" });
  return importWebsiteZip(archive);
}
