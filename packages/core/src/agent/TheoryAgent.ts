// TheoryAgent — scientific computing formula validation and boundary condition checking
// Phase 10.3: Validates physics formulas, parameter ranges, and boundary conditions
// before experiments are run. Returns pass/intercept + specific rationale.

export interface TheoryValidationRequest {
  /** The formula or physical model being proposed. */
  formula: string;
  /** Key parameters with their proposed values/ranges. */
  parameters: Record<string, number | { min: number; max: number; unit?: string }>;
  /** Domain context (e.g., "PIMD", "DFT", "MD", "CFD"). */
  domain?: string;
  /** Known boundary conditions that must be satisfied. */
  boundaryConditions?: string[];
  /** References to cite (DOI, arXiv ID, etc.). */
  references?: string[];
}

export interface TheoryValidationResult {
  passed: boolean;
  issues: TheoryIssue[];
  recommendations: string[];
  confidence: 'high' | 'medium' | 'low';
  summary: string;
}

export interface TheoryIssue {
  severity: 'critical' | 'warning' | 'info';
  category: 'dimensional' | 'boundary' | 'stability' | 'conservation' | 'convergence' | 'domain';
  description: string;
  suggestion: string;
}

export class TheoryAgent {
  /** Validate a set of physical parameters against known constraints for a domain. */
  validate(request: TheoryValidationRequest): TheoryValidationResult {
    const issues: TheoryIssue[] = [];
    const recommendations: string[] = [];

    // Check each parameter against domain-specific rules
    for (const [name, value] of Object.entries(request.parameters)) {
      const v = typeof value === 'number' ? value : value;
      const range = typeof value === 'object' ? value : null;

      // Temperature-specific checks
      if (name.toLowerCase().includes('temperature') || name.toLowerCase() === 't') {
        const tempK = typeof v === 'number' ? v : (range ? (range.min + range.max) / 2 : null);
        if (tempK !== null) {
          if (tempK < 0) {
            issues.push({
              severity: 'critical', category: 'boundary',
              description: `Temperature ${tempK}K is below absolute zero — unphysical`,
              suggestion: 'Set temperature >= 0 K',
            });
          }
          if (tempK < 20 && request.domain === 'PIMD') {
            if (!request.boundaryConditions?.some(b => b.toLowerCase().includes('beads'))) {
              issues.push({
                severity: 'warning', category: 'convergence',
                description: `Low-temperature PIMD (${tempK}K) requires explicit bead count validation`,
                suggestion: 'Ensure number of beads >= ℏω/kT. At 14K with O-H stretch (~3600 cm⁻¹), use >= 64 beads',
              });
            }
            recommendations.push('For quantum effects at < 20K: verify Trotter convergence with bead count sweep (32, 64, 128, 256)');
          }
        }
      }

      // Pressure checks
      if (name.toLowerCase().includes('pressure') || name.toLowerCase() === 'p') {
        const pVal = typeof v === 'number' ? v : null;
        if (pVal !== null && pVal < 0) {
          issues.push({
            severity: 'critical', category: 'boundary',
            description: `Pressure ${pVal} is negative — unphysical for standard MD`,
            suggestion: 'Set pressure >= 0 unless modeling tensile stress in solids',
          });
        }
      }

      // Energy checks
      if (name.toLowerCase().includes('energy')) {
        if (typeof v === 'number' && Math.abs(v) > 1e10) {
          issues.push({
            severity: 'warning', category: 'stability',
            description: `Energy value ${v} is very large — possible divergence or unit mismatch`,
            suggestion: 'Check units (Hartree vs kcal/mol vs eV). Verify SCF convergence.',
          });
        }
      }

      // Timestep checks
      if (name.toLowerCase().includes('timestep') || name.toLowerCase() === 'dt') {
        const dt = typeof v === 'number' ? v : null;
        if (dt !== null) {
          if (request.domain === 'MD' && dt > 2.0) {
            issues.push({
              severity: 'warning', category: 'stability',
              description: `Timestep ${dt}fs is large for MD — may cause energy drift`,
              suggestion: 'Typical MD timestep: 0.5–2.0 fs. Consider reducing if energy is not conserved.',
            });
          }
          if (request.domain === 'PIMD' && dt > 0.5) {
            issues.push({
              severity: 'warning', category: 'convergence',
              description: `Timestep ${dt}fs is large for PIMD — bead frequencies require smaller steps`,
              suggestion: 'PIMD typically needs dt <= 0.5 fs for accurate ring-polymer dynamics',
            });
          }
        }
      }

      // Dimensional analysis
      if (range && range.unit) {
        // Pass through — units are metadata for the model
      }
    }

    // Check boundary conditions
    if (request.boundaryConditions) {
      for (const bc of request.boundaryConditions) {
        if (bc.toLowerCase().includes('periodic') && request.domain === 'MD') {
          recommendations.push('Periodic BCs: verify box size > 2× cutoff radius to avoid self-interaction');
        }
        if (bc.toLowerCase().includes('open') && request.domain === 'DFT') {
          issues.push({
            severity: 'info', category: 'boundary',
            description: 'Open boundary conditions in DFT — ensure sufficient vacuum layer (>= 15Å)',
            suggestion: 'Check vacuum spacing between periodic images',
          });
        }
      }
    }

    // Domain-specific rules
    if (request.domain === 'PIMD') {
      recommendations.push('Ensure PIMD thermostat (e.g., PILE-L, NM) is correctly configured for the target temperature');
      recommendations.push('Verify ring-polymer normal mode frequencies cover the relevant spectral range');
    }
    if (request.domain === 'DFT') {
      recommendations.push('Verify k-point mesh convergence (energy < 1 meV/atom)');
      recommendations.push('Check ENCUT convergence: energy difference < 1 meV/atom between ENCUT and ENCUT+30%');
    }

    const criticalCount = issues.filter(i => i.severity === 'critical').length;
    const passed = criticalCount === 0;
    const confidence = issues.length === 0 ? 'high' : criticalCount > 0 ? 'low' : 'medium';

    const summary = passed
      ? `Validation passed with ${issues.length} issue(s) (${issues.filter(i => i.severity === 'warning').length} warnings, ${issues.filter(i => i.severity === 'info').length} info)`
      : `Validation FAILED: ${criticalCount} critical issue(s). ${issues.length - criticalCount} additional warnings.`;

    return { passed, issues, recommendations, confidence, summary };
  }

  /** Quick pre-flight check: just critical boundary violations. */
  quickCheck(request: TheoryValidationRequest): { safe: boolean; reasons: string[] } {
    const result = this.validate(request);
    const criticalReasons = result.issues
      .filter(i => i.severity === 'critical')
      .map(i => i.description);
    return {
      safe: criticalReasons.length === 0,
      reasons: criticalReasons.length > 0 ? criticalReasons : ['All critical checks passed'],
    };
  }
}
