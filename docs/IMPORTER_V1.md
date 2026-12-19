# WebEazy Website Importer

## Current workflow

1. Choose a project ZIP from the home screen or provide a public GitHub repository URL.
2. The importer validates the archive and rejects unsafe paths, symlinks, encrypted entries, unsupported compression, oversized files and suspicious compression ratios.
3. It inspects the package manifest, framework, source files, routes, stylesheets and assets.
4. Static HTML without source or stylesheet dependencies is converted directly. React/TypeScript/JavaScript projects and stylesheet-dependent sites are sent to the server-side Gemini interpreter.
5. The returned element tree is schema-validated and translated into the existing WebEazy editor document.
6. Local image assets are embedded into the imported document. The importer creates a new WebEazy project and opens the page in the canvas.

Imported code is never installed, compiled, or executed by the importer. Package scripts and third-party dependencies are not run.

## Server configuration

Set the Gemini API key as a server-side environment variable:

- `GEMINI_API_KEY`: required for React, JavaScript and stylesheet-aware interpretation.
- `WEBEAZY_GEMINI_MODEL`: optional model override. Defaults to `gemini-2.5-flash`.

For local development, place these in an ignored `.env.local` file. For Vercel, add them to the project's server environment variables. Never use a `VITE_` prefix for the key and never commit the key.

## Current limits

- ZIP upload: 50 MB compressed.
- Extracted project: 100 MB total.
- Files: 5,000 maximum.
- Individual entry: 20 MB maximum.
- Text inspection: 2 MB per file.
- Local image embedding: 4 MB per image, 16 MB total.
- ZIP64, split archives, password-protected archives and compression methods other than stored/deflate are not supported.
- GitHub import currently supports public repositories and whole-repository archives. Private repositories and subfolder-only imports are not supported.
- React interpretation is a single Gemini pass with a bounded source context. Very large applications may need to be reduced to their main entry points and directly imported components.

## Fidelity and preservation

Native headings, text, sections, containers, buttons, images and videos are mapped to editor nodes. Common semantic containers are represented as nested containers. Unmapped elements and interactive behaviour are marked partial and retain source file/component references where the model can identify them.

This is not yet a full React runtime or a lossless source-code round trip. Stateful components, forms, menus, routing, authentication, API calls, custom hooks and other application logic are not recreated as working WebEazy interactions. They are represented as visual placeholders or partial nodes rather than executed. Unresolved local assets are shown with their original path so they can be relinked later.

## Testing notes

The importer has intentionally not been run through build, lint or typecheck as part of this implementation pass. Those checks and browser testing remain the next validation step.
