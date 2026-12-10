/**
 * L04.S1 — server bootstrap: infra/cloud-init.yml (file contract, no Docker needed).
 * Contract: milestone L04.
 */
import { asList, readText, readYaml } from '../../support/docker';

const FILE = 'infra/cloud-init.yml';

type User = { name?: unknown; groups?: unknown; ssh_authorized_keys?: unknown };
type CloudConfig = { users?: unknown; ssh_pwauth?: unknown; disable_root?: unknown };

const text = readText(FILE) ?? '';
const config = readYaml<CloudConfig>(FILE) ?? {};
const users = asList(config.users).filter((u): u is User => typeof u === 'object' && u !== null);
const deploy = users.find((u) => u.name === 'deploy');

/** `groups` as a list or a comma-separated string. */
function groupsOf(user: User | undefined): string[] {
  const g = user?.groups;
  if (typeof g === 'string') return g.split(',').map((s) => s.trim());
  return asList(g).map(String);
}

describe('L04.S1 cloud-init', () => {
  it('is a cloud-config file', () => {
    expect(text.split('\n')[0]?.trim()).toBe('#cloud-config');
  });

  it('creates user "deploy" with an SSH key and docker access', () => {
    expect(deploy).toBeDefined();
    expect(asList(deploy?.ssh_authorized_keys).length).toBeGreaterThan(0);
    expect(groupsOf(deploy)).toContain('docker');
  });

  it('turns off SSH password login and root login', () => {
    expect(config.ssh_pwauth).toBe(false);
    expect(text).toMatch(/PasswordAuthentication\s+no/);
    expect(text).toMatch(/PermitRootLogin\s+no/);
  });

  it('installs Docker with the compose plugin', () => {
    expect(text).toMatch(/docker-compose-plugin|get\.docker\.com/);
  });

  it('contains public keys only, never a private key', () => {
    expect(text).toMatch(/ssh-(ed25519|rsa) /);
    expect(text).not.toMatch(/PRIVATE KEY/);
  });
});
