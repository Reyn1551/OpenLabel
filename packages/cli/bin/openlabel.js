#!/usr/bin/env node
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import sirv from 'sirv';
import { createSignalHandler, sendJson } from './signal.js';

const here = dirname(fileURLToPath(import.meta.url));
const DIST = join(here, '..', 'dist');
const pkg = JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8'));

const { values, positionals } = parseArgs({
  options: {
    port: { type: 'string', short: 'p' },
    host: { type: 'string', default: '0.0.0.0' },
    'no-open': { type: 'boolean', default: false },
    check: { type: 'boolean', default: false },
    yes: { type: 'boolean', short: 'y', default: false },
    version: { type: 'boolean', short: 'v' },
    help: { type: 'boolean', short: 'h' },
  },
  allowPositionals: true,
});

if (values.help) {
  console.log(`openlabel ${pkg.version}

Usage: openlabel [options]
       openlabel update [--check] [--yes]

  -p, --port <n>   Port to listen on (default: 4173, else the next free one)
      --host <h>   Host to bind (default: 0.0.0.0, so paired devices can reach it;
                   use 127.0.0.1 to keep it on this machine only)
      --no-open    Do not open the browser
  -v, --version    Print version
  -h, --help       Print this help

  openlabel update          Check npm and install the newest release
      --check               Report the newest release without installing
  -y, --yes                 Install without asking (for scripts)

Your projects live in this browser origin. Use the same port to see them again.`);
  process.exit(0);
}
if (values.version) {
  console.log(pkg.version);
  process.exit(0);
}

const command = positionals[0] ?? 'serve';
if (command === 'update') {
  await runUpdate();
  process.exit(process.exitCode ?? 0);
}
if (command !== 'serve') {
  console.error(`openlabel: unknown command "${command}". Try: openlabel --help`);
  process.exit(1);
}

const explicitPort = values.port !== undefined;
const port = explicitPort ? Number.parseInt(values.port, 10) : 4173;
if (!Number.isInteger(port) || port < 0 || port > 65535) {
  console.error(`openlabel: invalid --port "${values.port}"`);
  process.exit(1);
}
if (!existsSync(join(DIST, 'index.html'))) {
  console.error('openlabel: bundled dist/ is missing. Reinstall the package.');
  process.exit(1);
}

// Hashed files under /assets are immutable; the shell and service worker must revalidate.
const serve = sirv(DIST, {
  single: 'index.html',
  etag: true,
  setHeaders(res, pathname) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; connect-src 'self'; worker-src 'self' blob:; manifest-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
    );
    const immutable = pathname.startsWith('/assets/') && /-[\w-]{8}\./.test(pathname);
    res.setHeader('Cache-Control', immutable ? 'public, max-age=31536000, immutable' : 'no-cache');
  },
});

const { handleSignal } = createSignalHandler();

/**
 * Reports this instance's reachable addresses.
 *
 * Browsers hide local IPs behind mDNS names in the SDP, so a page cannot learn
 * "where am I on the LAN" by inspecting a WebRTC candidate. The CLI can: it asks
 * the OS. That is what makes a one-click link work on the same network.
 */
function localAddresses() {
  const result = [];
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family !== 'IPv4' || entry.internal) continue;
      result.push(entry.address);
    }
  }
  return result;
}

const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');

  if (url.pathname === '/__info') {
    if (req.method === 'OPTIONS') {
      sendJson(req, res, 204, {});
      return;
    }
    sendJson(req, res, 200, {
      version: pkg.version,
      port: actualPort ?? port,
      addresses: localAddresses(),
    });
    return;
  }

  const signal = /^\/__signal\/([^/?#]+)/u.exec(req.url ?? '');
  if (signal) {
    void handleSignal(req, res, signal[1]);
    return;
  }
  serve(req, res);
});

// The app stores data per origin, so the default port stays stable. If it is
// taken, only an explicit --port fails; the default walks forward to a free one
// and prints the URL it chose.
const FALLBACK_ATTEMPTS = 20;
let actualPort = null;

function listen(portToTry, attemptsLeft) {
  function onListening() {
    server.off('error', onError);
    actualPort = server.address()?.port ?? portToTry;
    const host = ['0.0.0.0', '::'].includes(values.host) ? 'localhost' : values.host;
    const url = `http://${host.includes(':') ? `[${host}]` : host}:${actualPort}/`;
    const moved = !explicitPort && actualPort !== port;
    console.log(`
  OpenLabel ${pkg.version} · local-first image annotation studio
  ${url}
${moved ? `\n  Port ${port} was busy, so OpenLabel chose ${actualPort}.\n  Projects are stored per origin. Free ${port} to reopen work saved there.\n` : ''}
  Data stays in this browser (IndexedDB). Come back to this exact URL.
  Ctrl+C to stop.`);
    if (!values['no-open']) openBrowser(url);
  }
  function onError(err) {
    server.off('listening', onListening);
    if (err.code === 'EADDRINUSE' && !explicitPort && attemptsLeft > 0) {
      listen(portToTry + 1, attemptsLeft - 1);
      return;
    }
    if (err.code === 'EADDRINUSE') {
      console.error(`openlabel: port ${portToTry} is already in use.
Your projects are stored per origin (http://localhost:${portToTry}); switching ports looks empty.
Free the port, or pick another one:  openlabel --port 5173`);
    } else if (err.code === 'EACCES') {
      console.error(`openlabel: cannot bind ${values.host}:${portToTry}; try --port 9173.`);
    } else {
      console.error(`openlabel: ${err.message}`);
    }
    process.exit(1);
  }
  server.once('error', onError);
  server.once('listening', onListening);
  server.listen(portToTry, values.host);
}

listen(port, explicitPort ? 0 : FALLBACK_ATTEMPTS);

function openBrowser(url) {
  if (!process.stdout.isTTY || process.env.CI) return;
  const [cmd, args] =
    process.platform === 'darwin'
      ? ['open', [url]]
      : process.platform === 'win32'
        ? ['cmd', ['/c', 'start', '', url]]
        : ['xdg-open', [url]];
  try {
    spawn(cmd, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
  } catch {
    // No browser available; the URL is already printed.
  }
}

/**
 * Orders dotted versions by major, minor, patch, then pre-release.
 *
 * This is not full semver: the CLI only needs "is the registry newer than me",
 * and it never compares build metadata or ranges.
 */
function compareVersions(left, right) {
  const core = (value) => value.replace(/^v/u, '').split('-')[0].split('.').map((part) => Number.parseInt(part, 10) || 0);
  const a = core(left);
  const b = core(right);
  for (let index = 0; index < 3; index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return difference;
  }
  const prerelease = (value) => (value.includes('-') ? 1 : 0);
  return prerelease(right) - prerelease(left);
}

/** Reads the published version from the registry, so no npm install is needed. */
async function publishedVersion() {
  const response = await fetch('https://registry.npmjs.org/openlabel/latest', {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`the npm registry answered ${response.status}`);
  const body = await response.json();
  if (typeof body.version !== 'string') throw new Error('the npm registry returned no version');
  return body.version;
}

function installCommand(version) {
  return ['install', '--global', `openlabel@${version}`, '--no-fund', '--no-audit'];
}

function runInstall(version) {
  const args = installCommand(version);
  console.log(`  npm ${args.join(' ')}\n`);
  return new Promise((resolve) => {
    const child = spawn(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, { stdio: 'inherit' });
    child.on('error', () => {
      console.error(`openlabel update: could not run npm.

Install it yourself:  npm install --global openlabel@${version}`);
      resolve(1);
    });
    child.on('exit', (code, signal) => resolve(code ?? (signal ? 1 : 0)));
  });
}

/**
 * `openlabel update`: checks the registry, then upgrades the global install.
 *
 * Nothing is fetched or installed unless a newer release exists, and an
 * interactive run asks before changing the machine's global packages.
 */
async function runUpdate() {
  console.log(`  openlabel ${pkg.version} · checking npm for a newer release…`);
  let latest;
  try {
    latest = await publishedVersion();
  } catch (error) {
    console.error(`openlabel update: cannot check the npm registry (${error.message}).`);
    process.exitCode = 1;
    return;
  }

  if (compareVersions(latest, pkg.version) <= 0) {
    console.log(`  You are on the latest release (${pkg.version}).`);
    return;
  }
  console.log(`  ${latest} is available; you have ${pkg.version}.`);
  if (values.check) {
    console.log(`\n  Install it with:  npm install --global openlabel@${latest}`);
    return;
  }

  if (!values.yes) {
    if (!process.stdin.isTTY) {
      console.log(`\n  Install it with:  npm install --global openlabel@${latest}`);
      return;
    }
    const readline = createInterface({ input: process.stdin, output: process.stdout });
    const answer = await readline.question(`  Install ${latest} now? [Y/n] `);
    readline.close();
    if (/^n(o)?$/iu.test(answer.trim())) {
      console.log('  Cancelled. Nothing changed.');
      return;
    }
  }

  console.log('');
  const code = await runInstall(latest);
  if (code !== 0) {
    console.error(`\nopenlabel update: npm exited with ${code}. The installed version is unchanged.
Retry with:  npm install --global openlabel@${latest}`);
    process.exitCode = 1;
    return;
  }

  console.log(`\n  Updated to ${latest}. Restart any running openlabel to load it.`);
  if (here.includes(`${sep}_npx${sep}`)) {
    console.log('  You started this copy through npx, which keeps its own cache.\n  Use `npm install --global openlabel` so the command updates in place.');
  }
}

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => server.close(() => process.exit(0)));
}
