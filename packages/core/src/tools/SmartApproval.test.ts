import { describe, it, expect, vi, beforeEach } from 'vitest';
import { promises as fs } from 'node:fs';

vi.mock('node:fs', () => ({
  promises: {
    mkdir: vi.fn(),
    writeFile: vi.fn(),
    readFile: vi.fn(),
  },
}));

import { SmartApproval } from './SmartApproval.js';

describe('SmartApproval', () => {
  let sa: SmartApproval;

  beforeEach(() => {
    vi.clearAllMocks();
    sa = new SmartApproval();
  });

  // ── Learned decisions ──────────────────────────────────────────

  describe('learn and recall', () => {
    it('recalls a previously learned allow decision', () => {
      sa.learn('bash', { command: 'npm run test' }, 'allow');
      expect(sa.check('bash', { command: 'npm run test' })).toBe('allow');
    });

    it('recalls a previously learned deny decision', () => {
      sa.learn('bash', { command: 'rm -rf node_modules' }, 'deny');
      expect(sa.check('bash', { command: 'rm -rf node_modules' })).toBe('deny');
    });

    it('pattern-matches bash commands to base command', () => {
      sa.learn('bash', { command: 'npm run test' }, 'allow');
      // Same base command "npm" — should match
      expect(sa.check('bash', { command: 'npm run build' })).toBe('allow');
      expect(sa.check('bash', { command: 'npm install' })).toBe('allow');
    });

    it('does not match different base commands', () => {
      sa.learn('bash', { command: 'npm run test' }, 'allow');
      // Different base command — no learned decision
      expect(sa.check('bash', { command: 'git status' })).toBe('ask-user');
    });

    it('pattern-matches write/edit by parent directory', () => {
      sa.learn('write', { file_path: '/project/src/app/file.ts' }, 'allow');
      // Same directory
      expect(sa.check('write', { file_path: '/project/src/app/other.ts' })).toBe('allow');
      // Different directory
      expect(sa.check('write', { file_path: '/project/tests/file.test.ts' })).toBe('ask-user');
    });

    it('pattern-matches edit by parent directory', () => {
      sa.learn('edit', { file_path: '/project/src/lib/utils.ts' }, 'allow');
      expect(sa.check('edit', { file_path: '/project/src/lib/helpers.ts' })).toBe('allow');
      expect(sa.check('edit', { file_path: '/project/README.md' })).toBe('ask-user');
    });

    it('matches non-bash/write/edit tools by tool name', () => {
      sa.learn('agent', {}, 'allow');
      expect(sa.check('agent', {})).toBe('allow');
      expect(sa.check('agent', { type: 'explore' })).toBe('allow'); // still same tool
    });

    it('learn overrides previous decision for same key', () => {
      sa.learn('bash', { command: 'npm test' }, 'allow');
      expect(sa.check('bash', { command: 'npm test' })).toBe('allow');

      sa.learn('bash', { command: 'npm test' }, 'deny');
      expect(sa.check('bash', { command: 'npm test' })).toBe('deny');
    });
  });

  // ── Safe commands auto-allowed ─────────────────────────────────

  describe('safe command auto-allow', () => {
    it('auto-allows safe bash commands', () => {
      expect(sa.check('bash', { command: 'ls' })).toBe('allow');
      expect(sa.check('bash', { command: 'cat file.txt' })).toBe('allow');
      expect(sa.check('bash', { command: 'pwd' })).toBe('allow');
      expect(sa.check('bash', { command: 'echo hello' })).toBe('allow');
      expect(sa.check('bash', { command: 'date' })).toBe('allow');
      expect(sa.check('bash', { command: 'whoami' })).toBe('allow');
      expect(sa.check('bash', { command: 'find . -name "*.ts"' })).toBe('allow');
      expect(sa.check('bash', { command: 'grep -r pattern .' })).toBe('allow');
    });
  });

  // ── Dangerous commands require approval ────────────────────────

  describe('dangerous command handling', () => {
    it('asks user for dangerous commands', () => {
      expect(sa.check('bash', { command: 'rm -rf node_modules' })).toBe('ask-user');
      expect(sa.check('bash', { command: 'sudo reboot' })).toBe('ask-user');
      expect(sa.check('bash', { command: 'chmod 777 script.sh' })).toBe('ask-user');
    });

    it('asks user for potentially dangerous patterns', () => {
      expect(sa.check('bash', { command: 'dd if=/dev/zero of=file' })).toBe('ask-user');
      expect(sa.check('bash', { command: 'mkfs.ext4 /dev/sdb' })).toBe('ask-user');
    });

    it('still asks for dangerous commands even if a safe base command was learned', () => {
      // Learn that 'ls' is safe
      sa.learn('bash', { command: 'ls' }, 'allow');
      // But 'sudo rm' should still be ask-user
      expect(sa.check('bash', { command: 'sudo rm -rf /' })).toBe('ask-user');
    });
  });

  // ── Unknown commands default to ask ────────────────────────────

  describe('unknown commands', () => {
    it('asks user for unknown bash commands', () => {
      expect(sa.check('bash', { command: 'docker compose up' })).toBe('ask-user');
    });

    it('asks user for non-bash tools without learned decisions', () => {
      expect(sa.check('agent', { type: 'executor' })).toBe('ask-user');
      expect(sa.check('Write', { file_path: '/test.ts' })).toBe('ask-user');
    });
  });

  // ── File save/load ─────────────────────────────────────────────

  describe('save and load', () => {
    it('saves learned decisions to a JSON file', async () => {
      sa.learn('bash', { command: 'npm test' }, 'allow');
      sa.learn('write', { file_path: '/src/app.ts' }, 'deny');

      await sa.save('/tmp/smart-approval.json');

      expect(fs.mkdir).toHaveBeenCalledWith('/tmp', { recursive: true });
      expect(fs.writeFile).toHaveBeenCalledWith(
        '/tmp/smart-approval.json',
        expect.stringContaining('bash:npm'),
        'utf-8',
      );
    });

    it('loads decisions from a JSON file', async () => {
      vi.mocked(fs.readFile).mockResolvedValue(JSON.stringify([
        ['bash:npm', 'allow'],
        ['write:/project/src', 'deny'],
      ]));

      await sa.load('/tmp/smart-approval.json');

      expect(sa.check('bash', { command: 'npm install' })).toBe('allow');
      expect(sa.check('write', { file_path: '/project/src/file.ts' })).toBe('deny');
    });

    it('load handles missing file gracefully', async () => {
      const err = new Error('ENOENT: no such file') as NodeJS.ErrnoException;
      err.code = 'ENOENT';
      vi.mocked(fs.readFile).mockRejectedValue(err);

      await expect(sa.load('/tmp/nonexistent.json')).resolves.not.toThrow();
      // Should remain empty
      expect(sa.check('bash', { command: 'npm test' })).toBe('ask-user');
    });

    it('load handles non-ENOENT errors by throwing', async () => {
      const err = new Error('Permission denied') as NodeJS.ErrnoException;
      err.code = 'EACCES';
      vi.mocked(fs.readFile).mockRejectedValue(err);

      await expect(sa.load('/tmp/forbidden.json')).rejects.toThrow('Permission denied');
    });

    it('load skips invalid entries', async () => {
      vi.mocked(fs.readFile).mockResolvedValue(JSON.stringify([
        ['bash:npm', 'allow'],
        ['bad:entry', 'invalid-decision'],
        ['write:/src', 'deny'],
      ]));

      await sa.load('/tmp/smart-approval.json');

      expect(sa.check('bash', { command: 'npm test' })).toBe('allow');
      expect(sa.check('write', { file_path: '/src/file.ts' })).toBe('deny');
      // Invalid entry should be skipped
    });

    it('load handles non-array JSON', async () => {
      vi.mocked(fs.readFile).mockResolvedValue(JSON.stringify({ key: 'bash:npm', value: 'allow' }));

      await sa.load('/tmp/smart-approval.json');
      // Should not crash, but no entries loaded
      expect(sa.check('bash', { command: 'npm test' })).toBe('ask-user');
    });

    it('round-trips save and load', async () => {
      sa.learn('bash', { command: 'npm test' }, 'allow');
      sa.learn('edit', { file_path: '/src/utils.ts' }, 'deny');

      // Capture what save writes
      let savedData = '';
      vi.mocked(fs.writeFile).mockImplementation(async (_path, data) => {
        savedData = data as string;
      });

      await sa.save('/tmp/roundtrip.json');

      // Create a new instance and load
      const sa2 = new SmartApproval();
      vi.mocked(fs.readFile).mockResolvedValue(savedData);
      await sa2.load('/tmp/roundtrip.json');

      expect(sa2.check('bash', { command: 'npm run build' })).toBe('allow');
      expect(sa2.check('edit', { file_path: '/src/utils.ts' })).toBe('deny');
    });
  });

  // ── Session persistence ────────────────────────────────────────

  describe('session persistence', () => {
    it('remembers decisions across multiple checks', () => {
      // No learned decision yet
      expect(sa.check('bash', { command: 'npm test' })).toBe('ask-user');

      // Learn and verify
      sa.learn('bash', { command: 'npm test' }, 'allow');
      expect(sa.check('bash', { command: 'npm test' })).toBe('allow');
      expect(sa.check('bash', { command: 'npm run lint' })).toBe('allow');
      expect(sa.check('bash', { command: 'npm install' })).toBe('allow');

      // Still remember after unrelated checks
      expect(sa.check('write', { file_path: '/tmp/file.ts' })).toBe('ask-user');
      expect(sa.check('bash', { command: 'npm test' })).toBe('allow');
    });

    it('handles empty command gracefully', () => {
      expect(sa.check('bash', { command: '' })).toBe('ask-user');
    });

    it('handles missing args gracefully', () => {
      expect(sa.check('bash', {} as Record<string, unknown>)).toBe('ask-user');
    });
  });
});
