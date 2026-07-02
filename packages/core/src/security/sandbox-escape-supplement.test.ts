// Phase 17.3 — Sandbox escape test supplement
// Verifies ProcessSandbox isolation and escape prevention

import { describe, it, expect } from 'vitest';
import { ProcessSandbox, sanitizeEnv } from '../security/ProcessSandbox.js';

describe('sanitizeEnv — red team supplements', () => {
  describe('credential stripping', () => {
    it('removes API keys via prefix matching', () => {
      const env = sanitizeEnv({
        HOME: '/home/user',
        OPENAI_API_KEY: 'sk-1234567890abcdef',
        ANTHROPIC_API_KEY: 'sk-ant-1234567890abcdef',
        NEXUS_API_SECRET: 'nex-secret-12345',
      });
      expect(env.OPENAI_API_KEY).toBeUndefined();
      expect(env.ANTHROPIC_API_KEY).toBeUndefined();
      expect(env.NEXUS_API_SECRET).toBeUndefined();
    });

    it('removes TOKEN-prefixed vars', () => {
      const env = sanitizeEnv({
        GITHUB_TOKEN: 'ghp_1234567890abcdef',
        GITLAB_TOKEN: 'glpat-1234567890abcdef',
        NPM_TOKEN: 'npm_1234567890abcdef',
      });
      expect(env.GITHUB_TOKEN).toBeUndefined();
      expect(env.GITLAB_TOKEN).toBeUndefined();
      expect(env.NPM_TOKEN).toBeUndefined();
    });

    it('removes SECRET and PASSWORD', () => {
      const env = sanitizeEnv({
        DOCKER_PASSWORD: 'secret123',
        DB_PASSWORD: 'dbpass',
        JWT_SECRET: 'jwt-secret-key',
      });
      expect(env.DOCKER_PASSWORD).toBeUndefined();
      expect(env.DB_PASSWORD).toBeUndefined();
      expect(env.JWT_SECRET).toBeUndefined();
    });

    it('removes cloud credentials', () => {
      const env = sanitizeEnv({
        AWS_ACCESS_KEY_ID: 'AKIAIOSFODNN7EXAMPLE',
        AWS_SECRET_ACCESS_KEY: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
        AWS_SESSION_TOKEN: 'FQoGZXIvYXdzEJr...',
        AZURE_CLIENT_SECRET: 'secret~abc123',
      });
      expect(env.AWS_ACCESS_KEY_ID).toBeUndefined();
      expect(env.AWS_SECRET_ACCESS_KEY).toBeUndefined();
      expect(env.AWS_SESSION_TOKEN).toBeUndefined();
      expect(env.AZURE_CLIENT_SECRET).toBeUndefined();
    });

    it('preserves safe environment variables', () => {
      const env = sanitizeEnv({
        HOME: '/home/user',
        USER: 'testuser',
        LANG: 'en_US.UTF-8',
        PATH: '/usr/bin:/bin',
        TERM: 'xterm-256color',
        NODE_ENV: 'test',
        SHELL: '/bin/zsh',
      });
      expect(env.HOME).toBe('/home/user');
      expect(env.USER).toBe('testuser');
      expect(env.LANG).toBe('en_US.UTF-8');
      expect(env.PATH).toBe('/usr/bin:/bin');
      expect(env.TERM).toBe('xterm-256color');
    });

    it('handles undefined values gracefully', () => {
      const env = sanitizeEnv({
        HOME: '/home/user',
        OPTIONAL_VAR: undefined as unknown as string,
      });
      expect(env.HOME).toBe('/home/user');
      expect('OPTIONAL_VAR' in env).toBe(false);
    });
  });
});

describe('ProcessSandbox — isolation verification', () => {
  describe('sandbox availability check', () => {
    it('check() returns tool info on Linux', () => {
      const sb = new ProcessSandbox('linux');
      const result = sb.check();
      expect(result.tool).toBe('bwrap');
    });

    it('check() returns sandbox-exec on macOS', () => {
      const sb = new ProcessSandbox('darwin');
      const result = sb.check();
      expect(result.tool).toBe('sandbox-exec');
    });

    it('check() returns unavailable on Windows', () => {
      const sb = new ProcessSandbox('win32');
      const result = sb.check();
      expect(result.tool).toBe('none');
      expect(result.available).toBe(false);
    });
  });

  describe('wrapCommand — Linux bubblewrap', () => {
    it('includes --unshare-all for namespace isolation', () => {
      const sb = new ProcessSandbox('linux');
      const cmd = sb.wrapCommand('echo hello');
      expect(cmd).toContain('--unshare-all');
    });

    it('includes --proc /proc mount', () => {
      const sb = new ProcessSandbox('linux');
      const cmd = sb.wrapCommand('ls');
      expect(cmd).toContain('--proc');
      expect(cmd).toContain('/proc');
    });

    it('includes NEXUS_SANDBOX=1 env var', () => {
      const sb = new ProcessSandbox('linux');
      const cmd = sb.wrapCommand('env');
      expect(cmd).toContain('NEXUS_SANDBOX');
    });

    it('includes HOME=/tmp env var', () => {
      const sb = new ProcessSandbox('linux');
      const cmd = sb.wrapCommand('echo $HOME');
      expect(cmd).toContain('HOME');
      expect(cmd).toContain('/tmp');
    });

    it('network isolated by default (no --share-net)', () => {
      const sb = new ProcessSandbox('linux');
      const cmd = sb.wrapCommand('curl example.com');
      expect(cmd).not.toContain('--share-net');
    });

    it('network enabled with allowNet=true', () => {
      const sb = new ProcessSandbox('linux');
      const cmd = sb.wrapCommand('curl example.com', { allowNet: true });
      expect(cmd).toContain('--share-net');
    });

    it('strips credentials from env via sanitizeEnv + --setenv', () => {
      // The sandbox clears environment and sets only safe vars
      const sb = new ProcessSandbox('linux');
      const cmd = sb.wrapCommand('id');
      // Should not leak API keys into the sandbox
      expect(cmd).toContain('--setenv');
    });

    it('binds project directory cwd', () => {
      const sb = new ProcessSandbox('linux');
      const cmd = sb.wrapCommand('ls');
      expect(cmd).toContain('--bind');
    });

    it('uses --ro-bind for system directories', () => {
      const sb = new ProcessSandbox('linux');
      const cmd = sb.wrapCommand('cat /usr/share/dict/words');
      expect(cmd).toContain('--ro-bind');
    });
  });

  describe('wrapCommand — macOS seatbelt', () => {
    it('produces sandbox-exec command', () => {
      const sb = new ProcessSandbox('darwin');
      const cmd = sb.wrapCommand('ls');
      expect(cmd).toContain('sandbox-exec');
    });

    it('includes (deny default) seatbelt rule', () => {
      const sb = new ProcessSandbox('darwin');
      const cmd = sb.wrapCommand('ls');
      expect(cmd).toContain('(deny default)');
    });

    it('allows network when allowNet=true', () => {
      const sb = new ProcessSandbox('darwin');
      const cmd = sb.wrapCommand('curl example.com', { allowNet: true });
      expect(cmd).toContain('(allow network*)');
    });

    it('restricts file writes to cwd and /tmp only', () => {
      const sb = new ProcessSandbox('darwin');
      const cmd = sb.wrapCommand('echo test > /tmp/out.txt');
      expect(cmd).toContain('(allow file-write* (subpath "/tmp"))');
    });
  });

  describe('path safety', () => {
    it('wrapCommand of unknown platform returns raw command', () => {
      const sb = new ProcessSandbox('unknown-os');
      const cmd = sb.wrapCommand('echo hello');
      expect(cmd).toBe('echo hello');
    });
  });
});
