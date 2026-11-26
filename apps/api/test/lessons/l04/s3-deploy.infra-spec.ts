/**
 * L04.S3 — automatic deploy: infra/deploy.sh + job `deploy` in .github/workflows/ci.yml.
 * deploy.sh runs with DRY_RUN=1 and a fake `docker` first in PATH: if the script calls docker
 * in dry-run mode, the fake leaves a marker and the test fails. Nothing touches real Docker.
 * Contract: milestone L04.
 */
import { chmodSync, existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stringify } from 'yaml';
import { REPO_ROOT, readYaml, sh, type ShResult } from '../../support/docker';
import { shellcheck } from '../../support/remote';

const SCRIPT = 'infra/deploy.sh';
const CI_FILE = '.github/workflows/ci.yml';
const CHECKS = ['lint', 'typecheck', 'test', 'infra', 'gitleaks', 'smoke'];

let sandbox: string;
let deployDir: string;
let marker: string;

beforeAll(() => {
  sandbox = mkdtempSync(join(tmpdir(), 'deploy-sh-'));
  deployDir = join(sandbox, 'app');
  marker = join(sandbox, 'docker-called');
  const bin = join(sandbox, 'bin');
  sh('mkdir', ['-p', bin, deployDir]);
  const fake = join(bin, 'docker');
  writeFileSync(fake, `#!/bin/sh\necho "$@" >> "${marker}"\nexit 0\n`);
  chmodSync(fake, 0o755);
});
afterAll(() => rmSync(sandbox, { recursive: true, force: true }));

beforeEach(() => {
  rmSync(marker, { force: true });
  rmSync(join(deployDir, '.previous_tag'), { force: true });
});

function deploySh(args: string[]): ShResult {
  return sh(join(REPO_ROOT, SCRIPT), args, {
    env: {
      DRY_RUN: '1',
      DEPLOY_DIR: deployDir,
      PATH: `${join(sandbox, 'bin')}:${process.env.PATH ?? ''}`,
    },
    timeoutMs: 30_000,
  });
}

/** Index of the first output line matching re, -1 if none. */
function lineIndex(output: string, re: RegExp): number {
  return output.split('\n').findIndex((line) => re.test(line));
}

describe('L04.S3 deploy.sh', () => {
  it('is executable', () => {
    const file = join(REPO_ROOT, SCRIPT);
    expect(existsSync(file) && (statSync(file).mode & 0o111) !== 0).toBe(true);
  });

  it('passes shellcheck', () => {
    expect(existsSync(join(REPO_ROOT, SCRIPT))).toBe(true);
    const res = shellcheck(SCRIPT);
    expect({ code: res.code, output: res.code === 0 ? '' : res.output }).toEqual({
      code: 0,
      output: '',
    });
  });

  it('DRY_RUN=1 deploy <sha>: pull → migrate → up --wait, nothing executed', () => {
    const res = deploySh(['deploy', 'abc1234']);
    expect({ code: res.code, output: res.code === 0 ? '' : res.output }).toEqual({
      code: 0,
      output: '',
    });
    const out = res.stdout;
    const pull = lineIndex(out, /compose.*\bpull\b/);
    const migrate = lineIndex(out, /compose.*\brun\b.*\bmigrate\b/);
    const up = lineIndex(out, /compose.*\bup\b.*--wait/);
    expect({ pull: pull >= 0, migrate: migrate > pull, up: up > migrate }).toEqual({
      pull: true,
      migrate: true,
      up: true,
    });
    expect(out).toContain('abc1234');
    expect(existsSync(marker)).toBe(false);
  });

  it.each([
    ['no tag', ['deploy']],
    ['a moving tag', ['deploy', 'latest']],
    ['shell metacharacters', ['deploy', 'abc1234;touch_pwned']],
    ['an unknown command', ['destroy', 'abc1234']],
  ])('rejects %s with a non-zero exit', (_label, args) => {
    expect(existsSync(join(REPO_ROOT, SCRIPT))).toBe(true);
    expect(deploySh(args).code).not.toBe(0);
    expect(existsSync(marker)).toBe(false);
  });

  it('DRY_RUN=1 rollback: starts the tag from .previous_tag, never reverts the schema', () => {
    writeFileSync(join(deployDir, '.previous_tag'), 'def5678\n');
    const res = deploySh(['rollback']);
    expect({ code: res.code, output: res.code === 0 ? '' : res.output }).toEqual({
      code: 0,
      output: '',
    });
    expect(res.stdout).toContain('def5678');
    expect(lineIndex(res.stdout, /compose.*\bup\b.*--wait/)).toBeGreaterThanOrEqual(0);
    expect(res.stdout).not.toMatch(/revert/);
    expect(existsSync(marker)).toBe(false);
  });

  it('rollback without .previous_tag fails', () => {
    expect(existsSync(join(REPO_ROOT, SCRIPT))).toBe(true);
    expect(deploySh(['rollback']).code).not.toBe(0);
  });
});

type Job = {
  if?: unknown;
  needs?: unknown;
  environment?: unknown;
  concurrency?: unknown;
};
const jobs = readYaml<{ jobs?: Record<string, Job> }>(CI_FILE)?.jobs ?? {};
const deploy = jobs.deploy;
const deployText = deploy ? stringify(deploy) : '';

describe('L04.S3 ci.yml deploy job', () => {
  it('exists and runs only for main', () => {
    expect(Object.keys(jobs)).toContain('deploy');
    expect(String(deploy?.if ?? '')).toMatch(/refs\/heads\/main/);
  });

  it('needs every check and the images job', () => {
    const needs = Array.isArray(deploy?.needs)
      ? deploy.needs.map(String)
      : [String(deploy?.needs ?? '')];
    expect(needs).toEqual(expect.arrayContaining([...CHECKS, 'images']));
  });

  it('uses the GitHub environment "prod"', () => {
    const env = deploy?.environment;
    const name = typeof env === 'object' && env !== null ? (env as { name?: unknown }).name : env;
    expect(name).toBe('prod');
  });

  it('never runs two deploys at once and never cancels a running one', () => {
    const c = deploy?.concurrency;
    const group = typeof c === 'object' && c !== null ? (c as { group?: unknown }).group : c;
    const cancel =
      typeof c === 'object' && c !== null
        ? (c as { 'cancel-in-progress'?: unknown })['cancel-in-progress']
        : undefined;
    expect({ group, cancel: cancel === true }).toEqual({ group: 'deploy-prod', cancel: false });
  });

  it('runs deploy.sh with the commit SHA and checks /api/health afterwards', () => {
    expect(deployText).toContain('deploy.sh');
    expect(deployText).toMatch(/\$\{\{\s*github\.sha\s*\}\}/);
    expect(deployText).toContain('/api/health');
  });

  it('takes credentials from secrets, never inline', () => {
    expect(deployText).toMatch(/\$\{\{\s*secrets\.\w+\s*\}\}/);
    expect(deployText).not.toMatch(/PRIVATE KEY/);
  });
});
