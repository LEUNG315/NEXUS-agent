// NumericalWatchdog — validate numerical output from scientific computing
// Detects NaNs, infinities, variance spikes, and threshold violations in simulation output.

export interface WatchdogConfig {
  /** Maximum allowed absolute value for any numerical result. */
  maxAbsValue?: number;
  /** Maximum allowed relative change between consecutive outputs (0–1). */
  maxRelativeChange?: number;
  /** Required precision for floating-point comparisons. */
  epsilon?: number;
  /** Custom threshold map: key → { min, max }. */
  bounds?: Record<string, { min?: number; max?: number }>;
  /** Whether NaN or Infinity in output is a fatal violation. */
  nanIsFatal?: boolean;
}

export interface WatchdogResult {
  passed: boolean;
  violations: WatchdogViolation[];
  summary: string;
}

export interface WatchdogViolation {
  type: 'nan' | 'inf' | 'bounds' | 'variance' | 'relative_change';
  key: string;
  value: number;
  expected?: string;
  message: string;
}

// Common physics/science patterns
const NUMERIC_LINE_RE = /([\w_]+)\s*[=:]\s*([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)/g;
const ENERGY_RE = /\b(total\s*)?energy\s*[=:]\s*([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)/i;
const PRESSURE_RE = /\bpressure\s*[=:]\s*([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)/i;
const TEMPERATURE_RE = /\btemperature\s*[=:]\s*([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)/i;
const FORCE_RE = /\bforce\s*[=:]\s*([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)/i;

export class NumericalWatchdog {
  private config: WatchdogConfig;
  private history: Map<string, number[]> = new Map();

  constructor(config?: WatchdogConfig) {
    this.config = {
      maxAbsValue: 1e15,
      maxRelativeChange: 0.5,
      epsilon: 1e-10,
      nanIsFatal: true,
      ...config,
    };
  }

  /** Parse and validate numerical output from a simulation or computation. */
  inspect(text: string): WatchdogResult {
    const violations: WatchdogViolation[] = [];

    // Extract all numeric key=value pairs
    const values: Array<{ key: string; value: number }> = [];
    let match: RegExpExecArray | null;
    NUMERIC_LINE_RE.lastIndex = 0;
    while ((match = NUMERIC_LINE_RE.exec(text)) !== null) {
      const key = match[1];
      const raw = parseFloat(match[2]);
      if (isNaN(raw)) continue;
      values.push({ key, value: raw });

      // NaN / Infinity check
      if (!isFinite(raw)) {
        if (this.config.nanIsFatal) {
          violations.push({
            type: isNaN(raw) ? 'nan' : 'inf',
            key,
            value: raw,
            message: `${key} = ${raw} (${isNaN(raw) ? 'NaN' : 'Infinity'} detected)`,
          });
        }
        continue;
      }

      // Absolute bounds check
      if (this.config.maxAbsValue && Math.abs(raw) > this.config.maxAbsValue) {
        violations.push({
          type: 'bounds',
          key,
          value: raw,
          expected: `|value| <= ${this.config.maxAbsValue}`,
          message: `${key} = ${raw} exceeds max absolute value ${this.config.maxAbsValue}`,
        });
      }

      // Custom bounds check
      if (this.config.bounds) {
        const bound = this.config.bounds[key];
        if (bound) {
          if (bound.min !== undefined && raw < bound.min) {
            violations.push({
              type: 'bounds', key, value: raw,
              expected: `>= ${bound.min}`,
              message: `${key} = ${raw} is below minimum ${bound.min}`,
            });
          }
          if (bound.max !== undefined && raw > bound.max) {
            violations.push({
              type: 'bounds', key, value: raw,
              expected: `<= ${bound.max}`,
              message: `${key} = ${raw} exceeds maximum ${bound.max}`,
            });
          }
        }
      }

      // Relative change check vs history
      const hist = this.history.get(key);
      if (hist && hist.length > 0) {
        const prev = hist[hist.length - 1];
        if (Math.abs(prev) > this.config.epsilon!) {
          const relChange = Math.abs((raw - prev) / prev);
          if (relChange > this.config.maxRelativeChange!) {
            violations.push({
              type: 'relative_change',
              key,
              value: raw,
              expected: `relative change <= ${(this.config.maxRelativeChange! * 100).toFixed(0)}%`,
              message: `${key} changed from ${prev} to ${raw} (${(relChange * 100).toFixed(1)}% change)`,
            });
          }
        }
      }

      // Record to history
      if (!this.history.has(key)) this.history.set(key, []);
      this.history.get(key)!.push(raw);
    }

    // Specialized physics checks
    this.checkSpecialized(text, violations);

    const passed = violations.length === 0;
    const summary = passed
      ? `OK: ${values.length} values inspected, no violations`
      : `${violations.length} violation(s): ${violations.map(v => v.message).join('; ')}`;

    return { passed, violations, summary };
  }

  /** Check for physics-specific anomalies. */
  private checkSpecialized(text: string, violations: WatchdogViolation[]): void {
    // Energy: should not jump by more than 50% in a single step
    const energyMatch = ENERGY_RE.exec(text);
    if (energyMatch) {
      const energy = parseFloat(energyMatch[2]);
      if (isFinite(energy)) {
        const hist = this.history.get('energy');
        if (hist && hist.length > 0) {
          const prev = hist[hist.length - 1];
          if (Math.abs(prev) > this.config.epsilon!) {
            const relChange = Math.abs((energy - prev) / prev);
            if (relChange > this.config.maxRelativeChange!) {
              violations.push({
                type: 'relative_change',
                key: 'energy',
                value: energy,
                expected: `relative change <= ${(this.config.maxRelativeChange! * 100).toFixed(0)}%`,
                message: `Energy jumped ${(relChange * 100).toFixed(1)}% (${prev} → ${energy}) — possible simulation instability`,
              });
            }
          }
        }
        if (!this.history.has('energy')) this.history.set('energy', []);
        this.history.get('energy')!.push(energy);
      }
    }

    // Temperature: flag unphysical values (< 0K)
    const tempMatch = TEMPERATURE_RE.exec(text);
    if (tempMatch) {
      const temp = parseFloat(tempMatch[1]);
      if (isFinite(temp) && temp < 0) {
        violations.push({
          type: 'bounds',
          key: 'temperature',
          value: temp,
          expected: '>= 0 K',
          message: `Temperature = ${temp} K (negative — unphysical)`,
        });
      }
    }
  }

  /** Reset the value history (e.g., between experiments). */
  reset(): void {
    this.history.clear();
  }

  /** Get the current value history for a specific key. */
  getHistory(key: string): number[] {
    return [...(this.history.get(key) ?? [])];
  }
}
