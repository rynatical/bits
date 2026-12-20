import http from 'node:http';
import { createBitsServer } from './app.ts';
import { kindAndPlace } from './errorLog.ts';

const PORT = Number.parseInt(process.env.PORT ?? '3000', 10);
const HOST = process.env.HOST ?? '0.0.0.0';

let server: http.Server | null = null;
let shuttingDown = false;

const bits = createBitsServer({
  onGracefulRestart: async () => {
    console.log('[bits] Graceful update drain initiated...');
    await shutdown(75); // Exit code 75 signals supervisor / Docker restart policy to boot new build
  },
});

server = http.createServer(bits.app);

// Node would stop as well, but write down the whole error, with what people sent
process.on('uncaughtException', (err) => {
  console.error(`[bits] Stopped: ${kindAndPlace(err)}`);
  process.exit(1);
});

async function shutdown(exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[bits] Shutting down cleanly (code=${exitCode})...`);
  if (server) {
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, 4000);
      t.unref();
      server!.close(() => {
        clearTimeout(t);
        resolve();
      });
      server!.closeIdleConnections?.();
    });
  }
  await bits.close();
  process.exit(exitCode);
}

process.on('SIGINT', () => void shutdown(0));
process.on('SIGTERM', () => void shutdown(0));

server.listen(PORT, HOST, () => {
  bits.updates.confirmStarted();
  console.log(
    `[bits] Server v${bits.bus.version} (boot=${bits.bus.bootId}) listening on http://${HOST}:${PORT}`
  );
  console.log(`[bits] PQ Hybrid Identity Key ID: ${bits.pqcIdentity.keyId} (ML-KEM-768 + X25519)`);
});
