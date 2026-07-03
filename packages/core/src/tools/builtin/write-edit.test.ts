import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock fs/promises used by write and edit tools
vi.mock('node:fs/promises', () => ({
  writeFile: vi.fn(),
  mkdir: vi.fn(),
  readFile: vi.fn(),
}));

// Mock fs sync used by write tool (existsSync)
vi.mock('node:fs', () => ({
  existsSync: vi.fn(),
  statSync: vi.fn(() => ({ mtimeMs: 1000 })),
}));

// Mock ReadCache — default to "file was already read"
vi.mock('../../engine/ReadCache.js', () => ({
  markFileRead: vi.fn(),
  wasFileRead: vi.fn(() => true),
  getReadMtime: vi.fn(() => 1000),
  clearReadCache: vi.fn(),
}));

// Mock CheckpointManager
vi.mock('../CheckpointManager.js', () => ({
  getCheckpointManager: vi.fn(() => ({
    save: vi.fn().mockReturnValue('checkpoint-1'),
    undoById: vi.fn(),
  })),
}));

import { writeFile, mkdir, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { writeTool } from './write.js';
import { editTool } from './edit.js';
import { multiEditTool } from './multi-edit.js';

describe('writeTool', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // --- Happy path ---

  it('creates a new file with content', async () => {
    vi.mocked(existsSync).mockReturnValue(false);

    const result = await writeTool.handler({
      path: 'new-file.txt',
      content: 'Hello, World!',
    });

    expect(result.error).toBeUndefined();
    expect(mkdir).toHaveBeenCalled();
    expect(writeFile).toHaveBeenCalledWith(
      expect.stringContaining('new-file.txt'),
      'Hello, World!',
      'utf-8',
    );
    const output = JSON.parse(result.output);
    expect(output.message).toContain('File written successfully');
    expect(output.size).toBe(13);
  });

  it('overwrites an existing file (checkpoint is saved)', async () => {
    vi.mocked(existsSync).mockReturnValue(true);

    const result = await writeTool.handler({
      path: 'existing.txt',
      content: 'replaced content',
    });

    expect(result.error).toBeUndefined();
    const output = JSON.parse(result.output);
    expect(output.message).toContain('File written successfully');
  });

  it('creates parent directories automatically', async () => {
    vi.mocked(existsSync).mockReturnValue(false);

    await writeTool.handler({
      path: 'deep/nested/dir/file.txt',
      content: 'deep content',
    });

    expect(mkdir).toHaveBeenCalledWith(
      expect.stringContaining('deep/nested/dir'),
      { recursive: true },
    );
  });

  // --- Error paths ---

  it('returns an error when path is missing', async () => {
    const result = await writeTool.handler({ path: '', content: 'test' });

    expect(result.output).toBe('');
    expect(result.error).toBe('Missing required argument: path');
  });

  it('returns an error when path is undefined', async () => {
    const result = await writeTool.handler({ content: 'test' });

    expect(result.output).toBe('');
    expect(result.error).toBe('Missing required argument: path');
  });

  it('handles empty content gracefully', async () => {
    vi.mocked(existsSync).mockReturnValue(false);

    const result = await writeTool.handler({
      path: 'empty-content.txt',
      content: '',
    });

    expect(result.error).toBeUndefined();
    const output = JSON.parse(result.output);
    expect(output.size).toBe(0);
  });

  it('returns an error when writeFile fails', async () => {
    vi.mocked(existsSync).mockReturnValue(false);
    vi.mocked(writeFile).mockRejectedValue(new Error('ENOSPC: no space left on device'));

    const result = await writeTool.handler({
      path: 'out-of-space.txt',
      content: 'data',
    });

    expect(result.output).toBe('');
    expect(result.error).toContain('Failed to write file');
    expect(result.error).toContain('ENOSPC');
  });
});

describe('editTool', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // --- Happy path ---

  it('replaces a unique string in a file', async () => {
    vi.mocked(readFile).mockResolvedValue('const x = 1;\nconst y = 2;');
    vi.mocked(writeFile).mockResolvedValue(undefined);

    const result = await editTool.handler({
      path: 'src/app.ts',
      old_string: 'const x = 1;',
      new_string: 'const x = 42;',
    });

    expect(result.error).toBeUndefined();
    const output = JSON.parse(result.output);
    expect(output.replacements).toBe(1);
    expect(output.message).toContain('1 replacement');
    expect(writeFile).toHaveBeenCalledWith(
      expect.stringContaining('src/app.ts'),
      'const x = 42;\nconst y = 2;',
      'utf-8',
    );
  });

  it('supports replace_all: true for multiple occurrences', async () => {
    vi.mocked(readFile).mockResolvedValue('foo bar foo baz foo');

    const result = await editTool.handler({
      path: 'file.txt',
      old_string: 'foo',
      new_string: 'qux',
      replace_all: true,
    });

    expect(result.error).toBeUndefined();
    const output = JSON.parse(result.output);
    expect(output.replacements).toBe(3);
    expect(output.message).toContain('3 replacements');
    expect(writeFile).toHaveBeenCalledWith(
      expect.any(String),
      'qux bar qux baz qux',
      'utf-8',
    );
  });

  // --- Error paths ---

  it('fails when old_string is not found', async () => {
    vi.mocked(readFile).mockResolvedValue('line one\nline two');

    const result = await editTool.handler({
      path: 'file.txt',
      old_string: 'nonexistent text',
      new_string: 'replacement',
    });

    expect(result.output).toBe('');
    expect(result.error).toContain('old_string not found in file');
  });

  it('fails when old_string appears multiple times without replace_all', async () => {
    vi.mocked(readFile).mockResolvedValue('dup dup dup');

    const result = await editTool.handler({
      path: 'file.txt',
      old_string: 'dup',
      new_string: 'unique',
    });

    expect(result.output).toBe('');
    expect(result.error).toContain('appears 3 times');
    expect(result.error).toContain('replace_all');
  });

  it('returns an error when path is missing', async () => {
    const result = await editTool.handler({
      path: '',
      old_string: 'x',
      new_string: 'y',
    });

    expect(result.output).toBe('');
    expect(result.error).toBe('Missing required argument: path');
  });

  it('returns an error when old_string is missing', async () => {
    const result = await editTool.handler({
      path: 'file.txt',
      old_string: '',
      new_string: 'y',
    });

    expect(result.output).toBe('');
    expect(result.error).toBe('Missing required argument: old_string');
  });

  it('returns an error when the file cannot be read', async () => {
    vi.mocked(readFile).mockRejectedValue(new Error('ENOENT: no such file'));

    const result = await editTool.handler({
      path: 'missing.txt',
      old_string: 'x',
      new_string: 'y',
    });

    expect(result.output).toBe('');
    expect(result.error).toContain('Failed to read file');
  });

  it('returns an error when writeFile fails', async () => {
    vi.mocked(readFile).mockResolvedValue('original content');
    vi.mocked(writeFile).mockRejectedValue(new Error('EROFS: read-only file system'));

    const result = await editTool.handler({
      path: 'readonly.txt',
      old_string: 'original',
      new_string: 'modified',
    });

    expect(result.output).toBe('');
    expect(result.error).toContain('Failed to write file');
  });

  it('generates a diff in the output', async () => {
    vi.mocked(readFile).mockResolvedValue('line1\nline2\nline3');
    vi.mocked(writeFile).mockResolvedValue(undefined);

    const result = await editTool.handler({
      path: 'file.txt',
      old_string: 'line2',
      new_string: 'line2-modified',
    });

    expect(result.error).toBeUndefined();
    const output = JSON.parse(result.output);
    expect(output.diff).toBeTruthy();
    expect(output.diff).toContain('--- a/');
    expect(output.diff).toContain('+++ b/');
  });
});

describe('multiEditTool', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // --- Happy path ---

  it('applies multiple edits atomically', async () => {
    vi.mocked(readFile)
      .mockResolvedValueOnce('file1 content with foo')
      .mockResolvedValueOnce('file2 content with bar');
    vi.mocked(writeFile).mockResolvedValue(undefined);

    const result = await multiEditTool.handler({
      edits: [
        { file_path: 'file1.txt', old_string: 'foo', new_string: 'replaced' },
        { file_path: 'file2.txt', old_string: 'bar', new_string: 'replaced' },
      ],
    });

    expect(result.error).toBeUndefined();
    const output = JSON.parse(result.output);
    expect(output.success).toBe(true);
    expect(output.filesEdited).toBe(2);
    expect(output.totalReplacements).toBe(2);
  });

  it('supports replace_all in individual edits', async () => {
    vi.mocked(readFile).mockResolvedValue('a a a');
    vi.mocked(writeFile).mockResolvedValue(undefined);

    const result = await multiEditTool.handler({
      edits: [
        { file_path: 'file.txt', old_string: 'a', new_string: 'b', replace_all: true },
      ],
    });

    expect(result.error).toBeUndefined();
    const output = JSON.parse(result.output);
    expect(output.totalReplacements).toBe(3);
  });

  // --- Error paths ---

  it('fails when edits array is empty', async () => {
    const result = await multiEditTool.handler({ edits: [] });

    expect(result.output).toBe('');
    expect(result.error).toContain('non-empty array');
  });

  it('fails when edits is not an array', async () => {
    const result = await multiEditTool.handler({ edits: 'not-an-array' as unknown as [] });

    expect(result.output).toBe('');
    expect(result.error).toContain('non-empty array');
  });

  it('fails when edits exceed the maximum of 20', async () => {
    const tooMany = Array.from({ length: 21 }, (_, i) => ({
      file_path: `file${i}.txt`,
      old_string: `old${i}`,
      new_string: `new${i}`,
    }));

    const result = await multiEditTool.handler({ edits: tooMany });

    expect(result.output).toBe('');
    expect(result.error).toContain('Too many edits');
    expect(result.error).toContain('20');
  });

  it('fails when an edit is missing required fields', async () => {
    const result = await multiEditTool.handler({
      edits: [{ file_path: 'f.txt' } as unknown as Record<string, unknown>],
    });

    expect(result.output).toBe('');
    expect(result.error).toContain('Each edit must have');
  });

  it('rolls back all changes when one edit fails with non-unique string', async () => {
    vi.mocked(readFile)
      .mockResolvedValueOnce('dup dup dup') // first file - 3 occurrences
      .mockResolvedValueOnce('single'); // second file

    const result = await multiEditTool.handler({
      edits: [
        { file_path: 'file1.txt', old_string: 'dup', new_string: 'replaced' },
        { file_path: 'file2.txt', old_string: 'single', new_string: 'done' },
      ],
    });

    expect(result.error).toContain('Batch edit failed');
    expect(result.error).toContain('All changes rolled back');
  });

  it('rolls back all changes when an old_string is not found', async () => {
    vi.mocked(readFile)
      .mockResolvedValueOnce('good content')
      .mockResolvedValueOnce('other content');

    const result = await multiEditTool.handler({
      edits: [
        { file_path: 'file1.txt', old_string: 'good', new_string: 'better' },
        { file_path: 'file2.txt', old_string: 'nonexistent', new_string: 'nope' },
      ],
    });

    expect(result.error).toContain('Batch edit failed');
    expect(result.error).toContain('All changes rolled back');
  });
});
