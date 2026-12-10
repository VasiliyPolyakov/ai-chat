/**
 * L04.S2 — production config: infra/compose.prod.yml + infra/Caddyfile with a domain.
 * `docker compose config` is resolved with an empty env file, so local infra/.env does not leak in.
 * Contract: milestone L04.
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REPO_ROOT, sh, type ShResult } from '../../support/docker';

const FILE = 'infra/compose.prod.yml';
const TAG = 'abc1234';
const DOMAIN = 'chat.example.com';
const PASSWORD = 'prod-test-password';
const REQUIRED_ENV = { IMAGE_TAG: TAG, DOMAIN, POSTGRES_PASSWORD: PASSWORD };

type Port = { target?: number; published?: string | number };
type Volume = { type?: string; source?: string; target?: string };
type Service = {
  image?: string;
  build?: unknown;
  ports?: Port[];
  restart?: string;
  environment?: Record<string, string | null>;
  volumes?: Volume[];
  logging?: { driver?: string; options?: Record<string, string> };
  depends_on?: Record<string, { condition?: string }>;
};
type Resolved = { services?: Record<string, Service> };

let envDir: string;
let emptyEnvFile: string;

function config(env: Record<string, string | undefined>): ShResult {
  return sh(
    'docker',
    [
      'compose',
      '-p',
      'chat-prod-config',
      '--env-file',
      emptyEnvFile,
      '-f',
      FILE,
      'config',
      '--format',
      'json',
    ],
    { env, timeoutMs: 60_000 },
  );
}

let resolved: Resolved = {};
let services: Record<string, Service> = {};

beforeAll(() => {
  envDir = mkdtempSync(join(tmpdir(), 'prod-env-'));
  emptyEnvFile = join(envDir, 'empty.env');
  writeFileSync(emptyEnvFile, '');
  const res = config(REQUIRED_ENV);
  if (res.code === 0) resolved = JSON.parse(res.stdout) as Resolved;
  services = resolved.services ?? {};
});
afterAll(() => rmSync(envDir, { recursive: true, force: true }));

describe('L04.S2 compose.prod.yml', () => {
  it('resolves with IMAGE_TAG, DOMAIN and POSTGRES_PASSWORD', () => {
    const res = config(REQUIRED_ENV);
    expect({ code: res.code, output: res.code === 0 ? '' : res.output }).toEqual({
      code: 0,
      output: '',
    });
  });

  it.each(Object.keys(REQUIRED_ENV))('refuses to resolve without %s (no silent default)', (key) => {
    expect(existsSync(join(REPO_ROOT, FILE))).toBe(true);
    expect(config({ ...REQUIRED_ENV, [key]: undefined }).code).not.toBe(0);
  });

  it('has services db, migrate, api, web and builds nothing on the server', () => {
    expect(Object.keys(services).sort()).toEqual(
      expect.arrayContaining(['api', 'db', 'migrate', 'web']),
    );
    expect(Object.entries(services).filter(([, s]) => s.build !== undefined)).toEqual([]);
  });

  it('api, migrate and web run GHCR images tagged with IMAGE_TAG; migrate = api image', () => {
    for (const name of ['api', 'migrate', 'web']) {
      expect({ name, image: services[name]?.image }).toEqual({
        name,
        image: expect.stringMatching(new RegExp(`^ghcr\\.io/.+:${TAG}$`)),
      });
    }
    expect(services.migrate?.image).toBe(services.api?.image);
  });

  it('db, migrate and api publish no ports; web publishes 80 and 443', () => {
    for (const name of ['db', 'migrate', 'api']) {
      expect({ name, ports: services[name]?.ports ?? [] }).toEqual({ name, ports: [] });
    }
    const published = (services.web?.ports ?? []).map((p) => Number(p.published));
    expect(published).toEqual(expect.arrayContaining([80, 443]));
  });

  it('api runs as production with APP_VERSION = IMAGE_TAG and the db service', () => {
    const env = services.api?.environment ?? {};
    expect(env.APP_ENV).toBe('production');
    expect(env.APP_VERSION).toBe(TAG);
    expect(env.DATABASE_URL ?? '').toContain('@db:5432/');
  });

  it('web serves the DOMAIN (Caddy turns on HTTPS for it)', () => {
    expect(services.web?.environment?.SITE_ADDRESS).toBe(DOMAIN);
  });

  it('db data and Caddy certificates live in named volumes', () => {
    const named = (s: Service | undefined, target: string): boolean =>
      (s?.volumes ?? []).some((v) => v.type === 'volume' && v.target === target);
    expect(named(services.db, '/var/lib/postgresql/data')).toBe(true);
    expect(named(services.web, '/data')).toBe(true);
  });

  it('db, api and web rotate logs (max-size) and restart on their own', () => {
    for (const name of ['db', 'api', 'web']) {
      const s = services[name];
      expect({ name, maxSize: Boolean(s?.logging?.options?.['max-size']) }).toEqual({
        name,
        maxSize: true,
      });
      expect({ name, restart: s?.restart }).toEqual({
        name,
        restart: expect.stringMatching(/^(always|unless-stopped)$/),
      });
    }
  });

  it('api starts only after migrate completed successfully', () => {
    expect(services.api?.depends_on?.migrate?.condition).toBe('service_completed_successfully');
  });
});

describe('L04.S2 Caddyfile for a domain', () => {
  it('adapts with SITE_ADDRESS=<domain>: that host, /api streamed (flush_interval -1)', () => {
    const res = sh(
      'docker',
      [
        'run',
        '--rm',
        '-e',
        `SITE_ADDRESS=${DOMAIN}`,
        '-v',
        `${REPO_ROOT}/infra/Caddyfile:/etc/caddy/Caddyfile:ro`,
        'caddy:2-alpine',
        'caddy',
        'adapt',
        '--config',
        '/etc/caddy/Caddyfile',
        '--adapter',
        'caddyfile',
      ],
      { timeoutMs: 120_000 },
    );
    expect({ code: res.code, output: res.code === 0 ? '' : res.output }).toEqual({
      code: 0,
      output: '',
    });
    const json = res.stdout.replace(/\s+/g, '');
    expect(json).toContain(`"host":["${DOMAIN}"]`);
    expect(json).toMatch(/"flush_interval":-1/);
  });
});
