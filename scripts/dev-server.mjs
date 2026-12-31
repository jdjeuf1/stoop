// npm start: serves the site on your computer with a pretend Firebase kept in memory.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve, extname, sep } from 'node:path';
const ROOT = resolve(import.meta.dirname, '..'), TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };

export function serve(port = 8080) {
  const groups = {}, streams = new Set(), tag = v => createHash('sha1').update(JSON.stringify(v ?? null)).digest('base64');
  const server = createServer(async (req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname), m = path.match(/^\/groups\/([\w-]{43})(?:\/([\w-]{1,48}))?\.json$/);
    const send = (code, body, head = {}) => { res.writeHead(code, { 'Content-Type': 'application/json', ...head }); res.end(JSON.stringify(body)); };
    if (m) {
      const [, g, item] = m, group = groups[g] ??= {};
      if (/event-stream/.test(req.headers.accept)) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
        const s = { g, res }; streams.add(s); res.on('close', () => streams.delete(s));
        return res.write(`event: put\ndata: ${JSON.stringify({ path: '/', data: Object.keys(group).length ? group : null })}\n\n`);
      }
      if (req.method === 'GET') return send(200, item ? group[item] ?? null : group, { ETag: tag(group[item]) });
      if (req.method === 'PUT' && item) {
        let body = ''; for await (const c of req) body += c;
        if (req.headers['if-match'] !== undefined && req.headers['if-match'] !== tag(group[item])) return send(412, group[item] ?? null);
        const v = JSON.parse(body); if (typeof v?.v !== 'string' || typeof v.t !== 'number') return send(401, { error: 'Permission denied' });
        group[item] = v; send(200, v);
        for (const s of streams) if (s.g === g) s.res.write(`event: put\ndata: ${JSON.stringify({ path: '/' + item, data: v })}\n\n`);
        return;
      }
      return send(401, { error: 'Permission denied' });
    }
    const file = resolve(ROOT, '.' + (path === '/' ? '/index.html' : path));
    if (!file.startsWith(ROOT + sep) || file.startsWith(resolve(ROOT, 'private')) || path.includes('/.')) return send(404, 'Not found');
    try { const data = await readFile(file); res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'text/plain', 'Cache-Control': 'no-store' }); res.end(data); } catch { send(404, 'Not found'); }
  });
  return new Promise(ok => server.listen(port, '127.0.0.1', () => ok({ port: server.address().port, groups, dropStreams: () => { for (const s of streams) s.res.destroy(); }, close: () => { server.closeAllConnections(); server.close(); } })));
}
if (process.argv[1] === import.meta.filename) console.log(`Stoop is at http://127.0.0.1:${(await serve(+process.argv[2] || 8080)).port}`);
