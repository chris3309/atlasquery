import http from 'node:http';
import { Readable } from 'node:stream';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { isLocalHost } from './local-host.mjs';

function readLocalConfig() {
  let source;
  try {
    source = readFileSync(new URL('../.env', import.meta.url), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }

  const entries = source.matchAll(/^[ \t]*(OPENAI_API_KEY|OPENAI_MODEL|OPENAI_PHOTO_MODEL|PORT)[ \t]*=[ \t]*(?:"([^"\r\n]*)"|'([^'\r\n]*)'|([^#\r\n]*))[ \t]*(?:#[^\r\n]*)?$/gm);
  return Object.fromEntries(Array.from(entries, ([, key, doubleQuoted, singleQuoted, unquoted]) => [
    key, doubleQuoted ?? singleQuoted ?? unquoted.trim()
  ]));
}

const { OPENAI_API_KEY, OPENAI_MODEL, OPENAI_PHOTO_MODEL, PORT } = { ...readLocalConfig(), ...process.env };
const workerEnv = { OPENAI_API_KEY, OPENAI_MODEL, OPENAI_PHOTO_MODEL };
const buildEnv = { ...process.env };
delete buildEnv.OPENAI_API_KEY;

const build = spawnSync(process.execPath, ['scripts/build.mjs'], { env: buildEnv, stdio: 'inherit' });
if (build.status !== 0) process.exit(build.status ?? 1);
const { default: worker } = await import('../dist/server/index.js');

const port = Number(PORT || 4173);
const server = http.createServer(async (req, res) => {
  if (!isLocalHost(req.headers.host)) {
    res.writeHead(421, { 'Content-Type': 'text/plain' }).end('Open Atlas Query at http://localhost:' + port);
    return;
  }
  try {
    const body = ['GET', 'HEAD'].includes(req.method) ? null : Readable.toWeb(req);
    const request = new Request(new URL(req.url, `http://${req.headers.host}`), {
      method: req.method,
      headers: req.headers,
      body,
      duplex: body ? 'half' : undefined
    });
    const response = await worker.fetch(request, workerEnv);
    res.writeHead(response.status, Object.fromEntries(response.headers));
    if (response.body) Readable.fromWeb(response.body).pipe(res);
    else res.end();
  } catch {
    res.writeHead(500).end('Local server error');
  }
});

server.listen(port, '127.0.0.1', () => console.log(`Atlas Query at http://localhost:${port}`));
