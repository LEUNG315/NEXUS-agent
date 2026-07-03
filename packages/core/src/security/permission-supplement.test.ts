// CC parity supplement: permission edge cases from CC research
// acceptEdits mode, MCP tool pipeline, PascalCase/kebab-case consistency

import { describe, it, expect, beforeEach } from 'vitest';
import { ToolPermissionManager } from '../tools/ToolPermissionManager.js';

describe('ToolPermissionManager — CC supplements', () => {
  let tpm: ToolPermissionManager;

  beforeEach(() => { tpm = new ToolPermissionManager(); });

  describe('acceptEdits mode (6th CC permission mode)', () => {
    beforeEach(() => { tpm.setMode('acceptEdits'); });

    it('allows all file operations (read/write/edit/grep/glob)', () => {
      expect(tpm.checkPermission('file-read')).toBe('allow');
      expect(tpm.checkPermission('write')).toBe('allow');
      expect(tpm.checkPermission('edit')).toBe('allow');
      expect(tpm.checkPermission('multi-edit')).toBe('allow');
      expect(tpm.checkPermission('grep')).toBe('allow');
      expect(tpm.checkPermission('glob')).toBe('allow');
    });

    it('allows bash in acceptEdits mode (auto-execution)', () => {
      expect(tpm.checkPermission('bash')).toBe('allow');
      expect(tpm.checkPermission('Bash')).toBe('allow');
    });

    it('still asks-user for agent spawn', () => {
      expect(tpm.checkPermission('agent')).toBe('ask-user');
    });
  });

  describe('MCP tool permission pipeline', () => {
    it('MCP tools default to ask-user in default mode', () => {
      tpm.setMode('default');
      expect(tpm.checkPermission('mcp-call')).toBe('ask-user');
    });

    it('override works for MCP tool names', () => {
      tpm.setPermission('mcp-call', 'allow');
      expect(tpm.checkPermission('mcp-call')).toBe('allow');
    });

    it('plan mode denies MCP write-like tools', () => {
      tpm.setMode('plan');
      expect(tpm.checkPermission('mcp-call')).toBe('deny');
      // But read-only MCP resources are allowed
      expect(tpm.checkPermission('ListMcpResources')).toBe('allow');
    });

    it('strict mode asks-user for all MCP tools', () => {
      tpm.setMode('strict');
      expect(tpm.checkPermission('mcp-call')).toBe('ask-user');
      expect(tpm.checkPermission('ListMcpResources')).toBe('ask-user');
    });
  });

  describe('PascalCase/kebab-case consistency (dual naming)', () => {
    it('bash and Bash return same permission', () => {
      tpm.setMode('default');
      expect(tpm.checkPermission('bash')).toBe(tpm.checkPermission('Bash'));
      tpm.setMode('acceptEdits');
      expect(tpm.checkPermission('bash')).toBe(tpm.checkPermission('Bash'));
      tpm.setMode('plan');
      expect(tpm.checkPermission('bash')).toBe(tpm.checkPermission('Bash'));
    });

    it('Read matches file-read in plan mode (both read-only)', () => {
      tpm.setMode('plan');
      expect(tpm.checkPermission('file-read')).toBe('allow');
      expect(tpm.checkPermission('Read')).toBe('allow');
      expect(tpm.checkPermission('Grep')).toBe('allow');
      expect(tpm.checkPermission('Glob')).toBe('allow');
      expect(tpm.checkPermission('LS')).toBe('allow');
    });

    it('Write is denied in plan mode (PascalCase write)', () => {
      tpm.setMode('plan');
      expect(tpm.checkPermission('Write')).toBe('deny');
      expect(tpm.checkPermission('Edit')).toBe('deny');
    });
  });
});
