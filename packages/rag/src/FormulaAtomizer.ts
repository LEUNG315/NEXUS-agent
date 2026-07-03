// FormulaAtomizer — parse LaTeX/Markdown documents into atomic formula chunks.
// Each formula is stored as an indivisible unit with bound context metadata.

export interface FormulaAtom {
  id: string;
  formula: string;           // raw LaTeX
  displayMode: 'inline' | 'block';
  context: string;           // surrounding paragraph
  metadata: {
    temperature?: string;    // e.g. "14K", "300K"
    pressure?: string;
    errorBound?: string;
    applicableRange?: string;
    domain?: string;         // e.g. "PIMD", "DFT", "thermodynamics"
    symbols: string[];       // extracted variable names
  };
  sourceRef: string;         // file/url where this formula came from
}

/** Extract all formula atoms from a Markdown/LaTeX document. */
export function atomizeDocument(content: string, sourceRef: string): FormulaAtom[] {
  const atoms: FormulaAtom[] = [];

  // Block formulas: $$ ... $$ or \begin{...} ... \end{...}
  const blockRe = /\$\$([^$]+)\$\$|\\begin\{(\w+)\}([\s\S]*?)\\end\{\2\}/g;
  for (const m of content.matchAll(blockRe)) {
    const formula = (m[1] || m[3] || '').trim();
    if (!formula || formula.length < 5) continue;

    const context = extractContext(content, m.index!, formula.length, 300);
    const symbols = extractSymbols(formula);
    const meta = extractMetadata(context);

    atoms.push({
      id: `${sourceRef}::block::${atoms.length}`,
      formula,
      displayMode: 'block',
      context: context.slice(0, 500),
      metadata: { ...meta, symbols, domain: inferDomain(context + formula) },
      sourceRef,
    });
  }

  // Inline formulas: $ ... $
  const inlineRe = /(?<!\$)\$(?!\$)([^$]+?)\$(?!\$)/g;
  for (const m of content.matchAll(inlineRe)) {
    const formula = m[1].trim();
    if (!formula || formula.length < 3) continue;

    const context = extractContext(content, m.index!, formula.length, 200);
    const symbols = extractSymbols(formula);

    atoms.push({
      id: `${sourceRef}::inline::${atoms.length}`,
      formula,
      displayMode: 'inline',
      context: context.slice(0, 300),
      metadata: { symbols, domain: inferDomain(context + formula) },
      sourceRef,
    });
  }

  return atoms;
}

function extractContext(content: string, pos: number, len: number, window: number): string {
  const start = Math.max(0, pos - window);
  const end = Math.min(content.length, pos + len + window);
  return content.slice(start, end);
}

function extractSymbols(formula: string): string[] {
  // Extract common LaTeX variable/constant names
  const symRe = /\\(?:alpha|beta|gamma|delta|epsilon|zeta|eta|theta|iota|kappa|lambda|mu|nu|xi|omicron|pi|rho|sigma|tau|upsilon|phi|chi|psi|omega|Delta|Gamma|Lambda|Omega|Phi|Psi|Sigma|Theta|Xi|Pi|hbar|ell|partial|nabla|infty|int|sum|prod|lim|to|rightarrow|leftarrow|sin|cos|tan|exp|log|ln|det|tr|dim|deg|hom|ker|Im|Re|gcd|lcm)\b/g;
  const symbols: string[] = [];
  const seen = new Set<string>();
  for (const m of formula.matchAll(symRe)) {
    if (!seen.has(m[0])) { symbols.push(m[0]); seen.add(m[0]); }
  }
  // Also extract single-letter variables: Latin letters not in common words
  const varRe = /\b([a-zA-Z])\b/g;
  for (const m of formula.matchAll(varRe)) {
    const v = m[1];
    if (!seen.has(v) && !'abcdefghijklmnopqrstuvwxyz'.includes(v.toLowerCase())) {
      continue; // skip standalone lowercase letters (too noisy)
    }
    if (v === 'T' || v === 'P' || v === 'V' || v === 'E' || v === 'N' || v === 'Z' || v === 'H' || v === 'S' || v === 'F') {
      if (!seen.has(v)) { symbols.push(v); seen.add(v); }
    }
  }
  return symbols;
}

function extractMetadata(context: string): FormulaAtom['metadata'] {
  const meta: FormulaAtom['metadata'] = { symbols: [] };

  // Detect temperature
  const tempRe = /(\d+(?:\.\d+)?)\s*K(?:elvin)?/i;
  const tempM = context.match(tempRe);
  if (tempM) meta.temperature = tempM[1] + 'K';

  // Detect pressure
  const pressureRe = /(\d+(?:\.\d+)?)\s*(?:bar|atm|Pa|MPa|GPa)/i;
  const pressM = context.match(pressureRe);
  if (pressM) meta.pressure = pressM[0];

  // Detect error bounds
  const errorRe = /(?:error|tolerance|precision)\s*[<≤]\s*(\d+(?:\.\d+)?(?:e[+-]?\d+)?)/i;
  const errM = context.match(errorRe);
  if (errM) meta.errorBound = errM[1];

  return meta;
}

function inferDomain(text: string): string {
  const domains: Array<{ re: RegExp; domain: string }> = [
    { re: /\bPIMD|path.integral|ring.polymer|beads/i, domain: 'PIMD' },
    { re: /\bDFT|density.functional|Kohn.Sham|exchange.correlation/i, domain: 'DFT' },
    { re: /\bMD|molecular.dynamics|Langevin|thermostat|barostat/i, domain: 'MD' },
    { re: /\bQM|quantum.mech|Hartree.Fock|Schrödinger|wave.?function/i, domain: 'QM' },
    { re: /\bML|machine.learning|neural.network|deep.learning/i, domain: 'ML' },
    { re: /\bthermo|thermodynamic|entropy|enthalpy|free.energy|partition.function/i, domain: 'thermodynamics' },
    { re: /\bstat.mech|statistical.mech|Boltzmann|ensemble|microcanonical|canonical/i, domain: 'statistical-mechanics' },
  ];
  for (const { re, domain } of domains) {
    if (re.test(text)) return domain;
  }
  return 'general';
}
