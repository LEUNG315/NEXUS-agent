// ASTParser — extract function signatures, call graphs, and dependency topology
// from TypeScript/JavaScript source files using regex-based parsing (no native deps).
// For production use, tree-sitter is preferred; this is the zero-dependency fallback.

export interface FunctionInfo {
  name: string;
  file: string;
  line: number;
  isExported: boolean;
  params: string[];
  returnType: string | null;
  callers: string[];    // function names called within this function
  callees: string[];    // function names that call this function (populated cross-file)
  dependencies: string[]; // import paths
}

export interface FileGraph {
  file: string;
  functions: FunctionInfo[];
  imports: string[];
  exports: string[];
}

// ── Regex-based TypeScript/JavaScript parser ──────────────────

const FUNC_RE = /(?:export\s+)?(?:async\s+)?function\s+(\w+)\s*\(([^)]*)\)\s*(?::\s*(\w+(?:<[^>]+>)?(?:\s*\|\s*\w+)*))?\s*\{/g;
const ARROW_RE = /(?:export\s+)?(?:const|let|var)\s+(\w+)\s*=\s*(?:async\s*)?\(([^)]*)\)\s*(?::\s*(\w+(?:<[^>]+>)?(?:\s*\|\s*\w+)*))?\s*=>/g;
const CALL_RE = /(\w+)\s*\(/g;
const IMPORT_RE = /import\s+(?:(?:\{[^}]*\}|\*\s+as\s+\w+|\w+)\s*,?\s*)*\s*from\s*['"]([^'"]+)['"]/g;

export function parseFile(filePath: string, source: string): FileGraph {
  const functions: FunctionInfo[] = [];
  const imports: string[] = [];
  const exports: string[] = [];

  // Parse imports
  for (const m of source.matchAll(IMPORT_RE)) {
    imports.push(m[1]);
  }

  // Parse exports
  const exportRe = /export\s+(?:const|let|var|function|class|interface|type|enum)\s+(\w+)/g;
  for (const m of source.matchAll(exportRe)) {
    exports.push(m[1]);
  }
  // Also export default
  const defaultRe = /export\s+default\s+(?:function|class)?\s*(\w+)?/g;
  for (const m of source.matchAll(defaultRe)) {
    if (m[1]) exports.push(m[1]);
  }

  // Parse function declarations
  const lines = source.split('\n');
  for (const m of source.matchAll(FUNC_RE)) {
    const name = m[1];
    const params = m[2].split(',').map(p => p.trim()).filter(Boolean);
    const returnType = m[3] ?? null;
    const funcSource = m[0];
    const preLines = source.slice(0, m.index).split('\n');
    const line = preLines.length;

    // Find calls within this function's body
    const bodyStart = m.index + funcSource.length;
    const bodyEnd = findMatchingBrace(source, bodyStart);
    const body = source.slice(bodyStart, bodyEnd);
    const callers: string[] = [];
    for (const cm of body.matchAll(CALL_RE)) {
      if (cm[1] !== name && !callers.includes(cm[1])) {
        callers.push(cm[1]);
      }
    }

    functions.push({
      name, file: filePath, line,
      isExported: exports.includes(name),
      params: params.filter(p => p !== ''),
      returnType,
      callers,
      callees: [], // populated during cross-file analysis
      dependencies: imports,
    });
  }

  // Parse arrow function declarations (const/let/var)
  for (const m of source.matchAll(ARROW_RE)) {
    const name = m[1];
    if (functions.some(f => f.name === name)) continue;
    const params = m[2].split(',').map(p => p.trim()).filter(Boolean);
    const returnType = m[3] ?? null;
    const preLines = source.slice(0, m.index).split('\n');
    const line = preLines.length;

    const bodyStart = source.indexOf('=>', m.index) + 2;
    const bodyEnd = findMatchingBrace(source, bodyStart);
    const body = source.slice(bodyStart, bodyEnd);
    const callers: string[] = [];
    for (const cm of body.matchAll(CALL_RE)) {
      if (cm[1] !== name && !callers.includes(cm[1])) {
        callers.push(cm[1]);
      }
    }

    functions.push({
      name, file: filePath, line,
      isExported: exports.includes(name),
      params: params.filter(p => p !== ''),
      returnType,
      callers,
      callees: [],
      dependencies: imports,
    });
  }

  return { file: filePath, functions, imports, exports };
}

/** Build cross-file call graph from parsed files. */
export function buildCallGraph(files: FileGraph[]): FileGraph[] {
  const allFuncs = new Map<string, FunctionInfo[]>();
  for (const f of files) {
    for (const fn of f.functions) {
      if (!allFuncs.has(fn.name)) allFuncs.set(fn.name, []);
      allFuncs.get(fn.name)!.push(fn);
    }
  }

  // Populate callees: for each function, find who calls it
  for (const f of files) {
    for (const fn of f.functions) {
      for (const caller of fn.callers) {
        const targets = allFuncs.get(caller);
        if (targets) {
          for (const t of targets) {
            if (!t.callees.includes(fn.name)) {
              t.callees.push(fn.name);
            }
          }
        }
      }
    }
  }

  return files;
}

/** Find upstream callers (who calls this function) and downstream callees (what this function calls). */
export function findDependencies(fn: FunctionInfo, files: FileGraph[]): { upstream: string[]; downstream: string[] } {
  return {
    upstream: fn.callees,
    downstream: fn.callers,
  };
}

function findMatchingBrace(source: string, start: number): number {
  let depth = 0;
  let started = false;
  for (let i = start; i < source.length; i++) {
    if (source[i] === '{') { depth++; started = true; }
    else if (source[i] === '}') { depth--; if (started && depth === 0) return i + 1; }
  }
  return source.length;
}
