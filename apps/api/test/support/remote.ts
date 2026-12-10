/**
 * Helpers for remote (production) checks and deploy-script checks:
 * production URL, GHCR image names, SSH, TCP probes, shellcheck.
 */
import net from 'node:net';
import { REPO_ROOT, sh, type ShResult } from './docker';

const SHELLCHECK_IMAGE = 'koalaman/shellcheck-alpine:v0.11.0';

/** Production base URL: `npm run lesson:check -- N --full --remote https://<domain>` (or REMOTE_URL). */
export function remoteUrl(): URL {
  const raw = process.env.REMOTE_URL;
  if (!raw) {
    throw new Error(
      'REMOTE_URL не задано: npm run lesson:check -- 4 --full --remote https://<домен>',
    );
  }
  const url = new URL(raw);
  if (url.protocol !== 'https:') throw new Error(`REMOTE_URL має бути https://…, а не ${raw}`);
  return url;
}

/** `owner/repo` of the GitHub origin, lowercase (GHCR names are lowercase). */
export function githubRepo(): string {
  const origin = sh('git', ['remote', 'get-url', 'origin']).stdout.trim();
  const m = /github\.com[:/]([^/]+)\/(.+?)(?:\.git)?$/.exec(origin);
  if (!m) throw new Error(`origin не вказує на GitHub: ${origin || '(немає origin)'}`);
  return `${m[1]}/${m[2]}`.toLowerCase();
}

/** Image published by CI: ghcr.io/<owner>/<repo>-<app>:<tag>. */
export function ghcrImage(app: 'api' | 'web', tag: string): string {
  return `ghcr.io/${githubRepo()}-${app}:${tag}`;
}

/** Current commit of main on GitHub (read-only, does not touch local refs). */
export function remoteMainSha(): string {
  const out = sh('git', ['ls-remote', 'origin', 'refs/heads/main']).stdout.trim();
  const sha = out.split(/\s+/)[0] ?? '';
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`не вдалося прочитати origin/main: ${out}`);
  return sha;
}

/** Non-interactive SSH: never prompts, fails fast. */
export function ssh(target: string, command: string, options: string[] = []): ShResult {
  return sh(
    'ssh',
    [
      '-o',
      'BatchMode=yes',
      '-o',
      'ConnectTimeout=10',
      '-o',
      'StrictHostKeyChecking=accept-new',
      ...options,
      target,
      command,
    ],
    { timeoutMs: 60_000 },
  );
}

/** true if a TCP connection to host:port succeeds within the timeout. */
export function tcpOpen(host: string, port: number, timeoutMs = 4_000): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const done = (ok: boolean): void => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

/** shellcheck of a repo file: local binary if installed, otherwise the pinned Docker image. */
export function shellcheck(relativePath: string): ShResult {
  if (sh('shellcheck', ['--version']).code === 0) return sh('shellcheck', [relativePath]);
  return sh('docker', [
    'run',
    '--rm',
    '-v',
    `${REPO_ROOT}:/mnt:ro`,
    '-w',
    '/mnt',
    SHELLCHECK_IMAGE,
    'shellcheck',
    relativePath,
  ]);
}
