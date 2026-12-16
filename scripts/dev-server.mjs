import { Readable, pipeline } from 'node:stream';
import { isLocalHost } from './local-host.mjs';

// Turns a Node request into a fetch Request for the worker and writes its Response back.
export function createDevHandler(worker, env, port) {
  return async (req, res) => {
    if (!isLocalHost(req.headers.host)) {
      res.writeHead(421, { 'Content-Type': 'text/plain' }).end('Open Atlas Query at http://localhost:' + port);
      return;
    }
    // Only a plain path may follow the Host. new URL('//other.example/x', base) would switch to that host,
    // and so would an absolute URL, which would let the request name its own origin for the worker's checks.
    if (!req.url.startsWith('/')) {
      res.writeHead(400, { 'Content-Type': 'text/plain' }).end('Bad request');
      return;
    }
    try {
      const body = ['GET', 'HEAD'].includes(req.method) ? null : Readable.toWeb(req);
      const request = new Request(new URL(`http://${req.headers.host}${req.url}`), {
        method: req.method,
        headers: req.headers,
        body,
        duplex: body ? 'half' : undefined
      });
      const response = await worker.fetch(request, env);
      res.writeHead(response.status, Object.fromEntries(response.headers));
      // pipeline, not pipe: a body that errors part-way (such as a surface read that times out) cuts off
      // this response instead of crashing the server, and a client that leaves cancels the body.
      if (response.body) pipeline(Readable.fromWeb(response.body), res, () => {});
      else res.end();
    } catch {
      res.writeHead(500).end('Local server error');
    }
  };
}
