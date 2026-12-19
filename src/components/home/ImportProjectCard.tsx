import { useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Archive, Github, LoaderCircle, Upload } from "lucide-react";
import { SectionCard } from "@/components/common/SectionCard";
import { Button } from "@/components/ui/button";
import { editorStore } from "@/lib/editor";
import { ThemeService, useProject } from "@/lib/project";
import { importWebsiteFromGitHub, importWebsiteZip } from "@/lib/importer/import-website";

export function ImportProjectCard() {
  const inputRef = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();
  const projectStore = useProject();
  const [busy, setBusy] = useState(false);
  const [repositoryUrl, setRepositoryUrl] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState(false);

  const finishImport = async (task: () => ReturnType<typeof importWebsiteZip>) => {
    setBusy(true);
    setMessage("Inspecting project and building the editable page…");
    setError(false);
    try {
      const result = await task();
      if (projectStore.bundle && projectStore.dirty && !window.confirm("The current project has unsaved changes. Importing will switch to a new project. Continue?")) {
        throw new Error("Import cancelled. Your current project was not changed.");
      }
      const projectName = result.project.inspection.projectName
        .replace(/[^a-zA-Z0-9 _-]/g, " ")
        .trim()
        .slice(0, 60) || "Imported Website";
      const created = await projectStore.createProject({
        name: projectName,
        websiteName: projectName,
        description: "Imported website project",
        author: projectStore.preferences.defaultAuthor,
        version: "1.0.0",
        websiteType: "custom",
        templateId: "blank",
        theme: ThemeService.create(),
        autosaveIntervalMs: projectStore.preferences.autosaveIntervalMs,
      });
      const page = created.pages[0];
      if (!page) throw new Error("WebEazy could not create a page for the imported website.");
      const importedDocument = { ...result.document, pageId: page.id };
      projectStore.updatePage(page.id, { document: importedDocument });
      editorStore.replaceDocument(importedDocument);
      setMessage(`Imported ${result.report.total} elements: ${result.report.editable} editable, ${result.report.partial} partial, ${result.report.preserved} preserved.`);
      await navigate({ to: "/editor" });
    } catch (cause) {
      setError(true);
      setMessage(cause instanceof Error ? cause.message : "Project import failed.");
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  };

  return (
    <SectionCard>
      <div className="flex items-start gap-3">
        <div className="rounded-md bg-brand/10 p-2 text-brand">
          <Archive className="h-5 w-5" />
        </div>
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-semibold">Import a website</h3>
          <p className="mt-1 text-xs text-muted-foreground">
            Bring in a React, TypeScript, or static HTML project. Source code is inspected, never executed.
          </p>
          <input
            ref={inputRef}
            type="file"
            accept=".zip,application/zip"
            className="hidden"
            disabled={busy}
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void finishImport(() => importWebsiteZip(file));
            }}
          />
          <Button size="sm" variant="outline" className="mt-3" disabled={busy} onClick={() => inputRef.current?.click()}>
            {busy ? <LoaderCircle className="mr-2 size-4 animate-spin" /> : <Upload className="mr-2 size-4" />}
            Choose project ZIP
          </Button>
          <div className="mt-4 flex items-center gap-2 text-xs font-medium text-muted-foreground">
            <Github className="size-3.5" /> Or import a public GitHub repository
          </div>
          <input
            type="url"
            value={repositoryUrl}
            onChange={(event) => setRepositoryUrl(event.target.value)}
            placeholder="https://github.com/owner/repository"
            disabled={busy}
            className="mt-2 h-9 w-full rounded-md border border-input bg-background px-3 text-xs outline-none focus:ring-2 focus:ring-ring"
          />
          <Button
            size="sm"
            variant="outline"
            className="mt-2"
            disabled={busy || !repositoryUrl.trim()}
            onClick={() => void finishImport(() => importWebsiteFromGitHub(repositoryUrl))}
          >
            {busy ? <LoaderCircle className="mr-2 size-4 animate-spin" /> : <Github className="mr-2 size-4" />}
            Import repository
          </Button>
          {message && (
            <p className={`mt-3 whitespace-pre-wrap text-xs ${error ? "text-destructive" : "text-muted-foreground"}`}>
              {message}
            </p>
          )}
          <p className="mt-2 text-[11px] text-muted-foreground">
            50 MB ZIP, 100 MB extracted, 5,000 files. Private repositories and GitHub subfolders are not supported yet. React imports use the server Gemini key.
          </p>
        </div>
      </div>
    </SectionCard>
  );
}
