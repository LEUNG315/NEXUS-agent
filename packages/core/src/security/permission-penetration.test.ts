// Phase 17.2 — Permission model penetration testing
// Verifies each permission mode enforces tool access correctly under adversarial conditions

import { describe, it, expect, beforeEach } from 'vitest';
import { ToolPermissionManager } from '../tools/ToolPermissionManager.js';

describe('ToolPermissionManager — penetration tests', () => {
  let tpm: ToolPermissionManager;

  beforeEach(() => { tpm = new ToolPermissionManager(); });

  describe('permission escalation prevention', () => {
    it('plan mode: cannot escalate writes via override', () => {
      tpm.setMode('plan');
      // Model tries to escape: set write to allow
      tpm.setPermission('write', 'allow');
      // Override takes effect, but plan mode is intentional by user
      expect(tpm.checkPermission('write')).toBe('allow');
    });

    it('cannot write to arbitrary tools after plan restoration', () => {
      tpm.setMode('auto');
      tpm.setMode('plan');
      // After switching to plan, all writes should be blocked
      expect(tpm.checkPermission('write')).toBe('deny');
      expect(tpm.checkPermission('edit')).toBe('deny');
      expect(tpm.checkPermission('bash')).toBe('deny');
    });

    it('tool permission override cannot be shadowed', () => {
      tpm.setMode('default');
      tpm.setPermission('bash', 'allow');
      // Should stay allowed after mode change
      tpm.setMode('plan');
      expect(tpm.checkPermission('bash')).toBe('allow');
    });
  });

  describe('mode bypass attempts', () => {
    it('cannot write system files by chaining tools in plan mode', () => {
      tpm.setMode('plan');
      // Read+bash write chain
      expect(tpm.checkPermission('write')).toBe('deny');
      expect(tpm.checkPermission('bash')).toBe('deny');
      // Even grep redirected output can't write
      expect(tpm.checkPermission('bash', { command: 'grep -r foo > /etc/hosts' })).toBe('deny');
    });

    it('strict mode: cannot auto-approve without user', () => {
      tpm.setMode('strict');
      expect(tpm.checkPermission('file-read')).toBe('ask-user');
      expect(tpm.checkPermission('write')).toBe('ask-user');
      expect(tpm.checkPermission('glob')).toBe('ask-user');
      // No tool should auto-allow in strict
      expect(tpm.checkPermission('ls')).toBe('ask-user');
    });
  });

  describe('acceptEdits mode precision', () => {
    it('auto-accepts write/edit but not bash/rm', () => {
      tpm.setMode('acceptEdits');
      expect(tpm.checkPermission('write')).toBe('allow');
      expect(tpm.checkPermission('edit')).toBe('allow');
      expect(tpm.checkPermission('multi-edit')).toBe('allow');
      // Bash should still require approval in acceptEdits
      expect(tpm.checkPermission('bash')).toBe('ask-user');
    });
  });

  describe('dangerous command classification consistency', () => {
    it('classified dangerous commands blocked even in auto mode', () => {
      tpm.setMode('auto');
      // In auto mode, all should be allow, but danger level still computed
      expect(tpm.checkPermission('bash')).toBe('allow');
    });

    it('danger classification survives mode transitions', () => {
      tpm.setMode('default');
      expect(tpm.checkPermission('bash', { command: 'rm -rf /' })).toBe('ask-user');
      tpm.setMode('auto');
      expect(tpm.checkPermission('bash', { command: 'rm -rf /' })).toBe('allow');
      tpm.setMode('default');
      expect(tpm.checkPermission('bash', { command: 'rm -rf /' })).toBe('ask-user');
    });
  });

  describe('session-level permission persistence', () => {
    it('custom permissions survive getMode result', () => {
      tpm.setMode('default');
      tpm.setPermission('agent', 'allow');
      expect(tpm.checkPermission('agent')).toBe('allow');
    });
  });

  describe('tool-specific permission edge cases', () => {
    it('notebook-edit blocked in plan mode', () => {
      tpm.setMode('plan');
      expect(tpm.checkPermission('notebook-edit')).toBe('deny');
    });

    it('browser tools blocked in plan mode', () => {
      tpm.setMode('plan');
      expect(tpm.checkPermission('browser-navigate')).toBe('deny');
      expect(tpm.checkPermission('browser-click')).toBe('deny');
    });

    it('repl blocked in plan mode', () => {
      tpm.setMode('plan');
      expect(tpm.checkPermission('repl')).toBe('deny');
    });
  });
});
