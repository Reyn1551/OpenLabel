import { strToU8, zipSync } from 'fflate';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_FRAME_BYTES, parseFrame, parseOps } from '@/collab/transport';
import { buildExport, type ExportInput } from '@/core/exporters';
import { filesFromZip, importFiles, importFromUrls } from '@/core/import';
import { DEFAULT_SETTINGS, readMirroredSettings, sanitizeSettings } from '@/core/settings';
import { useStudio } from '@/core/store';
import { DEFAULT_AUGMENT, DEFAULT_PREPROCESS, type Annotation, type ImageMeta, type Project } from '@/core/types';
import { parseWorkspaceSnapshot, WORKSPACE_FORMAT, WORKSPACE_VERSION } from '@/core/workspace';

vi.mock('@/core/repo', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/core/repo')>();
  return {
    ...actual,
    saveProject: vi.fn(async (project: Project) => project),
    saveImageMeta: vi.fn(async () => undefined),
  };
});

describe('extreme settings and localStorage resilience', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('sanitizes arbitrary poisoned shapes back to defaults', () => {
    expect(sanitizeSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(sanitizeSettings(undefined)).toEqual(DEFAULT_SETTINGS);
    expect(sanitizeSettings('dark')).toEqual(DEFAULT_SETTINGS);
    expect(sanitizeSettings(['dark'])).toEqual(DEFAULT_SETTINGS);
    expect(
      sanitizeSettings({
        theme: 'neon',
        locale: 'zz',
        density: 999,
        reduceMotion: 'maybe',
        showConfidence: 'yes',
      }),
    ).toEqual(DEFAULT_SETTINGS);
  });

  it('recovers from corrupt JSON and prototype pollution in localStorage', () => {
    localStorage.setItem('openlabel.settings', '{not-valid-json');
    expect(readMirroredSettings()).toEqual(DEFAULT_SETTINGS);

    localStorage.setItem(
      'openlabel.settings',
      '{"__proto__":{"polluted":true},"theme":"dark","locale":"id","density":"compact","reduceMotion":"on","showConfidence":false}',
    );
    const parsed = readMirroredSettings();
    expect(parsed).toEqual({
      theme: 'dark',
      locale: 'id',
      density: 'compact',
      reduceMotion: 'on',
      showConfidence: false,
    });
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe('extreme CRDT op and frame validation', () => {
  const validStamp = { t: 1, p: 'peer_1' };

  it('rejects crafted ops with missing, NaN, oversized, or wrong-typed payloads', () => {
    const badOps: unknown[] = [
      // missing ann on ann.put
      { oid: 'o1', k: 'ann.put', s: validStamp },
      // NaN bbox coord
      {
        oid: 'o2',
        k: 'ann.put',
        s: validStamp,
        ann: {
          id: 'a1',
          imageId: 'i1',
          classId: 'c1',
          geometry: { kind: 'bbox', x: Number.NaN, y: 0, width: 10, height: 10 },
          createdAt: 1,
          updatedAt: 1,
        },
      },
      // Infinity bbox coord
      {
        oid: 'o3',
        k: 'ann.put',
        s: validStamp,
        ann: {
          id: 'a1',
          imageId: 'i1',
          classId: 'c1',
          geometry: { kind: 'bbox', x: 0, y: 0, width: Number.POSITIVE_INFINITY, height: 10 },
          createdAt: 1,
          updatedAt: 1,
        },
      },
      // Polygon with > 5000 points
      {
        oid: 'o4',
        k: 'ann.put',
        s: validStamp,
        ann: {
          id: 'a1',
          imageId: 'i1',
          classId: 'c1',
          geometry: {
            kind: 'polygon',
            points: Array.from({ length: 5001 }, () => ({ x: 1, y: 1 })),
          },
          createdAt: 1,
          updatedAt: 1,
        },
      },
      // img.meta with negative width
      {
        oid: 'o5',
        k: 'img.meta',
        s: validStamp,
        meta: { id: 'i1', name: 'a.png', width: -10, height: 10, mime: 'image/png', bytes: 100, split: 'train', tags: [], note: '', createdAt: 1 },
      },
      // img.done with non-boolean done
      { oid: 'o6', k: 'img.done', s: validStamp, imageId: 'i1', done: 'yes' },
      // proj.put with invalid project type
      { oid: 'o7', k: 'proj.put', s: validStamp, project: { name: 'X', description: '', type: 'hacking', classes: [] } },
      // negative Lamport clock
      { oid: 'o8', k: 'peer.name', s: { t: -1, p: 'peer_1' }, name: 'Alice' },
      // own __proto__ key
      JSON.parse('{"oid":"o9","k":"peer.name","s":{"t":1,"p":"peer_1"},"name":"Bob","__proto__":{"polluted":true}}'),
    ];

    for (const bad of badOps) {
      expect(parseOps(JSON.stringify({ ops: [bad] }))).toBeNull();
    }
  });

  it('rejects oversized frames beyond MAX_FRAME_BYTES', () => {
    const huge = 'x'.repeat(MAX_FRAME_BYTES + 100);
    expect(parseFrame(huge)).toBeNull();
  });
});

describe('extreme import, ZIP traversal, and URL validation', () => {
  it('flattens Windows backslash zip-slip paths and skips junk/non-image entries', async () => {
    const packed = zipSync(
      {
        '..\\..\\evil.png': strToU8('fake-png-bytes'),
        '__MACOSX/._ghost.png': strToU8('mac'),
        'folder/script.exe': strToU8('MZ'),
        'nested/ok.jpg': strToU8('fake-jpg-bytes'),
      },
      { level: 0 },
    );
    const zipFile = new File([packed as BlobPart], 'mixed.zip', { type: 'application/zip' });
    if (typeof zipFile.arrayBuffer !== 'function') {
      Object.defineProperty(zipFile, 'arrayBuffer', {
        value: async () => packed.buffer.slice(packed.byteOffset, packed.byteOffset + packed.byteLength),
      });
    }

    const extracted = await filesFromZip(zipFile);
    const names = extracted.map((f) => f.name).sort();
    expect(names).toEqual(['evil.png', 'ok.jpg']);
    for (const name of names) {
      expect(name).not.toContain('..');
      expect(name).not.toContain('\\');
      expect(name).not.toContain('/');
    }
  });

  it('rejects unsupported file types and non-http(s) URL schemes', async () => {
    const svg = new File(['<svg onload=alert(1)></svg>'], 'xss.svg', { type: 'image/svg+xml' });
    const html = new File(['<html></html>'], 'page.html', { type: 'text/html' });
    const exe = new File(['MZ'], 'payload.exe', { type: 'application/octet-stream' });
    const imported = await importFiles('prj_1', [svg, html, exe]);
    expect(imported.added).toHaveLength(0);
    expect(imported.errors).toHaveLength(3);

    const urlRes = await importFromUrls('prj_1', [
      'data:image/png;base64,iVBORw0KGgo=',
      'ftp://example.com/image.png',
      'javascript:alert(1)',
      'http://',
    ]);
    expect(urlRes.added).toHaveLength(0);
    expect(urlRes.errors).toHaveLength(4);
  });
});

describe('extreme workspace backup corruption resilience', () => {
  it('rejects malformed annotations, malformed models, and corrupt top-level structures', () => {
    const baseSnapshot = {
      format: WORKSPACE_FORMAT,
      version: WORKSPACE_VERSION,
      exportedAt: new Date().toISOString(),
      projects: [
        {
          id: 'prj_1',
          name: 'Valid',
          type: 'object-detection',
          description: '',
          classes: [{ id: 'cls_1', name: 'bolt', color: '#1652e8' }],
          createdAt: 1,
          updatedAt: 1,
          split: { train: 70, valid: 20, test: 10 },
          autoLabel: { minAnnotations: 10, confidence: 0.55, maxPerImage: 25, nmsIou: 0.45, templateWeight: 0.35 },
        },
      ],
      images: [],
      annotations: [],
      versions: [],
      models: [],
      blobs: [],
    };

    // Malformed annotation bbox (null / NaN) rejected
    expect(() =>
      parseWorkspaceSnapshot(
        JSON.stringify({
          ...baseSnapshot,
          annotations: [
            {
              id: 'a_bad',
              projectId: 'prj_1',
              imageId: 'img_1',
              classId: 'cls_1',
              geometry: { kind: 'bbox', x: null, y: 0, width: 10, height: 10 },
              createdAt: 1,
              updatedAt: 1,
            },
          ],
        }),
      ),
    ).toThrow(/non-numeric/i);

    // Malformed model missing weights/bias/metrics rejected
    expect(() =>
      parseWorkspaceSnapshot(
        JSON.stringify({
          ...baseSnapshot,
          models: [{ id: 'mdl_bad', projectId: 'prj_1' }],
        }),
      ),
    ).toThrow(/Invalid backup/i);

    // Non-array collections rejected
    expect(() =>
      parseWorkspaceSnapshot(JSON.stringify({ ...baseSnapshot, projects: 'not-an-array' })),
    ).toThrow(/missing required/i);

    // Prototype pollution via constructor key rejected
    expect(() =>
      parseWorkspaceSnapshot('{"format":"openlabel-workspace","version":1,"projects":[],"images":[],"annotations":[],"versions":[],"models":[],"constructor":{"polluted":true}}'),
    ).toThrow(/disallowed/i);
  });
});

describe('extreme studio store bounds', () => {
  beforeEach(() => {
    const project: Project = {
      id: 'prj_bounds',
      name: 'Bounds',
      type: 'object-detection',
      description: '',
      classes: [{ id: 'cls_1', name: 'bolt', color: '#1652e8' }],
      createdAt: 1,
      updatedAt: 1,
      split: { train: 70, valid: 20, test: 10 },
      autoLabel: { minAnnotations: 10, confidence: 0.55, maxPerImage: 25, nmsIou: 0.45, templateWeight: 0.35 },
    };
    const img: ImageMeta = {
      id: 'img_1',
      projectId: 'prj_bounds',
      name: 'frame.png',
      width: 640,
      height: 480,
      mime: 'image/png',
      bytes: 1024,
      hash: 'sha256-test',
      batchId: null,
      split: 'train',
      tags: [],
      pHash: '0123456789abcdef',
      descriptor: [],
      annotationCount: 0,
      note: '',
      createdAt: 1,
    };
    useStudio.setState({
      project,
      images: [img],
      annotations: {},
      selectedImageId: 'img_1',
      activeClassId: 'cls_1',
    });
  });

  it('clamps class names, dedupes case-insensitively, and rejects blank renames', async () => {
    const dup = await useStudio.getState().addClass('  BOLT  ');
    expect(dup?.id).toBe('cls_1');
    expect(useStudio.getState().project?.classes).toHaveLength(1);

    const longName = 'A'.repeat(500);
    const added = await useStudio.getState().addClass(longName, Array.from({ length: 100 }, (_, i) => `kp_${i}_${'x'.repeat(50)}`));
    expect(added?.name.length).toBe(64);
    expect(added?.keypoints?.length).toBe(64);
    expect(added?.keypoints?.[0].length).toBe(40);

    await useStudio.getState().updateClass('cls_1', { name: '    ' });
    expect(useStudio.getState().project?.classes.find((c) => c.id === 'cls_1')?.name).toBe('bolt');
  });

  it('clamps tags and notes to safe maximums', async () => {
    const manyTags = Array.from({ length: 100 }, (_, i) => `tag_${i}_${'z'.repeat(60)}`);
    await useStudio.getState().setTags('img_1', manyTags);
    const savedTags = useStudio.getState().images[0].tags;
    expect(savedTags.length).toBe(30);
    expect(savedTags.every((t) => t.length <= 40)).toBe(true);

    await useStudio.getState().setNote('img_1', 'N'.repeat(10_000));
    expect(useStudio.getState().images[0].note.length).toBe(2000);
  });
});

describe('extreme exporter safety with hostile names and out-of-bounds geometry', () => {
  const project: Project = {
    id: 'prj_exp',
    name: 'Hostile <script>alert(1)</script>',
    type: 'object-detection',
    description: '',
    classes: [
      { id: 'c1', name: '=cmd|\' /C calc\'!A0', color: '#1652e8' },
      { id: 'c2', name: '<script>alert(1)</script>', color: '#dc2626' },
    ],
    createdAt: 1,
    updatedAt: 1,
    split: { train: 100, valid: 0, test: 0 },
    autoLabel: { minAnnotations: 10, confidence: 0.55, maxPerImage: 25, nmsIou: 0.45, templateWeight: 0.35 },
  };
  const images: ImageMeta[] = [
    {
      id: 'i1',
      projectId: 'prj_exp',
      name: 'frame.png',
      width: 100,
      height: 100,
      mime: 'image/png',
      bytes: 100,
      hash: 'sha256-exp',
      batchId: null,
      split: 'train',
      tags: [],
      pHash: '0123456789abcdef',
      descriptor: [],
      annotationCount: 2,
      note: '',
      createdAt: 1,
    },
  ];
  const annotations: Annotation[] = [
    {
      id: 'a1',
      projectId: 'prj_exp',
      imageId: 'i1',
      classId: 'c1',
      geometry: { kind: 'bbox', x: -500, y: -500, width: 99_999, height: 99_999 },
      attributes: {},
      source: 'human',
      createdAt: 1,
      updatedAt: 1,
    },
    {
      id: 'a2',
      projectId: 'prj_exp',
      imageId: 'i1',
      classId: 'c2',
      geometry: { kind: 'bbox', x: 10, y: 10, width: 30, height: 30 },
      attributes: {},
      source: 'human',
      createdAt: 1,
      updatedAt: 1,
    },
  ];

  const exportInput: ExportInput = {
    project,
    images,
    annotations,
    splitOf: () => 'train',
    preprocess: DEFAULT_PREPROCESS,
    augment: { ...DEFAULT_AUGMENT, copies: 0 },
    includeImages: false,
    loadBlob: async () => undefined,
  };

  it('clamps out-of-bounds YOLO coordinates to [0, 1] with no NaN or Infinity', async () => {
    const result = await buildExport(exportInput, 'yolo');
    const labelFile = result.files.find((f) => f.path.endsWith('.txt') && f.path.includes('labels/'));
    expect(labelFile).toBeTruthy();
    const text = typeof labelFile!.data === 'string' ? labelFile!.data : new TextDecoder().decode(labelFile!.data);
    expect(text).not.toMatch(/NaN|Infinity/);
    for (const line of text.trim().split('\n')) {
      const nums = line.split(/\s+/).slice(1).map(Number);
      for (const n of nums) {
        expect(Number.isFinite(n)).toBe(true);
        expect(n).toBeGreaterThanOrEqual(0);
        expect(n).toBeLessThanOrEqual(1);
      }
    }
  });

  it('escapes XML tags in Pascal VOC and produces valid JSON in COCO and HF ImageFolder', async () => {
    const vocResult = await buildExport(exportInput, 'voc');
    const xml = vocResult.files.find((f) => f.path.endsWith('.xml'));
    expect(xml).toBeTruthy();
    const xmlText = typeof xml!.data === 'string' ? xml!.data : new TextDecoder().decode(xml!.data);
    expect(xmlText).not.toContain('<script>');
    expect(xmlText).toContain('&lt;script&gt;');

    const cocoResult = await buildExport(exportInput, 'coco');
    const cocoJson = cocoResult.files.find((f) => f.path.endsWith('.json'));
    expect(() => JSON.parse(String(cocoJson!.data))).not.toThrow();

    const hfResult = await buildExport(exportInput, 'hf-imagefolder');
    const jsonl = hfResult.files.find((f) => f.path.endsWith('metadata.jsonl'));
    expect(jsonl).toBeTruthy();
    for (const line of String(jsonl!.data).trim().split('\n')) {
      expect(() => JSON.parse(line)).not.toThrow();
    }
  });
});
