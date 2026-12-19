import { IMPORT_LIMITS, inspectProjectFiles, validateProjectPath } from "./project-inspector";

export const ZIP_LIMITS = {
  maxArchiveBytes: 50 * 1024 * 1024,
  maxEntryBytes: 20 * 1024 * 1024,
  maxCompressionRatio: 250,
} as const;

export interface ImportedProjectFile {
  path: string;
  size: number;
  bytes: Uint8Array;
  text?: string;
}

export interface ImportedProjectArchive {
  files: ImportedProjectFile[];
  inspection: ReturnType<typeof inspectProjectFiles>;
  packageManifest?: Record<string, unknown>;
  htmlEntry?: string;
}

const decoder = new TextDecoder("utf-8", { fatal: true });
const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;

function u16(view: DataView, offset: number): number {
  if (offset + 2 > view.byteLength) throw new Error("ZIP archive is truncated.");
  return view.getUint16(offset, true);
}
function u32(view: DataView, offset: number): number {
  if (offset + 4 > view.byteLength) throw new Error("ZIP archive is truncated.");
  return view.getUint32(offset, true);
}
function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function findEndRecord(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const start = Math.max(0, bytes.length - 65_557);
  for (let offset = bytes.length - 22; offset >= start; offset--) {
    if (u32(view, offset) === EOCD_SIGNATURE && offset + 22 + u16(view, offset + 20) === bytes.length) return offset;
  }
  throw new Error("This file is not a valid ZIP archive.");
}
async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === "undefined") {
    throw new Error("This browser does not support ZIP deflate decompression. Use a current Chrome, Edge, or Safari browser.");
  }
  try {
    const copy = data.slice();
    const stream = new Blob([copy.buffer as ArrayBuffer]).stream().pipeThrough(
      new DecompressionStream("deflate-raw" as CompressionFormat),
    );
    const reader = stream.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > ZIP_LIMITS.maxEntryBytes) {
        await reader.cancel();
        throw new Error("A decompressed ZIP entry exceeds the 20 MB per-file limit.");
      }
      chunks.push(value);
    }
    const output = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      output.set(chunk, offset);
      offset += chunk.length;
    }
    return output;
  } catch (error) {
    if (error instanceof Error && error.message.includes("20 MB")) throw error;
    throw new Error("A ZIP entry could not be decompressed. The archive may be damaged or use an unsupported compression method.");
  }
}

/** Reads ordinary ZIP archives without executing imported project code. ZIP64, encryption and split archives are rejected. */
export async function readProjectZip(file: File): Promise<ImportedProjectArchive> {
  if (!file.name.toLowerCase().endsWith(".zip")) throw new Error("Choose a .zip project archive.");
  if (file.size > ZIP_LIMITS.maxArchiveBytes) throw new Error("ZIP archive exceeds the 50 MB upload limit.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = findEndRecord(bytes);
  if (u16(view, end + 4) !== 0 || u16(view, end + 6) !== 0) throw new Error("Split ZIP archives are not supported.");
  const entries = u16(view, end + 10);
  const centralSize = u32(view, end + 12);
  const centralOffset = u32(view, end + 16);
  if (entries === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) {
    throw new Error("ZIP64 archives are not supported yet. Export the project as a standard ZIP.");
  }
  if (entries > IMPORT_LIMITS.maxFiles || centralOffset + centralSize > end) {
    throw new Error("ZIP directory is invalid or contains too many files.");
  }

  const files: ImportedProjectFile[] = [];
  const seen = new Set<string>();
  let cursor = centralOffset;
  let totalBytes = 0;

  for (let index = 0; index < entries; index++) {
    if (u32(view, cursor) !== CENTRAL_SIGNATURE) throw new Error("ZIP central directory is invalid.");
    const flags = u16(view, cursor + 8);
    const method = u16(view, cursor + 10);
    const expectedCrc = u32(view, cursor + 16);
    const compressedSize = u32(view, cursor + 20);
    const uncompressedSize = u32(view, cursor + 24);
    const nameLength = u16(view, cursor + 28);
    const extraLength = u16(view, cursor + 30);
    const commentLength = u16(view, cursor + 32);
    const externalAttributes = u32(view, cursor + 38);
    const localOffset = u32(view, cursor + 42);
    const nameStart = cursor + 46;
    if (nameStart + nameLength + extraLength + commentLength > bytes.length) throw new Error("ZIP entry metadata is truncated.");
    if (flags & 1) throw new Error("Password-protected ZIP archives are not supported.");
    if (flags & 0x40) throw new Error("Strongly encrypted ZIP entries are not supported.");
    if (method !== 0 && method !== 8) throw new Error("ZIP uses an unsupported compression method.");
    if (uncompressedSize > ZIP_LIMITS.maxEntryBytes) throw new Error("A ZIP entry exceeds the 20 MB per-file limit.");
    if (compressedSize === 0 && uncompressedSize > 0) throw new Error("ZIP entry has invalid compression metadata.");
    if (compressedSize > 0 && uncompressedSize / compressedSize > ZIP_LIMITS.maxCompressionRatio) {
      throw new Error("ZIP contains a suspiciously high compression ratio.");
    }
    const nameBytes = bytes.subarray(nameStart, nameStart + nameLength);
    const rawPath = (flags & 0x800) ? decoder.decode(nameBytes) : new TextDecoder("windows-1252").decode(nameBytes);
    cursor = nameStart + nameLength + extraLength + commentLength;
    if (rawPath.endsWith("/")) continue;
    const path = validateProjectPath(rawPath);
    if (seen.has(path)) throw new Error(`Duplicate ZIP path: ${path}`);
    seen.add(path);

    // Unix file-type bits: reject symlinks and non-regular special files.
    const unixMode = (externalAttributes >>> 16) & 0xffff;
    const fileType = unixMode & 0xf000;
    if (fileType === 0xa000 || (fileType !== 0 && fileType !== 0x8000)) {
      throw new Error(`Unsupported special file in ZIP: ${path}`);
    }
    if (u32(view, localOffset) !== LOCAL_SIGNATURE) throw new Error(`Invalid local ZIP header: ${path}`);
    const localNameLength = u16(view, localOffset + 26);
    const localExtraLength = u16(view, localOffset + 28);
    const localNameStart = localOffset + 30;
    if (localNameStart + localNameLength > bytes.length) throw new Error(`ZIP local filename is truncated: ${path}`);
    const localNameBytes = bytes.subarray(localNameStart, localNameStart + localNameLength);
    const localName = (flags & 0x800) ? decoder.decode(localNameBytes) : new TextDecoder("windows-1252").decode(localNameBytes);
    if (localName !== rawPath) throw new Error(`ZIP central and local filenames do not match: ${path}`);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > bytes.length) throw new Error(`ZIP data is truncated: ${path}`);
    const compressed = bytes.subarray(dataStart, dataEnd);
    const output = method === 0 ? compressed.slice() : await inflateRaw(compressed);
    if (output.length !== uncompressedSize || crc32(output) !== expectedCrc) {
      throw new Error(`ZIP integrity check failed: ${path}`);
    }
    totalBytes += output.length;
    if (totalBytes > IMPORT_LIMITS.maxTotalBytes) throw new Error("Uncompressed project exceeds the 100 MB import limit.");
    const fileRecord: ImportedProjectFile = { path, size: output.length, bytes: output };
    if (/\.(tsx?|jsx?|css|scss|sass|less|json|md|html)$/i.test(path) && output.length <= IMPORT_LIMITS.maxTextFileBytes) {
      try { fileRecord.text = decoder.decode(output); } catch { /* Keep binary bytes; malformed text is not source input. */ }
    }
    files.push(fileRecord);
  }

  // Strip the common single top-level folder that many ZIP exporters add.
  const firstSegments = files.map((item) => item.path.split("/")[0]);
  const wrapper = firstSegments.length > 0 && firstSegments.every((segment) => segment === firstSegments[0])
    && files.every((item) => item.path.includes("/")) ? firstSegments[0] : undefined;
  const normalizedFiles = wrapper
    ? files.map((item) => ({ ...item, path: item.path.slice(wrapper.length + 1) }))
    : files;
  const manifestText = normalizedFiles.find((item) => item.path === "package.json")?.text;
  let packageManifest: Record<string, unknown> | undefined;
  if (manifestText) {
    try { packageManifest = JSON.parse(manifestText) as Record<string, unknown>; }
    catch { throw new Error("package.json is not valid JSON."); }
  }
  const inspection = inspectProjectFiles(normalizedFiles.map(({ path, size }) => ({ path, size })), packageManifest);
  const htmlCandidates = ["index.html", "dist/index.html", "build/index.html", "public/index.html"];
  const htmlEntry = htmlCandidates.map((path) => normalizedFiles.find((item) => item.path.toLowerCase() === path))
    .find((item) => item?.text)?.text;
  return { files: normalizedFiles, inspection, packageManifest, htmlEntry };
}

export function readImportedTextFile(project: ImportedProjectArchive, path: string): string | undefined {
  const normalized = validateProjectPath(path);
  return project.files.find((file) => file.path === normalized)?.text;
}

export function importedProjectSummary(project: ImportedProjectArchive): string {
  const { inspection } = project;
  return [
    `Project: ${inspection.projectName}`,
    `Framework: ${inspection.framework}`,
    `Language: ${inspection.language}`,
    `Files: ${inspection.fileCount}; source: ${inspection.sourceFiles.length}; styles: ${inspection.styleFiles.length}; assets: ${inspection.assetFiles.length}`,
    `Dependencies: ${inspection.dependencies.join(", ") || "not detected"}`,
    ...inspection.warnings.map((warning) => `Warning: ${warning}`),
  ].join("\n");
}
