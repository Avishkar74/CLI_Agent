import express from 'express';
import http from 'http';

export async function startStaticServer(rootDir, port = 0) {
  const app = express();
  app.use(express.static(rootDir));

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : port;

  return {
    url: `http://127.0.0.1:${actualPort}`,
    port: actualPort,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
