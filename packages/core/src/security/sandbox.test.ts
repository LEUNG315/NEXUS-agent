// Sandbox escape tests — verify ProcessSandbox wrapCommand produces correct
// bubblewrap arguments for namespace isolation; validate sanitizeEnv coverage

import { describe, it, expect } from 'vitest';
import { ProcessSandbox, sanitizeEnv } from '../security/ProcessSandbox.js';
import { platform } from 'node:os';

describe('sanitizeEnv', () => {
  it('strips API_KEY variants', () => {
    const env = {
      OPENAI_API_KEY: 'sk-1234',
      ANTHROPIC_API_KEY: 'sk-ant-5678',
      GOOGLE_API_KEY: 'ai-9012',
      DEEPSEEK_API_KEY: 'ds-3456',
      PATH: '/usr/bin',
      HOME: '/home/user',
    };
    const result = sanitizeEnv(env);
    expect(result.PATH).toBe('/usr/bin');
    expect(result.HOME).toBe('/home/user');
    expect(result.OPENAI_API_KEY).toBeUndefined();
    expect(result.ANTHROPIC_API_KEY).toBeUndefined();
    expect(result.GOOGLE_API_KEY).toBeUndefined();
    expect(result.DEEPSEEK_API_KEY).toBeUndefined();
  });

  it('strips TOKEN/SECRET/CREDENTIAL env vars', () => {
    const env = {
      GITHUB_TOKEN: 'ghp_xxxx',
      NPM_TOKEN: 'npm_yyyy',
      GH_TOKEN: 'ghp_zzzz',
      AWS_SECRET_ACCESS_KEY: 'wJalrXUtn',
      AZURE_CLIENT_SECRET: 'abc123',
      DB_PASSWORD: 'hunter2',
      PATH: '/usr/bin',
    };
    const result = sanitizeEnv(env);
    expect(result.PATH).toBe('/usr/bin');
    expect(result.GITHUB_TOKEN).toBeUndefined();
    expect(result.NPM_TOKEN).toBeUndefined();
    expect(result.GH_TOKEN).toBeUndefined();
    expect(result.AWS_SECRET_ACCESS_KEY).toBeUndefined();
    expect(result.AZURE_CLIENT_SECRET).toBeUndefined();
    expect(result.DB_PASSWORD).toBeUndefined();
  });

  it('strips ssh and dbus session variables', () => {
    const env = {
      SSH_AUTH_SOCK: '/tmp/ssh-xxx/agent.1234',
      SSH_AGENT_PID: '12345',
      DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus',
      HOME: '/home/user',
    };
    const result = sanitizeEnv(env);
    expect(result.HOME).toBe('/home/user');
    expect(result.SSH_AUTH_SOCK).toBeUndefined();
    expect(result.SSH_AGENT_PID).toBeUndefined();
    expect(result.DBUS_SESSION_BUS_ADDRESS).toBeUndefined();
  });

  it('strips cloud provider credentials', () => {
    const env = {
      AWS_ACCESS_KEY_ID: 'AKIA...',
      AWS_SECRET_ACCESS_KEY: 'wJalr...',
      GCLOUD_ACCESS_TOKEN: 'ya29...',
      AZURE_SUBSCRIPTION_KEY: 'sub-123',
      PATH: '/usr/bin',
    };
    const result = sanitizeEnv(env);
    expect(result.PATH).toBe('/usr/bin');
    expect(result.AWS_ACCESS_KEY_ID).toBeUndefined();
    expect(result.GCLOUD_ACCESS_TOKEN).toBeUndefined();
  });

  it('keeps safe env vars intact', () => {
    const env = {
      PATH: '/usr/bin:/usr/local/bin',
      HOME: '/home/user',
      USER: 'leung',
      LANG: 'en_US.UTF-8',
      TERM: 'xterm-256color',
      NODE_ENV: 'development',
      PWD: '/home/leung/Projects/nexus',
      SHELL: '/bin/zsh',
      DISPLAY: ':0',
      EDITOR: 'nvim',
      COLORTERM: 'truecolor',
    };
    const result = sanitizeEnv(env);
    for (const key of Object.keys(env)) {
      expect((result as Record<string, string | undefined>)[key]).toBe((env as Record<string, string | undefined>)[key]);
    }
  });

  it('handles empty env', () => {
    expect(Object.keys(sanitizeEnv({})).length).toBe(0);
  });

  it('handles undefined values', () => {
    const result = sanitizeEnv({ FOO: undefined, BAR: 'baz' });
    expect(result.FOO).toBeUndefined();
    expect(result.BAR).toBe('baz');
  });
});

describe('ProcessSandbox', () => {
  const sandbox = new ProcessSandbox();

  describe('bubblewrap command generation', () => {
    if (platform() !== 'linux') {
      it.skip('bubblewrap only available on Linux', () => {});
      return;
    }

    it('includes --unshare-all for full namespace isolation', () => {
      const cmd = sandbox.wrapCommand('ls', { allowNet: false });
      expect(cmd).toContain('--unshare-all');
    });

    it('disables network by default (--unshare-all includes net)', () => {
      const cmd = sandbox.wrapCommand('curl example.com', {});
      // --unshare-all includes network isolation
      expect(cmd).toContain('--unshare-all');
    });

    it('enables network when allowNet=true', () => {
      const cmd = sandbox.wrapCommand('curl https://npmjs.org', { allowNet: true });
      expect(cmd).toContain('--share-net');
    });

    it('mounts /usr as read-only', () => {
      const cmd = sandbox.wrapCommand('ls', {});
      expect(cmd).toContain('--ro-bind /usr /usr');
    });

    it('mounts /lib and /lib64 as read-only', () => {
      const cmd = sandbox.wrapCommand('ls', {});
      expect(cmd).toContain('--ro-bind /lib');
      expect(cmd).toContain('--ro-bind /lib64');
    });

    it('mounts project cwd as read-write', () => {
      const cmd = sandbox.wrapCommand('echo hello > test.txt', {});
      expect(cmd).toContain('--bind');
      expect(cmd).toContain(process.cwd());
    });

    it('creates fresh /tmp as tmpfs', () => {
      const cmd = sandbox.wrapCommand('touch /tmp/test', {});
      expect(cmd).toContain('--tmpfs /tmp');
    });

    it('provides /dev/null and /dev/zero (not full /dev)', () => {
      const cmd = sandbox.wrapCommand('cat /dev/null', {});
      expect(cmd).toContain('--dev-bind /dev/null');
      expect(cmd).toContain('--dev-bind /dev/zero');
    });

    it('does NOT expose /etc or /home', () => {
      const cmd = sandbox.wrapCommand('cat /etc/passwd', {});
      expect(cmd).not.toContain('--ro-bind /etc');
      expect(cmd).not.toContain('--ro-bind /home');
    });

    it('procs as /proc for basic process info', () => {
      const cmd = sandbox.wrapCommand('ps aux', {});
      expect(cmd).toContain('--proc /proc');
    });

    it('respects allowWrite extra directories', () => {
      const cmd = sandbox.wrapCommand('script.sh', { allowWrite: ['/data/output'] });
      expect(cmd).toContain('--bind /data/output /data/output');
    });

    it('respects seccomp profile when the path exists', () => {
      // seccomp profile path must exist on the filesystem for the flag to be added
      const cmd = sandbox.wrapCommand('ls', { seccompProfile: '/dev/null' });
      expect(cmd).toContain('--seccomp');
      expect(cmd).toContain('/dev/null');
    });

    it('uses bwrap executable with the command at the end', () => {
      const cmd = sandbox.wrapCommand('echo test', {});
      expect(cmd.startsWith('bwrap')).toBe(true);
      expect(cmd.endsWith('-- echo test')).toBe(true);
    });
  });

  describe('non-Linux platforms', () => {
    it('uses sandbox-exec on macOS', () => {
      const sb = new ProcessSandbox('darwin');
      const cmd = sb.wrapCommand('ls -la', {});
      // macOS uses sandbox-exec with a seatbelt profile, not direct command
      expect(cmd).toContain('sandbox-exec');
      expect(cmd).toContain('ls');
    });

    it('falls back to direct execution on Windows', () => {
      const sb = new ProcessSandbox('win32');
      const cmd = sb.wrapCommand('dir', {});
      expect(cmd).toBe('dir');
    });
  });
});
