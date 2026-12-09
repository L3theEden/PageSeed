import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';

export async function reservePort() {
  const socket = createServer();
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const address = socket.address();
  const closed = once(socket, 'close');
  socket.close();
  await closed;
  if (!address || typeof address === 'string') throw new Error('未取得测试服务端口');
  return address.port;
}

export async function startMockDemo() {
  const port = await reservePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const demo = spawn(process.execPath, [fileURLToPath(new URL('../../demo/server.ts', import.meta.url))], {
    env: { ...process.env, PAGESEED_DEMO_PORT: String(port), PAGESEED_DEMO_AUTH: '1' },
    stdio: 'ignore',
  });
  async function stop() {
    if (demo.exitCode !== null || demo.signalCode !== null) return;
    const exit = once(demo, 'exit');
    demo.kill('SIGTERM');
    await exit;
  }
  try {
    await expect.poll(async () => (await fetch(`${baseUrl}/health`).catch(() => undefined))?.status).toBe(200);
  } catch (error) {
    await stop();
    throw error;
  }
  return { baseUrl, stop };
}
