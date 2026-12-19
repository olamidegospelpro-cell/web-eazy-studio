import { useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Archive, LoaderCircle, Upload } from "lucide-react";
import { SectionCard } from "@/components/common/SectionCard";
import { Button } from "@/components/ui/button";
import { editorStore } from "@/lib/editor";
import { importWebsiteZip, importedProjectSummary } from "@/lib/importer/import-website";

export function ImportProjectCard() {
  const inputRef = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState(false);

  const importFile = async (file?: File) => {
    if (!file) return;
    setBusy(true);
    setMessage("Reading and inspecting project archive…");
    setError(false);
    try {
      const result = await importWebsiteZip(file);
      editorStore.replaceDocument(result.document);
      setMessage(`Imported ${result.report.total} elements. ${result.report.editable} editable, ${result.report.partial} partial, ${result.report.preserved} preserved. Opening canvas…`);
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
            Import a React, TypeScript, or static HTML project from a ZIP. Source code is inspected, never executed.
          </p>
          <input
            ref={inputRef}
            type="file"
            accept=".zip,application/zip"
            className="hidden"
            disabled={busy}
            onChange={(event) => void importFile(event.target.files?.[0])}
          />
          <Button size="sm" variant="outline" className="mt-3" disabled={busy} onClick={() => inputRef.current?.click()}>
            {busy ? <LoaderCircle className="mr-2 size-4 animate-spin" /> : <Upload className="mr-2 size-4" />}
            {busy ? "Importing…" : "Choose project ZIP"}
          </Button>
          {message && (
            <p className={`mt-3 whitespace-pre-wrap text-xs ${error ? "text-destructive" : "text-muted-foreground"}`}>
              {message}
            </p>
          )}
          <p className="mt-2 text-[11px] text-muted-foreground">
            Limits: 50 MB ZIP, 100 MB extracted, 5,000 files. React projects use the server Gemini key.
          </p>
        </div>
      </div>
    </SectionCard>
  );
}
