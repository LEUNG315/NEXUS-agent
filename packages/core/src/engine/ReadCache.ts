// ReadCache — session-scoped read-before-write tracking.
// Ported from claurst's readFileState / OpenCode's read-before-write enforcement.
// Prevents models from writing files they haven't read (anti-hallucination measure).

const readFiles = new Set<string>();
const readMtimes = new Map<string, number>();

export function markFileRead(resolvedPath: string, mtime?: number): void {
  readFiles.add(resolvedPath);
  if (mtime !== undefined) readMtimes.set(resolvedPath, mtime);
}

export function wasFileRead(resolvedPath: string): boolean {
  return readFiles.has(resolvedPath);
}

export function getReadMtime(resolvedPath: string): number | undefined {
  return readMtimes.get(resolvedPath);
}

export function clearReadCache(): void {
  readFiles.clear();
  readMtimes.clear();
}
