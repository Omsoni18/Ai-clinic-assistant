// The production web server: Next.js with Brotli compression in front of it (`next start` only has
// gzip). Browsers that do not accept Brotli get gzip. Development still uses `next dev`.
import { createServer } from 'node:http';
import { constants } from 'node:zlib';
import compression from 'compression';
import next from 'next';

const port = Number(process.env.PORT ?? 3000);
// Quality 5 is close to the smallest size at a fraction of the work of the maximum (11), which
// matters because answers are compressed as they are sent.
const compress = compression({ brotli: { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } } });

const app = next({ dev: false, port });
const handle = app.getRequestHandler();
await app.prepare();

const server = createServer((req, res) => {
  compress(req, res, () => {
    handle(req, res).catch((e) => {
      console.error(e);
      if (!res.headersSent) res.statusCode = 500;
      res.end();
    });
  });
});
server.listen(port, () => console.log(`Web on :${port}`));

// Let requests that are being answered finish before the container stops.
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.once(signal, () => {
    server.close(() => process.exit(0));
    server.closeIdleConnections();
    setTimeout(() => process.exit(0), 10_000).unref();
  });
}
