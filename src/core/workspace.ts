import { getDB } from './db';
import {
  DEFAULT_AUTO_LABEL,
  DEFAULT_AUGMENT,
  DEFAULT_PREPROCESS,
  type Annotation,
  type DatasetVersion,
  type ImageBlob,
  type ImageMeta,
  type ModelBundle,
  type Project,
  type ProjectType,
  type SplitName,
} from './types';

export const WORKSPACE_FORMAT = 'openlabel-workspace';
export const WORKSPACE_VERSION = 1;
export const MAX_BACKUP_IMPORT_BYTES = 80 * 1024 * 1024;
export const MAX_EMBEDDED_BLOB_BYTES = 50 * 1024 * 1024;

const PROJECT_TYPES = new Set<ProjectType>([
  'object-detection',
  'instance-segmentation',
  'keypoint',
  'classification',
]);
const SPLITS = new Set<SplitName>(['train', 'valid', 'test']);
const ANNOTATION_SOURCES = new Set(['human', 'auto', 'import']);
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export interface SerializedBlob {
  id: string;
  mime: string;
  thumbMime: string;
  data: string;
  thumbData: string;
}

export interface WorkspacePayload {
  format: typeof WORKSPACE_FORMAT;
  version: typeof WORKSPACE_VERSION;
  exportedAt: string;
  projects: Project[];
  images: Omit<ImageMeta, 'descriptor'>[];
  annotations: Annotation[];
  versions: DatasetVersion[];
  models: ModelBundle[];
  blobs?: SerializedBlob[];
  omittedBlobs?: number;
}

export interface ParsedWorkspace {
  projects: Project[];
  images: ImageMeta[];
  annotations: Annotation[];
  versions: DatasetVersion[];
  models: ModelBundle[];
  blobs: { id: string; mime: string; thumbMime: string; data: Uint8Array; thumbData: Uint8Array }[];
}

export interface RestoreSummary {
  projects: number;
  images: number;
  annotations: number;
  versions: number;
  models: number;
  blobs: number;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasDangerousKey(value: unknown, depth = 0): boolean {
  if (depth > 20 || typeof value !== 'object' || value === null) return false;
  if (Array.isArray(value)) {
    return value.some((item) => hasDangerousKey(item, depth + 1));
  }
  for (const key of Object.keys(value)) {
    if (DANGEROUS_KEYS.has(key)) return true;
    if (hasDangerousKey((value as Record<string, unknown>)[key], depth + 1)) return true;
  }
  return false;
}

function asNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`Invalid backup: expected non-empty string for ${field}`);
  }
  return value;
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asFiniteNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(encoded: string): Uint8Array {
  const binary = atob(encoded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

function sanitizeProject(raw: unknown): Project {
  if (!isPlainObject(raw)) throw new Error('Invalid backup: project must be an object');
  const id = asNonEmptyString(raw.id, 'project.id');
  const name = asNonEmptyString(raw.name, 'project.name');
  const type = raw.type as ProjectType;
  if (!PROJECT_TYPES.has(type)) throw new Error(`Invalid backup: unsupported project type "${String(raw.type)}"`);
  const rawClasses = Array.isArray(raw.classes) ? raw.classes : [];
  const classes = rawClasses.map((cls) => {
    if (!isPlainObject(cls)) throw new Error('Invalid backup: class entry must be an object');
    return {
      id: asNonEmptyString(cls.id, 'class.id'),
      name: asNonEmptyString(cls.name, 'class.name'),
      color: asString(cls.color, '#1652e8'),
      ...(Array.isArray(cls.keypoints) ? { keypoints: asStringArray(cls.keypoints) } : {}),
    };
  });
  const rawSplit = isPlainObject(raw.split) ? raw.split : {};
  const rawAuto = isPlainObject(raw.autoLabel) ? raw.autoLabel : {};
  return {
    id,
    name,
    type,
    description: asString(raw.description),
    classes,
    createdAt: asFiniteNumber(raw.createdAt, Date.now()),
    updatedAt: asFiniteNumber(raw.updatedAt, Date.now()),
    split: {
      train: asFiniteNumber(rawSplit.train, 70),
      valid: asFiniteNumber(rawSplit.valid, 20),
      test: asFiniteNumber(rawSplit.test, 10),
    },
    autoLabel: {
      minAnnotations: Math.max(1, Math.round(asFiniteNumber(rawAuto.minAnnotations, DEFAULT_AUTO_LABEL.minAnnotations))),
      confidence: Math.min(1, Math.max(0.05, asFiniteNumber(rawAuto.confidence, DEFAULT_AUTO_LABEL.confidence))),
      maxPerImage: Math.max(1, Math.round(asFiniteNumber(rawAuto.maxPerImage, DEFAULT_AUTO_LABEL.maxPerImage))),
      nmsIou: Math.min(1, Math.max(0.05, asFiniteNumber(rawAuto.nmsIou, DEFAULT_AUTO_LABEL.nmsIou))),
      templateWeight: Math.min(1, Math.max(0, asFiniteNumber(rawAuto.templateWeight, DEFAULT_AUTO_LABEL.templateWeight))),
    },
    ...(typeof raw.archived === 'boolean' ? { archived: raw.archived } : {}),
  };
}

function sanitizeImage(raw: unknown): ImageMeta {
  if (!isPlainObject(raw)) throw new Error('Invalid backup: image must be an object');
  const split = typeof raw.split === 'string' && SPLITS.has(raw.split as SplitName) ? (raw.split as SplitName) : null;
  return {
    id: asNonEmptyString(raw.id, 'image.id'),
    projectId: asNonEmptyString(raw.projectId, 'image.projectId'),
    name: asNonEmptyString(raw.name, 'image.name'),
    width: Math.max(1, Math.round(asFiniteNumber(raw.width, 1))),
    height: Math.max(1, Math.round(asFiniteNumber(raw.height, 1))),
    bytes: Math.max(0, Math.round(asFiniteNumber(raw.bytes, 0))),
    mime: asString(raw.mime, 'image/png'),
    hash: asString(raw.hash),
    createdAt: asFiniteNumber(raw.createdAt, Date.now()),
    tags: asStringArray(raw.tags),
    batchId: typeof raw.batchId === 'string' ? raw.batchId : null,
    split,
    pHash: asString(raw.pHash),
    descriptor: Array.isArray(raw.descriptor)
      ? raw.descriptor.filter((n): n is number => typeof n === 'number' && Number.isFinite(n))
      : [],
    annotationCount: Math.max(0, Math.round(asFiniteNumber(raw.annotationCount, 0))),
    note: asString(raw.note),
  };
}

function sanitizeGeometry(raw: unknown): Annotation['geometry'] {
  if (!isPlainObject(raw)) throw new Error('Invalid backup: geometry must be an object');
  if (raw.kind === 'bbox') {
    const x = asFiniteNumber(raw.x, NaN);
    const y = asFiniteNumber(raw.y, NaN);
    const width = asFiniteNumber(raw.width, NaN);
    const height = asFiniteNumber(raw.height, NaN);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width) || !Number.isFinite(height)) {
      throw new Error('Invalid backup: bbox geometry has non-numeric values');
    }
    return { kind: 'bbox', x, y, width: Math.max(0, width), height: Math.max(0, height) };
  }
  if (raw.kind === 'polygon' || raw.kind === 'keypoints' || raw.kind === 'polyline') {
    if (!Array.isArray(raw.points)) throw new Error('Invalid backup: points must be an array');
    const points = raw.points.map((pt) => {
      if (!isPlainObject(pt)) throw new Error('Invalid backup: point must be an object');
      const x = asFiniteNumber(pt.x, NaN);
      const y = asFiniteNumber(pt.y, NaN);
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        throw new Error('Invalid backup: point has non-numeric coordinates');
      }
      return { x, y };
    });
    return { kind: raw.kind, points };
  }
  throw new Error(`Invalid backup: unsupported geometry kind "${String(raw.kind)}"`);
}

function sanitizeAnnotation(raw: unknown): Annotation {
  if (!isPlainObject(raw)) throw new Error('Invalid backup: annotation must be an object');
  const source = typeof raw.source === 'string' && ANNOTATION_SOURCES.has(raw.source) ? (raw.source as Annotation['source']) : 'import';
  const attrs: Record<string, string> = {};
  if (isPlainObject(raw.attributes)) {
    for (const [key, value] of Object.entries(raw.attributes)) {
      if (typeof value === 'string') attrs[key] = value;
    }
  }
  return {
    id: asNonEmptyString(raw.id, 'annotation.id'),
    projectId: asNonEmptyString(raw.projectId, 'annotation.projectId'),
    imageId: asNonEmptyString(raw.imageId, 'annotation.imageId'),
    classId: asNonEmptyString(raw.classId, 'annotation.classId'),
    geometry: sanitizeGeometry(raw.geometry),
    attributes: attrs,
    source,
    ...(typeof raw.confidence === 'number' && Number.isFinite(raw.confidence) ? { confidence: raw.confidence } : {}),
    createdAt: asFiniteNumber(raw.createdAt, Date.now()),
    updatedAt: asFiniteNumber(raw.updatedAt, Date.now()),
  };
}

function sanitizeVersion(raw: unknown): DatasetVersion {
  if (!isPlainObject(raw)) throw new Error('Invalid backup: version must be an object');
  const classCounts: Record<string, number> = {};
  if (isPlainObject(raw.classCounts)) {
    for (const [k, v] of Object.entries(raw.classCounts)) {
      if (typeof v === 'number' && Number.isFinite(v)) classCounts[k] = v;
    }
  }
  const splitCounts = isPlainObject(raw.splitCounts) ? raw.splitCounts : {};
  const split = isPlainObject(raw.split) ? raw.split : {};
  const preprocess = isPlainObject(raw.preprocess) ? raw.preprocess : {};
  const augment = isPlainObject(raw.augment) ? raw.augment : {};
  const resizeMode = preprocess.resizeMode === 'stretch' || preprocess.resizeMode === 'fit' ? preprocess.resizeMode : 'none';
  return {
    id: asNonEmptyString(raw.id, 'version.id'),
    projectId: asNonEmptyString(raw.projectId, 'version.projectId'),
    name: asNonEmptyString(raw.name, 'version.name'),
    number: Math.max(1, Math.round(asFiniteNumber(raw.number, 1))),
    createdAt: asFiniteNumber(raw.createdAt, Date.now()),
    imageCount: Math.max(0, Math.round(asFiniteNumber(raw.imageCount, 0))),
    annotationCount: Math.max(0, Math.round(asFiniteNumber(raw.annotationCount, 0))),
    classCounts,
    splitCounts: {
      train: asFiniteNumber(splitCounts.train, 0),
      valid: asFiniteNumber(splitCounts.valid, 0),
      test: asFiniteNumber(splitCounts.test, 0),
    },
    split: {
      train: asFiniteNumber(split.train, 70),
      valid: asFiniteNumber(split.valid, 20),
      test: asFiniteNumber(split.test, 10),
    },
    preprocess: {
      resizeMode,
      width: Math.max(16, Math.round(asFiniteNumber(preprocess.width, DEFAULT_PREPROCESS.width))),
      height: Math.max(16, Math.round(asFiniteNumber(preprocess.height, DEFAULT_PREPROCESS.height))),
      grayscale: Boolean(preprocess.grayscale),
      autoOrient: preprocess.autoOrient !== false,
    },
    augment: {
      flipHorizontal: Boolean(augment.flipHorizontal),
      flipVertical: Boolean(augment.flipVertical),
      rotate90: Boolean(augment.rotate90),
      brightness: asFiniteNumber(augment.brightness, DEFAULT_AUGMENT.brightness),
      contrast: asFiniteNumber(augment.contrast, DEFAULT_AUGMENT.contrast),
      saturation: asFiniteNumber(augment.saturation, DEFAULT_AUGMENT.saturation),
      noise: asFiniteNumber(augment.noise, DEFAULT_AUGMENT.noise),
      blur: asFiniteNumber(augment.blur, DEFAULT_AUGMENT.blur),
      copies: Math.max(0, Math.round(asFiniteNumber(augment.copies, DEFAULT_AUGMENT.copies))),
    },
    imageIds: asStringArray(raw.imageIds),
    notes: asString(raw.notes),
  };
}

function sanitizeModel(raw: unknown): ModelBundle {
  if (!isPlainObject(raw)) throw new Error('Invalid backup: model must be an object');
  const id = asNonEmptyString(raw.id, 'model.id');
  const projectId = asNonEmptyString(raw.projectId, 'model.projectId');
  const projectType = raw.projectType as ProjectType;
  if (!PROJECT_TYPES.has(projectType)) throw new Error('Invalid backup: invalid model projectType');
  if (!Array.isArray(raw.classes) || !Array.isArray(raw.weights) || !Array.isArray(raw.bias) || !isPlainObject(raw.metrics)) {
    throw new Error('Invalid backup: model is missing required weights or metrics');
  }
  return {
    ...(raw as unknown as ModelBundle),
    id,
    projectId,
    projectType,
  };
}

/** Validates an exported workspace JSON string without touching IndexedDB. */
export function parseWorkspaceSnapshot(rawText: string): ParsedWorkspace {
  if (rawText.length === 0) throw new Error('Backup file is empty');
  if (new TextEncoder().encode(rawText).byteLength > MAX_BACKUP_IMPORT_BYTES) {
    throw new Error('Backup file exceeds the 80 MB import limit');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error('Backup file is not valid JSON');
  }
  if (!isPlainObject(parsed)) throw new Error('Backup file must contain a JSON object');
  if (hasDangerousKey(parsed)) throw new Error('Backup file contains disallowed property names');
  if (parsed.format !== WORKSPACE_FORMAT || parsed.version !== WORKSPACE_VERSION) {
    throw new Error('File is not a supported OpenLabel workspace backup (v1)');
  }
  if (
    !Array.isArray(parsed.projects) ||
    !Array.isArray(parsed.images) ||
    !Array.isArray(parsed.annotations) ||
    !Array.isArray(parsed.versions) ||
    !Array.isArray(parsed.models)
  ) {
    throw new Error('Backup file is missing required dataset arrays');
  }

  const projects = parsed.projects.map(sanitizeProject);
  const images = parsed.images.map(sanitizeImage);
  const annotations = parsed.annotations.map(sanitizeAnnotation);
  const versions = parsed.versions.map(sanitizeVersion);
  const models = parsed.models.map(sanitizeModel);

  const blobs: ParsedWorkspace['blobs'] = [];
  if (parsed.blobs !== undefined) {
    if (!Array.isArray(parsed.blobs)) throw new Error('Invalid backup: blobs must be an array');
    for (const item of parsed.blobs) {
      if (!isPlainObject(item)) throw new Error('Invalid backup: blob entry must be an object');
      const id = asNonEmptyString(item.id, 'blob.id');
      const dataStr = asNonEmptyString(item.data, 'blob.data');
      const thumbStr = typeof item.thumbData === 'string' && item.thumbData.length > 0 ? item.thumbData : dataStr;
      try {
        blobs.push({
          id,
          mime: asString(item.mime, 'image/png'),
          thumbMime: asString(item.thumbMime, asString(item.mime, 'image/png')),
          data: base64ToBytes(dataStr),
          thumbData: base64ToBytes(thumbStr),
        });
      } catch {
        throw new Error(`Invalid backup: corrupt image data for "${id}"`);
      }
    }
  }

  return { projects, images, annotations, versions, models, blobs };
}

export async function exportWorkspaceSnapshot(): Promise<{
  payload: WorkspacePayload;
  embeddedBlobs: number;
  omittedBlobs: number;
}> {
  const db = await getDB();
  const [projects, images, annotations, versions, models, rawBlobs] = await Promise.all([
    db.getAll('projects'),
    db.getAll('images'),
    db.getAll('annotations'),
    db.getAll('versions'),
    db.getAll('models'),
    db.getAll('blobs'),
  ]);

  const blobs: SerializedBlob[] = [];
  let totalRawBytes = 0;
  let omittedBlobs = 0;
  for (const entry of rawBlobs) {
    const blobBuf = entry.blobBytes ?? (entry.blob ? await entry.blob.arrayBuffer() : null);
    if (!blobBuf) continue;
    const thumbBuf = entry.thumbBytes ?? (entry.thumb ? await entry.thumb.arrayBuffer() : blobBuf);
    const entrySize = blobBuf.byteLength + thumbBuf.byteLength;
    if (totalRawBytes + entrySize > MAX_EMBEDDED_BLOB_BYTES) {
      omittedBlobs += 1;
      continue;
    }
    totalRawBytes += entrySize;
    blobs.push({
      id: entry.id,
      mime: entry.blobType || entry.blob?.type || 'image/png',
      thumbMime: entry.thumbType || entry.thumb?.type || entry.blobType || entry.blob?.type || 'image/png',
      data: bytesToBase64(new Uint8Array(blobBuf)),
      thumbData: bytesToBase64(new Uint8Array(thumbBuf)),
    });
  }

  const payload: WorkspacePayload = {
    format: WORKSPACE_FORMAT,
    version: WORKSPACE_VERSION,
    exportedAt: new Date().toISOString(),
    projects,
    images: images.map(({ descriptor: _descriptor, ...rest }) => rest),
    annotations,
    versions,
    models,
    blobs,
    ...(omittedBlobs > 0 ? { omittedBlobs } : {}),
  };

  return { payload, embeddedBlobs: blobs.length, omittedBlobs };
}

export async function importWorkspaceSnapshot(file: File): Promise<RestoreSummary> {
  if (file.size === 0) throw new Error('Backup file is empty');
  if (file.size > MAX_BACKUP_IMPORT_BYTES) {
    throw new Error('Backup file exceeds the 80 MB import limit');
  }
  const text = await file.text();
  const snapshot = parseWorkspaceSnapshot(text);

  const db = await getDB();
  const tx = db.transaction(['projects', 'images', 'blobs', 'annotations', 'versions', 'models'], 'readwrite');
  for (const project of snapshot.projects) tx.objectStore('projects').put(project);
  for (const image of snapshot.images) tx.objectStore('images').put(image);
  for (const annotation of snapshot.annotations) tx.objectStore('annotations').put(annotation);
  for (const version of snapshot.versions) tx.objectStore('versions').put(version);
  for (const model of snapshot.models) tx.objectStore('models').put(model);
  for (const blobEntry of snapshot.blobs) {
    const blobBytes = blobEntry.data.buffer.slice(
      blobEntry.data.byteOffset,
      blobEntry.data.byteOffset + blobEntry.data.byteLength,
    ) as ArrayBuffer;
    const thumbBytes = blobEntry.thumbData.buffer.slice(
      blobEntry.thumbData.byteOffset,
      blobEntry.thumbData.byteOffset + blobEntry.thumbData.byteLength,
    ) as ArrayBuffer;
    const record: ImageBlob = {
      id: blobEntry.id,
      blobBytes,
      blobType: blobEntry.mime,
      thumbBytes,
      thumbType: blobEntry.thumbMime,
    };
    tx.objectStore('blobs').put(record);
  }
  await tx.done;

  return {
    projects: snapshot.projects.length,
    images: snapshot.images.length,
    annotations: snapshot.annotations.length,
    versions: snapshot.versions.length,
    models: snapshot.models.length,
    blobs: snapshot.blobs.length,
  };
}
