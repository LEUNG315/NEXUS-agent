import { describe, it, expect } from 'vitest';
import {
  getStageConstraints, isToolPermittedInStage, nextResearchStage,
  getStagePipelineProgress, RESEARCH_STAGES,
} from './ResearchStageMachine.js';
import type { ResearchStage } from './ResearchStageMachine.js';

describe('ResearchStageMachine', () => {
  describe('RESEARCH_STAGES', () => {
    it('defines all 7 stages', () => {
      const stages: ResearchStage[] = ['baseline_reproduction', 'parameter_sweep', 'ablation', 'analysis', 'paper_writing', 'review', 'archive'];
      for (const s of stages) {
        expect(RESEARCH_STAGES[s]).toBeDefined();
      }
    });
  });

  describe('getStageConstraints', () => {
    it('baseline_reproduction allows writes but limits to 3 files', () => {
      const c = getStageConstraints('baseline_reproduction');
      expect(c.blockWrites).toBe(false);
      expect(c.maxFilesPerTurn).toBe(3);
      expect(c.requireExperimentRecord).toBe(true);
    });

    it('parameter_sweep restricts to 1 file change per turn', () => {
      const c = getStageConstraints('parameter_sweep');
      expect(c.maxFilesPerTurn).toBe(1);
      expect(c.allowedTools).not.toContain('write');
    });

    it('analysis blocks all writes and requires charts', () => {
      const c = getStageConstraints('analysis');
      expect(c.blockWrites).toBe(true);
      expect(c.maxFilesPerTurn).toBe(0);
      expect(c.requireChartSummary).toBe(true);
    });

    it('review is read-only', () => {
      const c = getStageConstraints('review');
      expect(c.blockWrites).toBe(true);
      expect(c.allowedTools).toEqual(['bash']);
    });

    it('paper_writing allows up to 5 files', () => {
      const c = getStageConstraints('paper_writing');
      expect(c.maxFilesPerTurn).toBe(5);
    });
  });

  describe('isToolPermittedInStage', () => {
    it('read-only tools always permitted', () => {
      for (const stage of Object.keys(RESEARCH_STAGES) as ResearchStage[]) {
        expect(isToolPermittedInStage(stage, 'file-read')).toBe(true);
        expect(isToolPermittedInStage(stage, 'grep')).toBe(true);
        expect(isToolPermittedInStage(stage, 'glob')).toBe(true);
      }
    });

    it('write tool blocked in analysis and review', () => {
      expect(isToolPermittedInStage('analysis', 'write')).toBe(false);
      expect(isToolPermittedInStage('review', 'write')).toBe(false);
    });

    it('write tool permitted in baseline_reproduction and paper_writing', () => {
      expect(isToolPermittedInStage('baseline_reproduction', 'write')).toBe(true);
      expect(isToolPermittedInStage('paper_writing', 'write')).toBe(true);
    });

    it('write tool not permitted in parameter_sweep', () => {
      expect(isToolPermittedInStage('parameter_sweep', 'write')).toBe(false);
    });
  });

  describe('nextResearchStage', () => {
    it('returns next stage in pipeline', () => {
      expect(nextResearchStage('baseline_reproduction')).toBe('parameter_sweep');
      expect(nextResearchStage('parameter_sweep')).toBe('ablation');
      expect(nextResearchStage('ablation')).toBe('analysis');
      expect(nextResearchStage('analysis')).toBe('paper_writing');
      expect(nextResearchStage('paper_writing')).toBe('review');
      expect(nextResearchStage('review')).toBe('archive');
    });

    it('returns null for the last stage', () => {
      expect(nextResearchStage('archive')).toBeNull();
    });
  });

  describe('getStagePipelineProgress', () => {
    it('shows completed stages with checkmarks and future stages with circles', () => {
      const progress = getStagePipelineProgress('parameter_sweep');
      expect(progress).toContain('✓Baseline');
      expect(progress).toContain('[Sweep]');
      expect(progress).toContain('○Ablation');
    });

    it('shows all as circles at the first stage', () => {
      const progress = getStagePipelineProgress('baseline_reproduction');
      expect(progress).toContain('[Baseline]');
      expect(progress).not.toContain('✓Baseline');
      expect(progress).toContain('○Sweep');
    });

    it('shows all as checkmarks at the last stage', () => {
      const progress = getStagePipelineProgress('archive');
      expect(progress).toContain('✓Baseline');
      expect(progress).toContain('✓Sweep');
      expect(progress).toContain('[Archive]');
    });
  });
});
