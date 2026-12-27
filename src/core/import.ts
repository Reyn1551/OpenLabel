import { unzipSync } from 'fflate';
import type { ImageMeta } from './types';
import { computeDescriptor, computePHash, decodeImage, makeThumbnail } from './image';
import { putImages, uid, now } from './repo';

export const MAX_IMAGE_BYTES = 40 * 1024 * 1024;
export const MAX_ZIP_BYTES = 250 * 1024 * 1024;
export const MAX_ZIP_ENTRIES = 2000;
export const MAX_ZIP_UNCOMPRESSED_BYTES = 500 * 1024 * 1024;
export const URL_FETCH_TIMEOUT_MS = 15_000;
const IMAGE_EXTENSIONS = /\.(png|jpe?g|webp|gif|bmp|avif)$/i;
const IMAGE_MIMES = /^image\/(png|jpeg|webp|gif|bmp|avif)$/i;

export interface ImportProgress {
  done: number;
  total: number;
  message?: string;
}

export interface ImportResult {
  added: ImageMeta[];
  skipped: number;
  errors: { name: string; message: string }[];
}

async function sha256(blob: Blob): Promise<string> {
  const buffer = await blob.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function isImageFile(file: File): boolean {
  return IMAGE_MIMES.test(file.type) || IMAGE_EXTENSIONS.test(file.name);
}

/** Builds the complete metadata record for one image blob. */
export async function buildImageRecord(
  projectId: string,
  name: string,
  blob: Blob,
  batchId: string | null,
  knownHashes: Set<string>,
): Promise<{ meta: ImageMeta; blob: Blob; thumb: Blob } | null> {
  const hash = await sha256(blob);
  if (knownHashes.has(hash)) return null;
  knownHashes.add(hash);
  const decoded = await decodeImage(blob);
  try {
    const thumb = await makeThumbnail(decoded.bitmap, 384);
    const [pHash, descriptor] = await Promise.all([
      computePHash(decoded.bitmap),
      computeDescriptor(decoded.bitmap),
    ]);
    const record: ImageMeta = {
      id: uid('img'),
      projectId,
      name,
      width: decoded.width,
      height: decoded.height,
      bytes: blob.size,
      mime: blob.type || 'image/png',
      hash,
      createdAt: now(),
      tags: [],
      batchId,
      split: null,
      pHash,
      descriptor,
      annotationCount: 0,
      note: '',
    };
    return { meta: record, blob, thumb };
  } finally {
    decoded.bitmap.close();
  }
}

export async function importFiles(
  projectId: string,
  files: File[],
  options: {
    knownHashes?: Set<string>;
    onProgress?: (progress: ImportProgress) => void;
  } = {},
): Promise<ImportResult> {
  const known = options.knownHashes ?? new Set<string>();
  const batchId = uid('bat');
  const images: { meta: ImageMeta; blob: Blob; thumb: Blob }[] = [];
  const errors: { name: string; message: string }[] = [];
  let skipped = 0;
  const total = files.length;

  for (let index = 0; index < files.length; index++) {
    const file = files[index];
    options.onProgress?.({ done: index, total, message: file.name });
    try {
      if (!isImageFile(file)) {
        errors.push({ name: file.name, message: 'Unsupported file type' });
        continue;
      }
      if (file.size === 0) {
        errors.push({ name: file.name, message: 'File is empty (0 bytes)' });
        continue;
      }
      if (file.size > MAX_IMAGE_BYTES) {
        errors.push({ name: file.name, message: 'File is larger than the 40 MB limit' });
        continue;
      }
      const built = await buildImageRecord(projectId, file.name, file, batchId, known);
      if (!built) {
        skipped += 1;
        continue;
      }
      images.push(built);
    } catch (error) {
      errors.push({ name: file.name, message: error instanceof Error ? error.message : String(error) });
    }
  }

  await putImages(images);
  options.onProgress?.({ done: total, total });
  return { added: images.map((item) => item.meta), skipped, errors };
}

/** Expands a zip archive (folders are flattened, junk entries ignored). */
export async function filesFromZip(zip: File): Promise<File[]> {
  if (zip.size === 0) throw new Error('ZIP archive is empty (0 bytes)');
  if (zip.size > MAX_ZIP_BYTES) {
    throw new Error(`ZIP archive is larger than the ${Math.round(MAX_ZIP_BYTES / (1024 * 1024))} MB limit`);
  }
  const buffer = new Uint8Array(await zip.arrayBuffer());
  let entryCount = 0;
  let totalBytes = 0;
  const entries = unzipSync(buffer, {
    filter(file) {
      if (file.name.endsWith('/') || file.name.endsWith('\\')) return false;
      const base = file.name.split(/[\\/]/).pop() ?? file.name;
      if (base.startsWith('.') || file.name.includes('__MACOSX')) return false;
      if (!IMAGE_EXTENSIONS.test(base)) return false;
      entryCount += 1;
      if (entryCount > MAX_ZIP_ENTRIES) {
        throw new Error(`ZIP archive exceeds the ${MAX_ZIP_ENTRIES}-file limit`);
      }
      if (file.originalSize > MAX_IMAGE_BYTES) {
        throw new Error(`ZIP entry "${base}" exceeds the 40 MB per-image limit`);
      }
      totalBytes += file.originalSize;
      if (totalBytes > MAX_ZIP_UNCOMPRESSED_BYTES) {
        throw new Error(
          `ZIP archive exceeds the ${Math.round(MAX_ZIP_UNCOMPRESSED_BYTES / (1024 * 1024))} MB uncompressed limit`,
        );
      }
      return true;
    },
  });
  const files: File[] = [];
  let actualTotal = 0;
  for (const [path, data] of Object.entries(entries)) {
    const name = path.split(/[\\/]/).pop() ?? path;
    actualTotal += data.byteLength;
    if (actualTotal > MAX_ZIP_UNCOMPRESSED_BYTES) {
      throw new Error(
        `ZIP archive exceeds the ${Math.round(MAX_ZIP_UNCOMPRESSED_BYTES / (1024 * 1024))} MB uncompressed limit`,
      );
    }
    if (data.byteLength > MAX_IMAGE_BYTES) {
      throw new Error(`ZIP entry "${name}" exceeds the 40 MB per-image limit`);
    }
    files.push(new File([data as BlobPart], name, { type: mimeForName(name) }));
  }
  return files;
}

export function mimeForName(name: string): string {
  const extension = name.toLowerCase().split('.').pop() ?? '';
  switch (extension) {
    case 'png':
      return 'image/png';
    case 'gif':
      return 'image/gif';
    case 'webp':
      return 'image/webp';
    case 'bmp':
      return 'image/bmp';
    case 'avif':
      return 'image/avif';
    default:
      return 'image/jpeg';
  }
}

/** Accepts drop payloads: images, directories (via webkitGetAsEntry) and zips. */
export async function filesFromDataTransfer(data: DataTransfer): Promise<File[]> {
  const items = data.items;
  const collected: File[] = [];
  let usedEntries = false;
  if (items && items.length) {
    const readers: Promise<File[]>[] = [];
    for (const item of Array.from(items)) {
      if (item.kind !== 'file') continue;
      const entry = item.webkitGetAsEntry?.();
      if (!entry) continue;
      usedEntries = true;
      if (entry.isDirectory) {
        readers.push(readDirectory(entry as FileSystemDirectoryEntry));
      } else if (entry.isFile) {
        readers.push(entryFile(entry as FileSystemFileEntry).then((file) => (file ? [file] : [])));
      }
    }
    if (usedEntries) {
      const batches = await Promise.all(readers);
      for (const batch of batches) collected.push(...batch);
    }
  }
  if (!usedEntries) {
    collected.push(...Array.from(data.files));
  }
  const images: File[] = [];
  for (const file of collected) {
    if (file.type === 'application/zip' || file.name.toLowerCase().endsWith('.zip')) {
      images.push(...(await filesFromZip(file)));
    } else {
      images.push(file);
    }
  }
  return images;
}

function readEntries(reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> {
  const { promise, resolve } = Promise.withResolvers<FileSystemEntry[]>();
  reader.readEntries(resolve, () => resolve([]));
  return promise;
}

function entryFile(entry: FileSystemFileEntry): Promise<File | null> {
  const { promise, resolve } = Promise.withResolvers<File | null>();
  entry.file(resolve, () => resolve(null));
  return promise;
}

async function readDirectory(entry: FileSystemDirectoryEntry): Promise<File[]> {
  const reader = entry.createReader();
  const files: File[] = [];
  let batch = await readEntries(reader);
  while (batch.length > 0) {
    for (const child of batch) {
      if (child.isFile) {
        const file = await entryFile(child as FileSystemFileEntry);
        if (file) files.push(file);
      } else if (child.isDirectory) {
        files.push(...(await readDirectory(child as FileSystemDirectoryEntry)));
      }
    }
    batch = await readEntries(reader);
  }
  return files;
}

export async function importFromUrls(
  projectId: string,
  urls: string[],
  options: { knownHashes?: Set<string>; onProgress?: (progress: ImportProgress) => void } = {},
): Promise<ImportResult> {
  const known = options.knownHashes ?? new Set<string>();
  const batchId = uid('bat');
  const images: { meta: ImageMeta; blob: Blob; thumb: Blob }[] = [];
  const errors: { name: string; message: string }[] = [];
  let skipped = 0;
  for (let index = 0; index < urls.length; index++) {
    const url = urls[index];
    options.onProgress?.({ done: index, total: urls.length, message: url });
    try {
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        throw new Error('Invalid URL');
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('Only http and https URLs are allowed');
      }
      const response = await fetch(parsed.toString(), {
        signal: AbortSignal.timeout(URL_FETCH_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const contentLength = Number(response.headers.get('content-length') ?? '0');
      if (Number.isFinite(contentLength) && contentLength > MAX_IMAGE_BYTES) {
        throw new Error('File is larger than the 40 MB limit');
      }
      const blob = await response.blob();
      if (blob.size === 0) throw new Error('File is empty (0 bytes)');
      if (blob.size > MAX_IMAGE_BYTES) throw new Error('File is larger than the 40 MB limit');
      const name = decodeURIComponent(parsed.pathname.split('/').pop() || `image_${index}.png`);
      const built = await buildImageRecord(projectId, name, blob, batchId, known);
      if (!built) {
        skipped += 1;
        continue;
      }
      images.push(built);
    } catch (error) {
      errors.push({ name: url, message: error instanceof Error ? error.message : String(error) });
    }
  }
  await putImages(images);
  return { added: images.map((i) => i.meta), skipped, errors };
}
