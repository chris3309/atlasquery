import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createDevHandler } from './dev-server.mjs';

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
const server = http.createServer(createDevHandler(worker, workerEnv, port));

server.listen(port, '127.0.0.1', () => console.log(`Atlas Query at http://localhost:${port}`));
