import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock node:fs
vi.mock('node:fs', () => ({
  readFileSync: vi.fn(),
  readdirSync: vi.fn(),
  statSync: vi.fn(),
  existsSync: vi.fn(),
}));

import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { grepTool } from './grep.js';
import { globTool } from './glob.js';
import { lsTool } from './ls.js';

function mockStat(isFile: boolean, isDir: boolean, size: number): ReturnType<typeof statSync> {
  return {
    isFile: () => isFile,
    isDirectory: () => isDir,
    isSymbolicLink: () => false,
    isFIFO: () => false,
    isSocket: () => false,
    isBlockDevice: () => false,
    isCharacterDevice: () => false,
    size,
    blksize: 4096,
    blocks: Math.ceil(size / 512),
    atime: new Date('2024-01-01T00:00:00Z'),
    mtime: new Date('2024-01-01T00:00:00Z'),
    ctime: new Date('2024-01-01T00:00:00Z'),
    birthtime: new Date('2024-01-01T00:00:00Z'),
    atimeMs: 1704067200000,
    mtimeMs: 1704067200000,
    ctimeMs: 1704067200000,
    birthtimeMs: 1704067200000,
    dev: 0,
    ino: 0,
    mode: 0o644,
    nlink: 1,
    uid: 1000,
    gid: 1000,
    rdev: 0,
  } as unknown as ReturnType<typeof statSync>;
}

function mockDirent(name: string, isDir: boolean) {
  return {
    name,
    isDirectory: () => isDir,
    isFile: () => !isDir,
    isSymbolicLink: () => false,
    isBlockDevice: () => false,
    isCharacterDevice: () => false,
    isFIFO: () => false,
    isSocket: () => false,
    parentPath: '/mock',
    path: `/mock/${name}`,
  };
}

describe('grepTool', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // --- Happy path ---

  it('finds matches in files', async () => {
    vi.mocked(existsSync).mockReturnValue(true);
    vi.mocked(statSync).mockReturnValue(mockStat(true, false, 500));
    vi.mocked(readFileSync).mockReturnValue('line one: hello world\nline two: goodbye\nline three: hello again');

    const result = await grepTool.handler({ pattern: 'hello' });

    expect(result.error).toBeUndefined();
    const output = JSON.parse(result.output);
    expect(output.results).toHaveLength(2);
    expect(output.results[0].content).toContain('hello world');
    expect(output.results[1].content).toContain('hello again');
  });

  it('handles regex patterns correctly', async () => {
    vi.mocked(existsSync).mockReturnValue(true);
    vi.mocked(statSync).mockReturnValue(mockStat(true, false, 500));
    vi.mocked(readFileSync).mockReturnValue('const x = 1\nconst y = 2\nlet z = 3');

    const result = await grepTool.handler({ pattern: 'const\\s+\\w' });

    expect(result.error).toBeUndefined();
    const output = JSON.parse(result.output);
    expect(output.results).toHaveLength(2);
    expect(output.results[0].line).toBe(1);
    expect(output.results[0].content).toBe('const x = 1');
  });

  it('reports file path and line numbers correctly', async () => {
    vi.mocked(existsSync).mockReturnValue(true);
    vi.mocked(statSync).mockReturnValue(mockStat(true, false, 300));
    vi.mocked(readFileSync).mockReturnValue('alpha\nbeta\ngamma\nalpha again');

    const result = await grepTool.handler({ pattern: 'alpha' });

    expect(result.error).toBeUndefined();
    const output = JSON.parse(result.output);
    expect(output.results[0].line).toBe(1);
    expect(output.results[1].line).toBe(4);
    expect(output.results[0].column).toBe(1);
  });

  // --- Error paths ---

  it('returns an error when pattern is missing', async () => {
    const result = await grepTool.handler({ pattern: '' });

    expect(result.output).toBe('');
    expect(result.error).toBe('Missing required argument: pattern');
  });

  it('returns an error for invalid regex patterns', async () => {
    const result = await grepTool.handler({ pattern: '[' });

    expect(result.output).toBe('');
    expect(result.error).toContain('Invalid regex pattern');
  });

  it('returns an error when path is not found', async () => {
    vi.mocked(existsSync).mockReturnValue(false);

    const result = await grepTool.handler({ pattern: 'test', path: 'nonexistent-dir' });

    expect(result.output).toBe('');
    expect(result.error).toContain('Path not found');
  });

  it('returns empty results when no matches found', async () => {
    vi.mocked(existsSync).mockReturnValue(true);
    vi.mocked(statSync).mockReturnValue(mockStat(true, false, 200));
    vi.mocked(readFileSync).mockReturnValue('no matching text here');

    const result = await grepTool.handler({ pattern: 'xyzzy' });

    expect(result.error).toBeUndefined();
    const output = JSON.parse(result.output);
    expect(output.results).toHaveLength(0);
    expect(output.total).toBe(0);
  });

  it('truncates results at MAX_RESULTS (500)', async () => {
    vi.mocked(existsSync).mockReturnValue(true);
    vi.mocked(statSync).mockReturnValue(mockStat(true, false, 100_000));

    // Create content with 600 lines matching the pattern
    const lines: string[] = [];
    for (let i = 0; i < 600; i++) {
      lines.push(`match ${i}`);
    }
    vi.mocked(readFileSync).mockReturnValue(lines.join('\n'));

    const result = await grepTool.handler({ pattern: 'match' });

    expect(result.error).toBeUndefined();
    const output = JSON.parse(result.output);
    expect(output.total).toBeLessThanOrEqual(500);
    expect(output.truncated).toBe(true);
  });

  it('skips files larger than 1 MB', async () => {
    vi.mocked(existsSync).mockReturnValue(true);
    vi.mocked(statSync).mockReturnValue(mockStat(true, false, 2 * 1024 * 1024)); // 2 MB

    const result = await grepTool.handler({ pattern: 'test' });

    expect(result.error).toBeUndefined();
    const output = JSON.parse(result.output);
    expect(output.results).toHaveLength(0);
  });
});

describe('globTool', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // --- Happy path ---

  it('finds files matching a glob pattern', async () => {
    vi.mocked(existsSync).mockReturnValue(true);
    vi.mocked(statSync)
      .mockReturnValueOnce(mockStat(false, true, 0)) // root dir
      .mockReturnValueOnce(mockStat(true, false, 100))   // a.ts
      .mockReturnValueOnce(mockStat(true, false, 100))   // b.ts
      .mockReturnValueOnce(mockStat(true, false, 100));  // c.js
    // glob.ts uses readdirSync(dir, { encoding: 'utf-8' }) which returns string[]
    vi.mocked(readdirSync)
      .mockReturnValueOnce(['a.ts', 'b.ts', 'c.js', 'node_modules'] as unknown as ReturnType<typeof readdirSync>);

    const result = await globTool.handler({ pattern: '*.ts' });

    expect(result.error).toBeUndefined();
    const output = JSON.parse(result.output);
    expect(output.results).toContain('a.ts');
    expect(output.results).toContain('b.ts');
    expect(output.results).not.toContain('c.js');
    expect(output.pattern).toBe('*.ts');
  });

  it('supports ** for recursive matching', async () => {
    vi.mocked(existsSync).mockReturnValue(true);
    // handler calls statSync once for root, then collectFiles calls it for each entry:
    // root (dir), src (dir), index.ts (file), utils.ts (file)
    vi.mocked(statSync)
      .mockReturnValueOnce(mockStat(false, true, 0))    // root dir
      .mockReturnValueOnce(mockStat(false, true, 0))    // src dir
      .mockReturnValueOnce(mockStat(true, false, 100))   // src/index.ts
      .mockReturnValueOnce(mockStat(true, false, 100));  // src/utils.ts
    vi.mocked(readdirSync)
      .mockReturnValueOnce(['src'] as unknown as ReturnType<typeof readdirSync>)
      .mockReturnValueOnce(['index.ts', 'utils.ts'] as unknown as ReturnType<typeof readdirSync>);

    const result = await globTool.handler({ pattern: '**/*.ts' });

    expect(result.error).toBeUndefined();
    const output = JSON.parse(result.output);
    expect(output.results).toContain('src/index.ts');
    expect(output.results).toContain('src/utils.ts');
  });

  // --- Error paths ---

  it('returns an error when pattern is missing', async () => {
    const result = await globTool.handler({ pattern: '' });

    expect(result.output).toBe('');
    expect(result.error).toBe('Missing required argument: pattern');
  });

  it('returns an error when path is not found', async () => {
    vi.mocked(existsSync).mockReturnValue(false);

    const result = await globTool.handler({ pattern: '*.ts', path: 'nonexistent-dir' });

    expect(result.output).toBe('');
    expect(result.error).toContain('Path not found');
  });

  it('returns an error when path is not a directory', async () => {
    vi.mocked(existsSync).mockReturnValue(true);
    vi.mocked(statSync).mockReturnValue(mockStat(true, false, 100));

    const result = await globTool.handler({ pattern: '*.ts', path: 'file.txt' });

    expect(result.output).toBe('');
    expect(result.error).toContain('not a directory');
  });

  it('returns empty results when nothing matches', async () => {
    vi.mocked(existsSync).mockReturnValue(true);
    // handler calls statSync once for root (dir), then collectFiles calls it for entries
    vi.mocked(statSync)
      .mockReturnValueOnce(mockStat(false, true, 0))   // root dir
      .mockReturnValueOnce(mockStat(true, false, 100))  // readme.md (file)
      .mockReturnValueOnce(mockStat(true, false, 100)); // image.png (file)
    // readdirSync needs mockReturnValueOnce too, otherwise repeated calls
    // return the same array and cause infinite recursion
    vi.mocked(readdirSync)
      .mockReturnValueOnce([
        'readme.md',
        'image.png',
      ] as unknown as ReturnType<typeof readdirSync>);

    const result = await globTool.handler({ pattern: '*.ts' });

    expect(result.error).toBeUndefined();
    const output = JSON.parse(result.output);
    expect(output.results).toHaveLength(0);
    expect(output.total).toBe(0);
  });
});

describe('lsTool', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // --- Happy path ---

  it('lists directory contents', async () => {
    vi.mocked(existsSync).mockReturnValue(true);
    vi.mocked(statSync).mockReturnValue(mockStat(true, false, 150));
    // ls.ts uses readdirSync(current, { withFileTypes: true }) which returns Dirent[]
    vi.mocked(readdirSync).mockReturnValue([
      mockDirent('index.ts', false),
      mockDirent('package.json', false),
    ] as unknown as ReturnType<typeof readdirSync>);

    const result = await lsTool.handler({ path: 'project' });

    expect(result.error).toBeUndefined();
    expect(result.output).toContain('index.ts');
    expect(result.output).toContain('package.json');
    expect(result.output).toContain('150B');
  });

  it('shows directories with <DIR> label', async () => {
    vi.mocked(existsSync).mockReturnValue(true);
    vi.mocked(statSync).mockReturnValue(mockStat(false, true, 4096));
    vi.mocked(readdirSync).mockReturnValue([
      mockDirent('src', true),
    ] as unknown as ReturnType<typeof readdirSync>);

    const result = await lsTool.handler({ path: 'project' });

    expect(result.error).toBeUndefined();
    expect(result.output).toContain('<DIR>');
    expect(result.output).toContain('src/');
  });

  it('handles empty directories', async () => {
    vi.mocked(existsSync).mockReturnValue(true);
    vi.mocked(readdirSync).mockReturnValue([] as unknown as ReturnType<typeof readdirSync>);

    const result = await lsTool.handler({ path: 'empty-dir' });

    expect(result.error).toBeUndefined();
    expect(result.output).toBe('(empty directory)');
  });

  // --- Error paths ---

  it('returns an error when directory does not exist', async () => {
    vi.mocked(existsSync).mockReturnValue(false);

    const result = await lsTool.handler({ path: 'nonexistent-dir' });

    expect(result.output).toBe('');
    expect(result.error).toContain('Directory not found');
  });

  it('defaults to cwd when no path is provided', async () => {
    vi.mocked(existsSync).mockReturnValue(true);
    vi.mocked(statSync).mockReturnValue(mockStat(true, false, 42));
    vi.mocked(readdirSync).mockReturnValue([
      mockDirent('main.ts', false),
    ] as unknown as ReturnType<typeof readdirSync>);

    const result = await lsTool.handler({});

    expect(result.error).toBeUndefined();
    expect(result.output).toContain('main.ts');
  });

  it('formats large file sizes using KB and MB', async () => {
    vi.mocked(existsSync).mockReturnValue(true);
    vi.mocked(statSync).mockReturnValue(mockStat(true, false, 2048));
    vi.mocked(readdirSync).mockReturnValue([
      mockDirent('large.ts', false),
    ] as unknown as ReturnType<typeof readdirSync>);

    const result = await lsTool.handler({ path: 'project' });

    expect(result.error).toBeUndefined();
    expect(result.output).toContain('2.0K');
  });
});
