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
  if (segments.some((segment) => segment === ".git" || segment === "node_modules" || /^\.env(?:\.|$)/i.test(segment))) {
    throw new Error("Git internals, dependencies, and environment-secret files are not accepted in imported projects.");
  }
  return normalized;
}

type PackageManifest = {
  name?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};

export function inspectPackageManifest(input: unknown): {
  projectName: string;
  framework: ProjectInspectionReport["framework"];
  dependencies: string[];
  warnings: string[];
} {
  const schema = z.object({
    name: z.string().optional(),
    dependencies: z.record(z.string(), z.string()).optional(),
    devDependencies: z.record(z.string(), z.string()).optional(),
  }).passthrough();
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    return {
      projectName: "Imported website",
      framework: "unknown",
      dependencies: [],
      warnings: ["package.json could not be parsed as a supported manifest."],
    };
  }
  const manifest = parsed.data as PackageManifest;
  const deps = { ...manifest.dependencies, ...manifest.devDependencies };
  const names = Object.keys(deps).sort();
  const framework: ProjectInspectionReport["framework"] =
    deps.next ? "next" :
    deps["@remix-run/react"] ? "remix" :
    deps.vite && deps.react ? "vite-react" :
    deps.react ? "react" : "unknown";
  return {
    projectName: manifest.name?.trim().slice(0, 120) || "Imported website",
    framework,
    dependencies: names.slice(0, 150),
    warnings: names.length > 150 ? ["Dependency list was shortened for import analysis."] : [],
  };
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
  } else if (packageManifest !== undefined) {
    const manifest = inspectPackageManifest(packageManifest);
    projectName = manifest.projectName;
    framework = manifest.framework;
    dependencies = manifest.dependencies;
    warnings.push(...manifest.warnings);
  } else {
    warnings.push("package.json was found, but its contents were not supplied for manifest analysis.");
  }

  const hasTypeScript = sourceFiles.some((path) => /\.tsx?$/i.test(path));
  const hasJavaScript = sourceFiles.some((path) => /\.jsx?$/i.test(path));
  const language: ProjectInspectionReport["language"] =
    hasTypeScript && hasJavaScript ? "mixed" :
    hasTypeScript ? "typescript" :
    hasJavaScript ? "javascript" : "unknown";
  const preferredEntries = [
    "src/main.tsx", "src/main.jsx", "src/index.tsx", "src/index.jsx",
    "src/App.tsx", "src/App.jsx", "app/page.tsx", "pages/index.tsx",
    "src/routes/index.tsx", "index.html", "src/main.ts", "src/index.js",
  ];
  const entryCandidates = [
    ...preferredEntries.filter((path) => seen.has(path)),
    ...sourceFiles.filter((path) => /(^|\/)(main|index|app|page)\.(tsx?|jsx?)$/i.test(path)),
  ].filter((path, index, all) => all.indexOf(path) === index).slice(0, 40);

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
