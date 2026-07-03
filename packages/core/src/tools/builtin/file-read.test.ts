import { describe, it, expect, vi, beforeEach } from 'vitest';
import { resolve } from 'node:path';

// Must come before importing the module-under-test
vi.mock('node:fs', () => ({
  readFileSync: vi.fn(),
  existsSync: vi.fn(),
  statSync: vi.fn(),
}));

import { readFileSync, existsSync, statSync } from 'node:fs';
import { fileReadTool } from './file-read.js';

function mockStat(isFile: boolean, size: number): ReturnType<typeof statSync> {
  return {
    isFile: () => isFile,
    isDirectory: () => !isFile,
    isSymbolicLink: () => false,
    isFIFO: () => false,
    isSocket: () => false,
    isBlockDevice: () => false,
    isCharacterDevice: () => false,
    size,
    blksize: 4096,
    blocks: Math.ceil(size / 512),
    atime: new Date(),
    mtime: new Date(),
    ctime: new Date(),
    birthtime: new Date(),
    atimeMs: Date.now(),
    mtimeMs: Date.now(),
    ctimeMs: Date.now(),
    birthtimeMs: Date.now(),
    dev: 0,
    ino: 0,
    mode: 0o644,
    nlink: 1,
    uid: 1000,
    gid: 1000,
    rdev: 0,
  } as unknown as ReturnType<typeof statSync>;
}

describe('fileReadTool', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // --- Happy path ---

  it('reads a file and returns its content', async () => {
    vi.mocked(existsSync).mockReturnValue(true);
    vi.mocked(statSync).mockReturnValue(mockStat(true, 100));
    vi.mocked(readFileSync).mockReturnValue('hello world');

    const result = await fileReadTool.handler({ path: 'workspace/readme.txt' });

    expect(result.error).toBeUndefined();
    expect(result.output).toBe('hello world');
  });

  it('handles relative paths by resolving them within the workspace directory', async () => {
    vi.mocked(existsSync).mockReturnValue(true);
    vi.mocked(statSync).mockReturnValue(mockStat(true, 50));
    vi.mocked(readFileSync).mockReturnValue('relative file content');

    const result = await fileReadTool.handler({ path: 'docs/guide.md' });

    expect(result.error).toBeUndefined();
    expect(result.output).toBe('relative file content');
  });

  it('accepts absolute paths within the workspace', async () => {
    vi.mocked(existsSync).mockReturnValue(true);
    vi.mocked(statSync).mockReturnValue(mockStat(true, 200));
    vi.mocked(readFileSync).mockReturnValue('absolute path content');

    const workspaceAbsPath = resolve(process.cwd(), 'workspace', 'src', 'index.ts');
    const result = await fileReadTool.handler({ path: workspaceAbsPath });

    expect(result.error).toBeUndefined();
    expect(result.output).toBe('absolute path content');
  });

  it('returns content for files with empty content', async () => {
    vi.mocked(existsSync).mockReturnValue(true);
    vi.mocked(statSync).mockReturnValue(mockStat(true, 0));
    vi.mocked(readFileSync).mockReturnValue('');

    const result = await fileReadTool.handler({ path: 'empty.txt' });

    expect(result.error).toBeUndefined();
    expect(result.output).toBe('');
  });

  // --- Error paths ---

  it('returns an error when path is missing', async () => {
    const result = await fileReadTool.handler({ path: '' });

    expect(result.output).toBe('');
    expect(result.error).toBe('Missing required argument: path');
  });

  it('returns an error when path is undefined', async () => {
    const result = await fileReadTool.handler({});

    expect(result.output).toBe('');
    expect(result.error).toBe('Missing required argument: path');
  });

  it('returns an error when file does not exist', async () => {
    vi.mocked(existsSync).mockReturnValue(false);

    const result = await fileReadTool.handler({ path: 'nonexistent.txt' });

    expect(result.output).toBe('');
    expect(result.error).toContain('File not found');
  });

  it('returns an error when path is outside the workspace', async () => {
    // Make existsSync return false for all paths — the remapping
    // algorithm tries progressively deeper relative subpaths and
    // stops when none exist. This ensures /etc/passwd is not
    // accidentally mapped to a fake workspace path.
    vi.mocked(existsSync).mockReturnValue(false);

    const result = await fileReadTool.handler({ path: '/etc/passwd' });

    expect(result.output).toBe('');
    expect(result.error).toContain('Access denied');
  });

  it('returns an error when path points to a directory, not a file', async () => {
    vi.mocked(existsSync).mockReturnValue(true);
    vi.mocked(statSync).mockReturnValue(mockStat(false, 4096)); // directory

    const result = await fileReadTool.handler({ path: 'workspace/subdir' });

    expect(result.output).toBe('');
    expect(result.error).toContain('not a file');
  });

  it('returns an error when file is too large (over 5 MB)', async () => {
    vi.mocked(existsSync).mockReturnValue(true);
    const overLimit = 6 * 1024 * 1024; // 6 MB
    vi.mocked(statSync).mockReturnValue(mockStat(true, overLimit));

    const result = await fileReadTool.handler({ path: 'bigfile.bin' });

    expect(result.output).toBe('');
    expect(result.error).toContain('File too large');
    expect(result.error).toContain(String(overLimit));
  });

  it('returns an error when file cannot be statted', async () => {
    vi.mocked(existsSync).mockReturnValue(true);
    vi.mocked(statSync).mockImplementation(() => {
      throw new Error('EACCES: permission denied');
    });

    const result = await fileReadTool.handler({ path: 'workspace/secret.key' });

    expect(result.output).toBe('');
    expect(result.error).toContain('Cannot stat file');
  });

  it('returns an error when readFileSync throws', async () => {
    vi.mocked(existsSync).mockReturnValue(true);
    vi.mocked(statSync).mockReturnValue(mockStat(true, 200));
    vi.mocked(readFileSync).mockImplementation(() => {
      throw new Error('EACCES: permission denied');
    });

    const result = await fileReadTool.handler({ path: 'workspace/locked.txt' });

    expect(result.output).toBe('');
    expect(result.error).toContain('Failed to read file');
    expect(result.error).toContain('EACCES: permission denied');
  });

  // --- Edge cases ---

  it('handles path as a non-string value gracefully', async () => {
    const result = await fileReadTool.handler({ path: 12345 as unknown as string });

    // 12345 is truthy and not empty, so it passes the empty check
    // but it will likely fail workspace checks or be treated as a relative path
    // The key is it does not crash
    expect(result.error).toBeDefined();
  });

  it('handles paths with repeated slashes', async () => {
    vi.mocked(existsSync).mockReturnValue(true);
    vi.mocked(statSync).mockReturnValue(mockStat(true, 80));
    vi.mocked(readFileSync).mockReturnValue('data');

    const result = await fileReadTool.handler({ path: 'workspace//subdir///file.txt' });

    // path.resolve normalizes double slashes, so it should work
    expect(result.error).toBeUndefined();
    expect(result.output).toBe('data');
  });

  it('handles exactly 5 MB file (boundary)', async () => {
    vi.mocked(existsSync).mockReturnValue(true);
    const exactLimit = 5 * 1024 * 1024; // 5 MB exactly
    vi.mocked(statSync).mockReturnValue(mockStat(true, exactLimit));
    vi.mocked(readFileSync).mockReturnValue('x'.repeat(exactLimit));

    const result = await fileReadTool.handler({ path: 'workspace/exact-limit.bin' });

    expect(result.error).toBeUndefined();
    expect(result.output).toHaveLength(exactLimit);
  });
});
