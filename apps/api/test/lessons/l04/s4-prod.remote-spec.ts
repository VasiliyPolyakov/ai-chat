/**
 * L04.S4 — production answers over HTTPS with the main commit, nothing else is exposed.
 * Runs only via `npm run lesson:check -- 4 --full --remote https://<domain>`.
 * Contract: milestone L04.
 */
import { connect } from 'node:tls';
import { httpGet } from '../../support/docker';
import { remoteMainSha, remoteUrl, tcpOpen } from '../../support/remote';

const base = remoteUrl();
const host = base.hostname;
const at = (path: string): string => new URL(path, base).toString();

describe('L04.S4 production over HTTPS', () => {
  it('GET /api/health → 200, db up, version = origin/main', async () => {
    const res = await httpGet(at('/api/health'), 10_000);
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toMatchObject({
      status: 'ok',
      version: remoteMainSha(),
      checks: { db: { status: 'up' } },
    });
  });

  it('plain HTTP redirects to HTTPS', async () => {
    const res = await fetch(`http://${host}/api/health`, {
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
    });
    expect([301, 308]).toContain(res.status);
    expect(res.headers.get('location') ?? '').toMatch(new RegExp(`^https://${host}/`));
  });

  it('the certificate is trusted and valid for at least 7 more days', async () => {
    const cert = await new Promise<{ authorized: boolean; validTo: string }>((resolve, reject) => {
      const socket = connect({ host, port: 443, servername: host }, () => {
        resolve({ authorized: socket.authorized, validTo: socket.getPeerCertificate().valid_to });
        socket.end();
      });
      socket.once('error', reject);
    });
    expect(cert.authorized).toBe(true);
    expect(new Date(cert.validTo).getTime()).toBeGreaterThan(Date.now() + 7 * 86_400_000);
  });

  it('unknown /api route → 404 JSON from the API, not the SPA', async () => {
    const res = await httpGet(at('/api/does-not-exist'), 10_000);
    expect({ status: res.status, json: res.contentType.includes('application/json') }).toEqual({
      status: 404,
      json: true,
    });
  });

  it.each(['/', '/some/route'])('GET %s → the SPA', async (path) => {
    const res = await httpGet(at(path), 10_000);
    expect({ status: res.status, root: res.body.includes('id="root"') }).toEqual({
      status: 200,
      root: true,
    });
  });
});

describe('L04.S4 exposed ports', () => {
  it.each([5432, 3000])('port %i is closed from the internet', async (port) => {
    expect(await tcpOpen(host, port)).toBe(false);
  });

  it('SSH (22) is open', async () => {
    expect(await tcpOpen(host, 22)).toBe(true);
  });
});
