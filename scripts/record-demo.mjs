/**
 * Records a clean end-to-end demo video of OpenLabel into docs/assets/demo.mp4
 * and docs/assets/demo.gif.
 *
 * Usage:
 *     npm run build
 *     node scripts/record-demo.mjs
 *
 * Requires Playwright Chromium and ffmpeg on PATH.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from '@playwright/test';

const ROOT = resolve(process.cwd());
const DIST_INDEX = join(ROOT, 'dist', 'index.html');
const OUT_DIR = join(ROOT, 'docs', 'assets');
const OUT_MP4 = join(OUT_DIR, 'demo.mp4');
const OUT_GIF = join(OUT_DIR, 'demo.gif');
const PORT = 4175;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const MAX_GIF_BYTES = 6 * 1024 * 1024;
const VIEWPORT = { width: 1440, height: 810 };

if (!existsSync(DIST_INDEX)) {
  console.error('Missing dist/index.html. Run `npm run build` first.');
  process.exit(1);
}

mkdirSync(OUT_DIR, { recursive: true });
const videoTmpDir = mkdtempSync(join(tmpdir(), 'openlabel-demo-'));

function formatSize(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

async function waitForServer(url, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // Wait for preview server to bind.
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Preview server did not answer at ${url} within ${timeoutMs}ms`);
}

function runFfmpeg(args) {
  const res = spawnSync('ffmpeg', args, { stdio: 'pipe', encoding: 'utf8' });
  if (res.status !== 0) {
    throw new Error(`ffmpeg failed (${res.status}):\n${res.stderr?.slice(-1200) ?? ''}`);
  }
}

function probeMedia(filePath) {
  const res = spawnSync(
    'ffprobe',
    ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,duration', '-of', 'default=noprint_wrappers=1', filePath],
    { stdio: 'pipe', encoding: 'utf8' },
  );
  if (res.status !== 0) return '';
  return res.stdout.trim().replace(/\r?\n/g, ', ');
}

function startPreview() {
  if (process.platform === 'win32') {
    return spawn('cmd.exe', ['/c', 'npx', 'vite', 'preview', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'], {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  }
  return spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function stopPreview(child) {
  if (!child || !child.pid) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    child.kill('SIGTERM');
  }
}

const DEMO_OVERLAY_SCRIPT = () => {
  const STORAGE_KEY = '__openlabel_demo_chapter__';

  const ensureOverlay = () => {
    if (!document.body || document.getElementById('__ol_demo_root')) return;

    const style = document.createElement('style');
    style.id = '__ol_demo_style';
    style.textContent = `
      #__ol_demo_cursor {
        position: fixed;
        top: 0;
        left: 0;
        width: 18px;
        height: 18px;
        border-radius: 999px;
        border: 2.5px solid #1652e8;
        background: rgba(255, 255, 255, 0.72);
        box-shadow: 0 0 0 2px rgba(255, 255, 255, 0.92), 0 4px 12px rgba(21, 25, 34, 0.25);
        transform: translate(-100px, -100px) translate(-50%, -50%);
        pointer-events: none;
        z-index: 2147483647;
        transition: transform 40ms linear;
      }
      .__ol_demo_ripple {
        position: fixed;
        width: 14px;
        height: 14px;
        border-radius: 999px;
        border: 2px solid #1652e8;
        transform: translate(-50%, -50%) scale(0.8);
        pointer-events: none;
        z-index: 2147483646;
        opacity: 0.95;
        animation: __ol_ripple_anim 420ms ease-out forwards;
      }
      @keyframes __ol_ripple_anim {
        to {
          transform: translate(-50%, -50%) scale(2.8);
          opacity: 0;
        }
      }
      #__ol_demo_chapter {
        position: fixed;
        right: 14px;
        bottom: 14px;
        z-index: 2147483647;
        pointer-events: none;
        display: inline-flex;
        align-items: center;
        gap: 8px;
        background: rgba(21, 25, 34, 0.9);
        color: #fbfcfe;
        border: 1px solid rgba(255, 255, 255, 0.14);
        border-radius: 999px;
        padding: 6px 12px;
        font-family: 'Geist', 'Inter', 'Segoe UI', system-ui, sans-serif;
        font-size: 12px;
        font-weight: 500;
        letter-spacing: 0.01em;
        box-shadow: 0 8px 24px rgba(15, 21, 34, 0.24);
      }
      #__ol_demo_chapter .__ol_step {
        display: inline-block;
        background: #1652e8;
        color: #ffffff;
        font-variant-numeric: tabular-nums;
        font-weight: 600;
        font-size: 11px;
        border-radius: 999px;
        padding: 1px 7px;
      }
    `;
    document.head.appendChild(style);

    const root = document.createElement('div');
    root.id = '__ol_demo_root';

    const cursor = document.createElement('div');
    cursor.id = '__ol_demo_cursor';
    root.appendChild(cursor);

    const chapter = document.createElement('div');
    chapter.id = '__ol_demo_chapter';
    chapter.style.display = 'none';
    root.appendChild(chapter);

    document.body.appendChild(root);

    const renderChapter = () => {
      try {
        const raw = sessionStorage.getItem(STORAGE_KEY);
        if (!raw) {
          chapter.style.display = 'none';
          return;
        }
        const parsed = JSON.parse(raw);
        chapter.textContent = '';
        const stepEl = document.createElement('span');
        stepEl.className = '__ol_step';
        stepEl.textContent = parsed.step;
        const labelEl = document.createElement('span');
        labelEl.textContent = parsed.label;
        chapter.appendChild(stepEl);
        chapter.appendChild(labelEl);
        chapter.style.display = 'inline-flex';
      } catch {
        chapter.style.display = 'none';
      }
    };

    window.__setDemoChapter = (step, label) => {
      try {
        sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ step, label }));
      } catch {
        // Ignore storage errors.
      }
      renderChapter();
    };

    window.addEventListener(
      'mousemove',
      (event) => {
        cursor.style.transform = `translate(${event.clientX}px, ${event.clientY}px) translate(-50%, -50%)`;
      },
      { passive: true },
    );

    window.addEventListener(
      'mousedown',
      (event) => {
        const ripple = document.createElement('div');
        ripple.className = '__ol_demo_ripple';
        ripple.style.left = `${event.clientX}px`;
        ripple.style.top = `${event.clientY}px`;
        root.appendChild(ripple);
        window.setTimeout(() => ripple.remove(), 460);
      },
      { passive: true },
    );

    renderChapter();
    if (!window.__ol_demo_observer && document.documentElement) {
      window.__ol_demo_observer = new MutationObserver(() => {
        if (!document.getElementById('__ol_demo_root')) ensureOverlay();
      });
      window.__ol_demo_observer.observe(document.documentElement, { childList: true, subtree: true });
    }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', ensureOverlay, { once: true });
  } else {
    ensureOverlay();
  }
};

const preview = startPreview();
let browser;
let rawVideoPath = null;
const consoleErrors = [];

try {
  await waitForServer(BASE_URL);
  browser = await chromium.launch();
  const context = await browser.newContext({
    viewport: VIEWPORT,
    colorScheme: 'light',
    deviceScaleFactor: 1,
    recordVideo: { dir: videoTmpDir, size: VIEWPORT },
  });
  await context.addInitScript(DEMO_OVERLAY_SCRIPT);

  const page = await context.newPage();
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => consoleErrors.push(err.message));

  const pause = (ms) => page.waitForTimeout(ms);

  const setChapter = async (step, label) => {
    await page.evaluate(
      ({ s, l }) => {
        window.__setDemoChapter?.(s, l);
      },
      { s: step, l: label },
    );
  };

  const moveAndClick = async (locator, options = {}) => {
    const { steps = 16, pauseBefore = 180, pauseAfter = 450 } = options;
    await locator.scrollIntoViewIfNeeded();
    const box = await locator.boundingBox();
    if (!box) throw new Error('Target element has no bounding box');
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    await page.mouse.move(cx, cy, { steps });
    await pause(pauseBefore);
    await page.mouse.click(cx, cy);
    await pause(pauseAfter);
  };

  const smoothDrag = async (x1, y1, x2, y2, steps = 22) => {
    await page.mouse.move(x1, y1, { steps: 14 });
    await pause(180);
    await page.mouse.down();
    await pause(100);
    await page.mouse.move(x2, y2, { steps });
    await pause(160);
    await page.mouse.up();
    await pause(500);
  };

  // --- Chapter 1: Dashboard & Demo Dataset ---
  await page.goto(BASE_URL, { waitUntil: 'networkidle' });
  await page.getByRole('heading', { name: 'Your projects' }).waitFor({ timeout: 20_000 });
  await setChapter('1/7', 'Dashboard & Demo Dataset');
  await pause(1800);
  await moveAndClick(page.getByRole('button', { name: 'Load demo dataset' }).first(), {
    steps: 18,
    pauseAfter: 300,
  });
  await page.waitForURL(/\/projects\/[^/]+\/annotate$/, { timeout: 60_000 });
  await page.getByRole('application', { name: /Annotation canvas/i }).waitFor({ timeout: 30_000 });
  const studioUrl = page.url();
  const projectUrl = studioUrl.replace(/\/annotate$/, '');
  await pause(900);

  // --- Chapter 2: Manual Annotation & Focus Mode ---
  await setChapter('2/7', 'Manual Annotation & Focus Mode');
  const railButtons = page.locator('ul[aria-label="Images"] > li > button');
  const count = await railButtons.count();
  for (let i = 0; i < count; i += 1) {
    const text = (await railButtons.nth(i).textContent()) ?? '';
    if (/0 annotations/i.test(text)) {
      await moveAndClick(railButtons.nth(i), { steps: 14, pauseAfter: 450 });
      break;
    }
  }
  await page.keyboard.press('b');
  await page.keyboard.press('1');
  const canvasBox = await page.getByRole('application', { name: /Annotation canvas/i }).boundingBox();
  if (canvasBox) {
    await smoothDrag(
      canvasBox.x + canvasBox.width * 0.34,
      canvasBox.y + canvasBox.height * 0.3,
      canvasBox.x + canvasBox.width * 0.56,
      canvasBox.y + canvasBox.height * 0.56,
      24,
    );
  }
  await pause(650);
  await page.keyboard.press('d');
  await pause(500);
  await page.keyboard.press('a');
  await pause(500);
  await page.keyboard.press('\\');
  await pause(1100);
  await page.keyboard.press('\\');
  await pause(550);

  // --- Chapter 3: Few-Shot Auto Label ---
  await setChapter('3/7', 'On-Device Few-Shot Auto Label');
  await moveAndClick(page.getByRole('button', { name: /Auto Label/i }).first(), { steps: 16, pauseAfter: 450 });
  await moveAndClick(page.getByRole('button', { name: 'Train model' }), { steps: 16, pauseAfter: 250 });
  await page.getByText('Held-out metrics').waitFor({ timeout: 180_000 });
  await pause(1300);

  const labelBatchBtn = page.getByRole('button', { name: /Label unlabeled images/i });
  await moveAndClick(labelBatchBtn, { steps: 16, pauseAfter: 600 });
  // Wait for batch prediction to complete and render auto badges.
  await page
    .locator('ul[aria-label="Images"] > li', { hasText: /auto/i })
    .first()
    .waitFor({ timeout: 90_000 });
  await pause(500);

  const autoItem = page.locator('ul[aria-label="Images"] > li', { hasText: /auto/i }).first().locator('> button');
  await moveAndClick(autoItem, { steps: 16, pauseAfter: 1200 });

  const acceptAllBtn = page.getByRole('button', { name: 'Accept all' });
  if ((await acceptAllBtn.count()) > 0 && (await acceptAllBtn.isVisible())) {
    await moveAndClick(acceptAllBtn, { steps: 14, pauseAfter: 900 });
  } else {
    await pause(800);
  }

  // --- Chapter 4: Dataset Health ---
  await setChapter('4/7', 'Dataset Health');
  await moveAndClick(page.getByRole('link', { name: 'Dataset health' }), { steps: 16, pauseAfter: 400 });
  await page.getByRole('heading', { name: 'Dataset health' }).waitFor({ timeout: 20_000 });
  await pause(2400);

  // --- Chapter 5: Dataset Versions & Export ---
  await setChapter('5/7', 'Dataset Versions & Export');
  await moveAndClick(page.getByRole('link', { name: 'Dataset versions' }), { steps: 16, pauseAfter: 400 });
  await moveAndClick(page.getByRole('button', { name: 'New version' }).first(), { steps: 16, pauseAfter: 500 });
  const versionDialog = page.getByRole('dialog');
  await versionDialog.waitFor({ timeout: 15_000 });
  await moveAndClick(versionDialog.getByRole('button', { name: '80/10/10' }), { steps: 12, pauseAfter: 450 });
  await moveAndClick(versionDialog.getByRole('combobox', { name: /Resize/i }), { steps: 14, pauseAfter: 300 });
  await moveAndClick(page.getByRole('option', { name: 'Fit with padding' }), { steps: 12, pauseAfter: 350 });
  await moveAndClick(versionDialog.getByRole('button', { name: /640×640/ }), { steps: 12, pauseAfter: 450 });
  await moveAndClick(versionDialog.getByRole('button', { name: 'Create' }), { steps: 14, pauseAfter: 500 });
  const exportDialog = page.getByRole('dialog', { name: /Export dataset/i });
  await exportDialog.waitFor({ timeout: 20_000 });
  await pause(1600);
  await page.keyboard.press('Escape');
  await pause(350);

  // --- Chapter 6: Run Your Model (Local Inference) ---
  await setChapter('6/7', 'Run Your Model (Local Inference)');
  await moveAndClick(page.getByRole('link', { name: 'Run your model' }), { steps: 16, pauseAfter: 400 });
  await page.getByRole('heading', { name: 'Run your model' }).waitFor({ timeout: 20_000 });
  const picker = page.getByRole('combobox', { name: /Use current dataset image/i });
  const candidates = ['sample-14.png', 'sample-13.png', 'sample-12.png', 'sample-11.png'];
  for (const candidate of candidates) {
    if ((await picker.count()) === 0) break;
    await moveAndClick(picker, { steps: 12, pauseAfter: 250 });
    const opt = page.getByRole('option', { name: candidate, exact: true });
    if ((await opt.count()) === 0) {
      await page.keyboard.press('Escape');
      continue;
    }
    await moveAndClick(opt, { steps: 12, pauseAfter: 250 });
    await moveAndClick(page.getByRole('button', { name: 'Run inference' }), { steps: 14, pauseAfter: 1100 });
    const noPreds = await page.getByText('No suggestions at this threshold.').count();
    if (noPreds === 0) break;
  }
  await pause(2000);

  // --- Chapter 7: Team Sync, Backup & Themes ---
  await setChapter('7/7', 'Team Sync, Backup & Themes');
  await moveAndClick(page.getByRole('link', { name: 'Team' }), { steps: 16, pauseAfter: 700 });
  await page.getByRole('heading', { name: 'Team' }).waitFor({ timeout: 20_000 });
  await moveAndClick(page.getByRole('button', { name: /Claim next 10/i }), { steps: 16, pauseAfter: 700 });
  await moveAndClick(page.getByRole('button', { name: 'Mark done' }).first(), { steps: 14, pauseAfter: 900 });

  await moveAndClick(page.getByRole('button', { name: 'Settings' }), { steps: 16, pauseAfter: 550 });
  await page.getByRole('heading', { name: 'Settings' }).waitFor({ timeout: 15_000 });
  await moveAndClick(page.locator('label', { hasText: 'Dark' }), { steps: 12, pauseAfter: 1100 });
  await moveAndClick(page.locator('label', { hasText: 'Light' }), { steps: 12, pauseAfter: 900 });

  await moveAndClick(page.getByRole('link', { name: /OpenLabel|Projects/i }).first(), { steps: 16, pauseAfter: 500 });
  await page.getByRole('heading', { name: 'Your projects' }).waitFor({ timeout: 15_000 });
  await pause(2600);

  void projectUrl;

  const video = page.video();
  await context.close();
  rawVideoPath = video ? await video.path() : null;
  await browser.close();
  browser = undefined;

  if (!rawVideoPath || !existsSync(rawVideoPath)) {
    throw new Error('Playwright did not produce a recorded video file.');
  }

  console.log(`Raw webm recorded: ${rawVideoPath} (${formatSize(statSync(rawVideoPath).size)})`);

  // Transcode H.264 MP4 (1280x720, faststart, yuv420p for broad playback)
  runFfmpeg([
    '-y',
    '-i',
    rawVideoPath,
    '-vf',
    'scale=1280:720:flags=lanczos',
    '-c:v',
    'libx264',
    '-preset',
    'medium',
    '-crf',
    '22',
    '-pix_fmt',
    'yuv420p',
    '-r',
    '30',
    '-movflags',
    '+faststart',
    OUT_MP4,
  ]);

  // Transcode palette-optimized GIF for inline README preview
  const palettePath = join(videoTmpDir, 'palette.png');
  const encodeGif = (fps, width, maxColors) => {
    const filter = `fps=${fps},scale=${width}:-1:flags=lanczos`;
    runFfmpeg([
      '-y',
      '-i',
      rawVideoPath,
      '-vf',
      `${filter},palettegen=max_colors=${maxColors}:stats_mode=diff`,
      palettePath,
    ]);
    runFfmpeg([
      '-y',
      '-i',
      rawVideoPath,
      '-i',
      palettePath,
      '-lavfi',
      `${filter}[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle`,
      OUT_GIF,
    ]);
  };

  encodeGif(5, 800, 96);
  if (statSync(OUT_GIF).size > MAX_GIF_BYTES) {
    console.log(`GIF exceeded 6 MB (${formatSize(statSync(OUT_GIF).size)}), re-encoding at 4 fps / 720px...`);
    encodeGif(4, 720, 64);
  }

  console.log(`Saved ${OUT_MP4}: ${formatSize(statSync(OUT_MP4).size)} (${probeMedia(OUT_MP4)})`);
  console.log(`Saved ${OUT_GIF}: ${formatSize(statSync(OUT_GIF).size)} (${probeMedia(OUT_GIF)})`);
  console.log(`Console errors during recording: ${consoleErrors.length}`);
  if (consoleErrors.length > 0) console.log(consoleErrors);
} finally {
  if (browser) await browser.close().catch(() => {});
  stopPreview(preview);
  rmSync(videoTmpDir, { recursive: true, force: true });
}
