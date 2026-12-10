/**
 * L04.S1 — the server is reachable by key only, DNS points at it, images are public.
 * Runs only via `npm run lesson:check -- 4 --full --remote https://<domain>`.
 * Contract: milestone L04.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { resolve4 } from 'node:dns/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sh } from '../../support/docker';
import { ghcrImage, remoteMainSha, remoteUrl, ssh } from '../../support/remote';

const host = remoteUrl().hostname;

describe('L04.S1 DNS and SSH', () => {
  it('the domain has an A record that points at the server (proxied = false)', async () => {
    const ips = await resolve4(host).catch(() => [] as string[]);
    expect(ips.length).toBeGreaterThan(0);
    // $SSH_CONNECTION = "<client ip> <client port> <server ip> <server port>"
    const conn = ssh(`deploy@${host}`, 'echo $SSH_CONNECTION');
    const serverIp = conn.stdout.trim().split(/\s+/)[2];
    expect({ code: conn.code, serverIpInDns: ips.includes(serverIp ?? '') }).toEqual({
      code: 0,
      serverIpInDns: true,
    });
  });

  it('user deploy runs docker without sudo', () => {
    const res = ssh(`deploy@${host}`, "docker version --format '{{.Server.Version}}'");
    expect({ code: res.code, output: res.code === 0 ? '' : res.output }).toEqual({
      code: 0,
      output: '',
    });
  });

  it('password authentication is not offered', () => {
    const res = ssh(`deploy@${host}`, 'true', [
      '-o',
      'PreferredAuthentications=password,keyboard-interactive',
      '-o',
      'PubkeyAuthentication=no',
    ]);
    expect(res.code).not.toBe(0);
    expect(res.stderr).toMatch(/Permission denied \(publickey\)/);
  });

  it('root cannot log in', () => {
    expect(ssh(`root@${host}`, 'true').code).not.toBe(0);
  });
});

describe('L04.S1 public images', () => {
  const sha = remoteMainSha();
  let dockerConfig: string;
  beforeAll(() => {
    // Empty Docker config = no stored credentials: proves the pull works anonymously.
    dockerConfig = mkdtempSync(join(tmpdir(), 'anon-docker-'));
  });
  afterAll(() => rmSync(dockerConfig, { recursive: true, force: true }));

  it.each(['api', 'web'] as const)('%s image of origin/main is pullable without login', (app) => {
    const image = ghcrImage(app, sha);
    const res = sh('docker', ['manifest', 'inspect', image], {
      env: { DOCKER_CONFIG: dockerConfig },
      timeoutMs: 60_000,
    });
    expect({ image, code: res.code, output: res.code === 0 ? '' : res.output }).toEqual({
      image,
      code: 0,
      output: '',
    });
  });
});
