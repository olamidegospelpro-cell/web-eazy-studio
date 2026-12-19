import { z } from "zod";

export const IMPORT_LIMITS = {
  maxFiles: 5_000,
  maxTotalBytes: 100 * 1024 * 1024,
  maxTextFileBytes: 2 * 1024 * 1024,
  maxPathLength: 500,
} as const;

export const projectFileSchema = z.object({
  path: z.string().min(1).max(IMPORT_LIMITS.maxPathLength),
  size: z.number().int().nonnegative(),
}).strict();

export type ProjectFileRecord = z.infer<typeof projectFileSchema>;

export interface ProjectInspectionReport {
  projectName: string;
  packageManager: "npm" | "pnpm" | "yarn" | "bun" | "unknown";
  framework: "next" | "vite-react" | "remix" | "react" | "unknown";
  language: "typescript" | "javascript" | "mixed" | "unknown";
  entryCandidates: string[];
  sourceFiles: string[];
  styleFiles: string[];
  assetFiles: string[];
  routeFiles: string[];
  dependencies: string[];
  warnings: string[];
  fileCount: number;
  totalBytes: number;
}

const forbiddenSegments = new Set(["..", ".", ""]);
const textExtensions = /\.(tsx?|jsx?|css|scss|sass|less|json|md|html)$/i;
const sourceExtensions = /\.(tsx?|jsx?)$/i;
const styleExtensions = /\.(css|scss|sass|less)$/i;
const assetExtensions = /\.(png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|otf|mp4|webm|mp3|wav)$/i;

export function validateProjectPath(rawPath: string): string {
  if (rawPath.includes("\0") || rawPath.includes("\\")) {
    throw new Error("Project contains an invalid file path.");
  }
  const normalized = rawPath.replace(/^\.\//, "");
  if (normalized.startsWith("/") || /^[a-zA-Z]:/.test(normalized)) {
    throw new Error("Absolute paths are not allowed in imported projects.");
  }
  const segments = normalized.split("/");
  if (segments.some((segment) => forbiddenSegments.has(segment))) {
    throw new Error("Project contains a path traversal entry.");
  }
  if (segments.some((segment) => segment.startsWith(".") && segment !== ".well-known")) {
    throw new Error("Hidden configuration and metadata paths are not accepted by this import stage.");
  }
  return normalized;
}

function detectFramework(packageJson: Record<string, unknown>): ProjectInspectionReport["framework"] {
  const deps = {
    ...(packageJson.dependencies as Record<string, string> | undefined),
    ...(packageJson.devDependencies as Record<string, string> | undefined),
  };
  if (deps.next) return "next";
  if (deps["@remix-run/react"]) return "remix";
  if (deps.vite && deps.react) return "vite-react";
  if (deps.react) return "react";
  return "unknown";
}

export function inspectProjectFiles(input: unknown, packageManifest?: unknown): ProjectInspectionReport {
  const files = z.array(projectFileSchema).max(IMPORT_LIMITS.maxFiles).parse(input);
  const seen = new Set<string>();
  let totalBytes = 0;
  const warnings: string[] = [];

  for (const file of files) {
    const path = validateProjectPath(file.path);
    if (seen.has(path)) throw new Error(`Duplicate project path: ${path}`);
    seen.add(path);
    totalBytes += file.size;
    if (file.size > IMPORT_LIMITS.maxTextFileBytes && textExtensions.test(path)) {
      warnings.push(`Large source/configuration file skipped during text inspection: ${path}`);
    }
  }
  if (totalBytes > IMPORT_LIMITS.maxTotalBytes) {
    throw new Error("Project exceeds the 100 MB import limit.");
  }

  const paths = [...seen];
  const packagePath = paths.find((path) => path === "package.json");
  const packageRecord = files.find((file) => validateProjectPath(file.path) === packagePath);
  const packageManager: ProjectInspectionReport["packageManager"] =
    paths.some((path) => path === "pnpm-lock.yaml") ? "pnpm" :
    paths.some((path) => path === "yarn.lock") ? "yarn" :
    paths.some((path) => path === "bun.lockb" || path === "bun.lock") ? "bun" :
    paths.some((path) => path === "package-lock.json") ? "npm" : "unknown";

  const sourceFiles = paths.filter((path) => sourceExtensions.test(path));
  const styleFiles = paths.filter((path) => styleExtensions.test(path));
  const assetFiles = paths.filter((path) => assetExtensions.test(path));
  const routeFiles = sourceFiles.filter((path) =>
    /(^|\/)(pages|app|routes)\//i.test(path) || /route\.(tsx?|jsx?)$/i.test(path),
  );

  let projectName = "Imported website";
  let framework: ProjectInspectionReport["framework"] = "unknown";
  let dependencies: string[] = [];
  if (!packagePath) {
    warnings.push("package.json was not found. Framework and dependency detection are limited.");
  } else if (!packageRecord) {
    warnings.push("Package manifest metadata is unavailable.");
  } else {
    // Manifest contents are parsed by inspectPackageManifest once text is supplied.
    projectName = packagePath;
  }

  const tsCount = sourceFiles.filter((path) => /\.tsx?$/i.test(path)).length;
  const jsCount = sourceFiles.filter((path) => /\.jsx?$/i.test(path)).length;
  const language = tsCount && jsCount ? "mixed" : tsCount ? "typescript" : jsCount ? "javascript" : "unknown";
  const entryCandidates = ["src/main.tsx", "src/main.jsx", "src/index.tsx", "src/index.jsx", "src/app.tsx", "app/page.tsx", "pages/index.tsx"]
    .filter((candidate) => seen.has(candidate));

  return {
    projectName,
    packageManager,
    framework,
    language,
    entryCandidates,
    sourceFiles,
    styleFiles,
    assetFiles,
    routeFiles,
    dependencies,
    warnings,
    fileCount: files.length,
    totalBytes,
  };
}

export function inspectPackageManifest(input: unknown): Pick<ProjectInspectionReport, "projectName" | "framework" | "dependencies" | "warnings"> {
  const manifest = z.object({
    name: z.string().optional(),
    dependencies: z.record(z.string(), z.string()).optional(),
    devDependencies: z.record(z.string(), z.string()).optional(),
  }).passthrough().parse(input);
  const dependencies = [...new Set([
    ...Object.keys(manifest.dependencies ?? {}),
    ...Object.keys(manifest.devDependencies ?? {}),
  ])].sort();
  const warnings: string[] = [];
  const framework = detectFramework(manifest);
  if (framework === "unknown") warnings.push("Could not confidently identify the React framework from package dependencies.");
  return {
    projectName: manifest.name?.slice(0, 120) || "Imported website",
    framework,
    dependencies,
    warnings,
  };
}

export function isInspectableTextFile(path: string, size: number): boolean {
  return size <= IMPORT_LIMITS.maxTextFileBytes && textExtensions.test(path);
}
