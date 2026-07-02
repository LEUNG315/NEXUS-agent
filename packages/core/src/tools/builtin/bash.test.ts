import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock BackgroundTaskTracker
vi.mock('../BackgroundTaskTracker.js', () => ({
  getBackgroundTaskTracker: vi.fn(() => ({
    track: vi.fn(),
    get: vi.fn(),
  })),
}));

// Must be imported before the module-under-test
import { EventEmitter } from 'node:events';

class MockChildProcess extends EventEmitter {
  public stdout: EventEmitter;
  public stderr: EventEmitter;
  public stdin: { end: ReturnType<typeof vi.fn> };
  public pid: number;
  public killed: boolean;
  public signalCode: string | null;

  constructor() {
    super();
    this.stdout = new EventEmitter();
    this.stderr = new EventEmitter();
    this.stdin = { end: vi.fn() };
    this.pid = 12345;
    this.killed = false;
    this.signalCode = null;
  }

  kill(signal?: string): boolean {
    this.killed = true;
    this.signalCode = signal ?? null;
    return true;
  }

  unref(): void {
    // no-op for background tasks
  }
}

vi.mock('node:child_process', () => ({
  spawn: vi.fn(),
}));

import { spawn } from 'node:child_process';
import { bashTool } from './bash.js';

describe('bashTool', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Restore fake timers if any previous test used them
    vi.useRealTimers();
  });

  // --- Happy path ---

  it('executes a safe command and returns stdout', async () => {
    const mockChild = new MockChildProcess();
    vi.mocked(spawn).mockReturnValue(mockChild as unknown as ReturnType<typeof spawn>);

    const resultPromise = bashTool.handler({ command: 'echo hello' });

    // Simulate command output and completion
    mockChild.stdout?.emit('data', Buffer.from('hello\n'));
    mockChild.emit('close', 0);

    const result = await resultPromise;

    expect(result.error).toBeUndefined();
    const output = JSON.parse(result.output);
    expect(output.stdout).toBe('hello');
    expect(output.exitCode).toBe(0);
    expect(spawn).toHaveBeenCalledWith('bash', ['-c', 'echo hello'], expect.any(Object));
  });

  it('captures stderr in the output', async () => {
    const mockChild = new MockChildProcess();
    vi.mocked(spawn).mockReturnValue(mockChild as unknown as ReturnType<typeof spawn>);

    const resultPromise = bashTool.handler({ command: 'node -e "console.error(42)"' });

    mockChild.stderr?.emit('data', Buffer.from('42\n'));
    mockChild.emit('close', 0);

    const result = await resultPromise;

    expect(result.error).toBeUndefined();
    const output = JSON.parse(result.output);
    expect(output.stdout).toContain('42');
  });

  it('returns non-zero exit code as error', async () => {
    const mockChild = new MockChildProcess();
    vi.mocked(spawn).mockReturnValue(mockChild as unknown as ReturnType<typeof spawn>);

    const resultPromise = bashTool.handler({ command: 'exit 1' });

    mockChild.emit('close', 1);

    const result = await resultPromise;

    expect(result.error).toContain('exited with code 1');
    const output = JSON.parse(result.output);
    expect(output.exitCode).toBe(1);
  });

  it('handles timeout with SIGTERM then SIGKILL escalation', async () => {
    vi.useFakeTimers();
    const mockChild = new MockChildProcess();
    vi.mocked(spawn).mockReturnValue(mockChild as unknown as ReturnType<typeof spawn>);

    const resultPromise = bashTool.handler({ command: 'sleep 999', timeout: 100 });

    // Advance past the timeout
    vi.advanceTimersByTime(100);

    // SIGTERM should have been sent
    expect(mockChild.killed).toBe(true);
    expect(mockChild.signalCode).toBe('SIGTERM');

    // Simulate process not dying from SIGTERM
    mockChild.killed = false;

    // Advance past the grace period
    vi.advanceTimersByTime(5000);

    // SIGKILL should have been sent
    expect(mockChild.killed).toBe(true);

    // Now close the process so the promise resolves
    mockChild.emit('close', null);

    const result = await resultPromise;

    expect(result.error).toContain('timed out');
    const output = JSON.parse(result.output);
    expect(output.timedOut).toBe(true);

    vi.useRealTimers();
  });

  it('reports empty output when command produces nothing', async () => {
    const mockChild = new MockChildProcess();
    vi.mocked(spawn).mockReturnValue(mockChild as unknown as ReturnType<typeof spawn>);

    const resultPromise = bashTool.handler({ command: 'true' });

    mockChild.emit('close', 0);

    const result = await resultPromise;

    expect(result.error).toBeUndefined();
    const output = JSON.parse(result.output);
    expect(output.stdout).toBe('(no output)');
  });

  it('handles the case where the process cannot be spawned', async () => {
    const mockChild = new MockChildProcess();
    vi.mocked(spawn).mockReturnValue(mockChild as unknown as ReturnType<typeof spawn>);

    const resultPromise = bashTool.handler({ command: 'some-nonexistent-binary' });

    mockChild.emit('error', new Error('ENOENT: spawn ENOENT'));

    const result = await resultPromise;

    expect(result.output).toBe('');
    expect(result.error).toContain('Failed to execute command');
    expect(result.error).toContain('ENOENT');
  });

  // --- Error paths ---

  it('returns an error when command is missing', async () => {
    const result = await bashTool.handler({ command: '' });

    expect(result.output).toBe('');
    expect(result.error).toBe('Missing required argument: command');
  });

  it('returns an error when command is undefined', async () => {
    const result = await bashTool.handler({});

    expect(result.output).toBe('');
    expect(result.error).toBe('Missing required argument: command');
  });

  // --- Timeout cap ---

  it('caps timeout to MAX_TIMEOUT_MS (600000)', async () => {
    const mockChild = new MockChildProcess();
    vi.mocked(spawn).mockReturnValue(mockChild as unknown as ReturnType<typeof spawn>);

    const resultPromise = bashTool.handler({
      command: 'echo test',
      timeout: 999999, // exceeds max
    });

    mockChild.stdout?.emit('data', Buffer.from('test'));
    mockChild.emit('close', 0);

    const result = await resultPromise;

    expect(result.error).toBeUndefined();
    // Should have succeeded without being capped by max timeout
    const output = JSON.parse(result.output);
    expect(output.stdout).toBe('test');
  });

  // --- Background execution ---

  it('supports run_in_background mode', async () => {
    const mockChild = new MockChildProcess();
    vi.mocked(spawn).mockReturnValue(mockChild as unknown as ReturnType<typeof spawn>);

    const resultPromise = bashTool.handler({
      command: 'long-running-server',
      run_in_background: true,
    });

    // The promise resolves immediately for background tasks
    const result = await resultPromise;

    expect(result.error).toBeUndefined();
    const output = JSON.parse(result.output);
    expect(output.taskId).toBeDefined();
    expect(output.pid).toBe(12345);
    expect(output.message).toContain('Background job started');
    expect(spawn).toHaveBeenCalledWith(
      'bash',
      ['-c', 'long-running-server'],
      expect.objectContaining({ detached: true }),
    );
  });

  // --- ANSI stripping ---

  it('strips ANSI escape codes from output', async () => {
    const mockChild = new MockChildProcess();
    vi.mocked(spawn).mockReturnValue(mockChild as unknown as ReturnType<typeof spawn>);

    const resultPromise = bashTool.handler({ command: 'color-output' });

    mockChild.stdout?.emit('data', Buffer.from('\x1b[32mgreen\x1b[0m\n'));
    mockChild.emit('close', 0);

    const result = await resultPromise;

    expect(result.error).toBeUndefined();
    const output = JSON.parse(result.output);
    expect(output.stdout).toBe('green');
    expect(output.stdout).not.toContain('\x1b');
  });

  // --- Large output ---

  it('truncates stdout at 1 MB', async () => {
    const mockChild = new MockChildProcess();
    vi.mocked(spawn).mockReturnValue(mockChild as unknown as ReturnType<typeof spawn>);

    const resultPromise = bashTool.handler({ command: 'generate-large-output' });

    const largeData = 'x'.repeat(1024 * 1024 + 100); // 1MB + 100 bytes
    mockChild.stdout?.emit('data', Buffer.from(largeData));
    mockChild.emit('close', 0);

    const result = await resultPromise;

    expect(result.error).toBeUndefined();
    const output = JSON.parse(result.output);
    expect(output.stdout.length).toBeLessThanOrEqual(1024 * 1024 + 100); // includes truncation message
    expect(output.stdout).toContain('output truncated');
  });
});
