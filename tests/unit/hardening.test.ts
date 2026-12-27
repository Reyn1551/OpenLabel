import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { sanitizeRelativeExportPath } from '@/core/fs-access';
import { filesFromZip, importFiles, importFromUrls, MAX_ZIP_ENTRIES } from '@/core/import';
import { parseWorkspaceSnapshot, WORKSPACE_FORMAT, WORKSPACE_VERSION } from '@/core/workspace';
import { useStudio } from '@/core/store';

describe('import and export hardening', () => {
  it('rejects traversal and unsafe relative export paths', () => {
    expect(sanitizeRelativeExportPath('train/images/a.png')).toEqual(['train', 'images', 'a.png']);
    expect(() => sanitizeRelativeExportPath('../secret.txt')).toThrow();
    expect(() => sanitizeRelativeExportPath('train/../../etc/passwd')).toThrow();
    expect(() => sanitizeRelativeExportPath('./a.png')).toThrow();
    expect(() => sanitizeRelativeExportPath('/abs/path.png')).toThrow();
    expect(() => sanitizeRelativeExportPath('C:/win/path.png')).toThrow();
    expect(() => sanitizeRelativeExportPath('dir\\file.png')).toThrow();
    expect(() => sanitizeRelativeExportPath('dir/bad\0name.png')).toThrow();
  });

  it('rejects 0-byte image files with clear message', async () => {
    const empty = new File([], 'blank.png', { type: 'image/png' });
    const result = await importFiles('prj_test', [empty]);
    expect(result.added).toHaveLength(0);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0].message).toMatch(/empty/i);
  });

  it('rejects empty zip and zip exceeding entry limit', async () => {
    await expect(filesFromZip(new File([], 'empty.zip', { type: 'application/zip' }))).rejects.toThrow(/empty/i);

    const files: Record<string, Uint8Array> = {};
    for (let i = 0; i <= MAX_ZIP_ENTRIES; i += 1) {
      files[`img_${i}.png`] = strToU8('x');
    }
    const packed = zipSync(files, { level: 0 });
    const bigZip = new File([packed as BlobPart], 'many.zip', { type: 'application/zip' });
    // jsdom's File implementation can omit arrayBuffer(); supply it directly.
    if (typeof bigZip.arrayBuffer !== 'function') {
      Object.defineProperty(bigZip, 'arrayBuffer', {
        value: async () => packed.buffer.slice(packed.byteOffset, packed.byteOffset + packed.byteLength),
      });
    }
    await expect(filesFromZip(bigZip)).rejects.toThrow(/limit/i);
  });

  it('rejects non-http(s) URLs in importFromUrls', async () => {
    const result = await importFromUrls('prj_test', ['javascript:alert(1)', 'file:///etc/passwd', 'not-a-url']);
    expect(result.added).toHaveLength(0);
    expect(result.errors).toHaveLength(3);
    expect(result.errors[0].message).toMatch(/http/i);
    expect(result.errors[1].message).toMatch(/http/i);
    expect(result.errors[2].message).toMatch(/invalid url/i);
  });
});

describe('workspace backup validation', () => {
  const validSnapshot = () => ({
    format: WORKSPACE_FORMAT,
    version: WORKSPACE_VERSION,
    exportedAt: new Date().toISOString(),
    projects: [
      {
        id: 'prj_1',
        name: 'Parts',
        type: 'object-detection',
        description: 'Demo',
        classes: [{ id: 'cls_1', name: 'bolt', color: '#1652e8' }],
        createdAt: 1000,
        updatedAt: 2000,
        split: { train: 70, valid: 20, test: 10 },
        autoLabel: { minAnnotations: 10, confidence: 0.55, maxPerImage: 25, nmsIou: 0.45, templateWeight: 0.35 },
        unknownField: 'should-be-stripped',
      },
    ],
    images: [],
    annotations: [],
    versions: [],
    models: [],
    blobs: [],
  });

  it('accepts valid v1 backups and strips unknown fields', () => {
    const parsed = parseWorkspaceSnapshot(JSON.stringify(validSnapshot()));
    expect(parsed.projects).toHaveLength(1);
    expect((parsed.projects[0] as unknown as Record<string, unknown>).unknownField).toBeUndefined();
  });

  it('rejects invalid format, wrong version, corrupt JSON, and prototype pollution keys', () => {
    expect(() => parseWorkspaceSnapshot('')).toThrow(/empty/i);
    expect(() => parseWorkspaceSnapshot('{bad')).toThrow(/valid JSON/i);
    expect(() => parseWorkspaceSnapshot(JSON.stringify({ ...validSnapshot(), format: 'other' }))).toThrow(/workspace backup/i);
    expect(() => parseWorkspaceSnapshot(JSON.stringify({ ...validSnapshot(), version: 99 }))).toThrow(/workspace backup/i);
    expect(() =>
      parseWorkspaceSnapshot('{"format":"openlabel-workspace","version":1,"projects":[],"images":[],"annotations":[],"versions":[],"models":[],"__proto__":{"polluted":true}}'),
    ).toThrow(/disallowed/i);
  });
});

describe('studio prediction dismissal', () => {
  it('removes only the selected suggestion when dismissing one prediction', () => {
    useStudio.setState({
      predictions: {
        img_1: [
          { classId: 'cls_a', score: 0.9, geometry: { kind: 'bbox', x: 1, y: 1, width: 10, height: 10 } },
          { classId: 'cls_b', score: 0.8, geometry: { kind: 'bbox', x: 20, y: 20, width: 10, height: 10 } },
        ],
      },
    });
    useStudio.getState().discardPrediction('img_1', 0);
    const remaining = useStudio.getState().predictions.img_1;
    expect(remaining).toHaveLength(1);
    expect(remaining[0].classId).toBe('cls_b');
  });
});
