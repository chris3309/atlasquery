import { mkdir, readFile, readdir, writeFile, copyFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

const assets = {};
const contentTypes = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2'
};

async function collect(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.name === '.env' || entry.name.startsWith('.env.')) {
      throw new Error(`Environment files cannot be published: ${file}`);
    }
    if (entry.isDirectory()) {
      await collect(file);
      continue;
    }
    if (!entry.isFile()) throw new Error(`Public assets must be regular files: ${file}`);
    const type = contentTypes[path.extname(file)];
    if (!type) throw new Error(`Unknown asset type: ${file}`);
    const buffer = await readFile(file);
    assets['/' + path.relative('public', file).split(path.sep).join('/')] = {
      type,
      body: type === 'font/woff2' ? buffer.toString('base64') : buffer.toString('utf8')
    };
  }
}

await collect('public');
const queryModule = (await readFile('public/query-plan.js', 'utf8')).replace(/^export /gm, '');
// The modules share one scope in the bundle, so their imports of each other are dropped.
const worldModule = (await readFile('public/world-search.js', 'utf8')).replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
const apiModule = (await readFile('worker/index.js', 'utf8')).replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
const worker = `
${queryModule}
${worldModule}
${apiModule}
const assets = ${JSON.stringify(assets)};
function serveAsset(pathname, method) {
  const asset = Object.hasOwn(assets, pathname) ? assets[pathname] : null;
  if (!asset) return new Response('Not found', { status: 404 });
  const body = asset.type === 'font/woff2' ? Uint8Array.from(atob(asset.body), char => char.charCodeAt(0)) : asset.body;
  return new Response(method === 'HEAD' ? null : body, {
    headers: {
      'Content-Type': asset.type,
      'Cache-Control': pathname.startsWith('/vendor/') ? 'public, max-age=86400' : 'no-cache',
      'X-Content-Type-Options': 'nosniff'
    }
  });
}
export default { fetch(request, env) { return handleRequest(request, env, serveAsset); } };
`;

await mkdir('dist/server', { recursive: true });
await writeFile('dist/server/index.js', worker);

// Hosting settings stay out of the repository. When a local .openai/hosting.json
// exists, the build still copies it so a hosted Site keeps its project link.
if (existsSync('.openai/hosting.json')) {
  await mkdir('dist/.openai', { recursive: true });
  await copyFile('.openai/hosting.json', 'dist/.openai/hosting.json');
}
