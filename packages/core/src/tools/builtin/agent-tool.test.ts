import { describe, it, expect } from 'vitest';
import { agentTool } from './agent.js';

describe('agentTool', () => {
  // --- Happy path ---

  it('returns a note with agent type and prompt', async () => {
    const result = await agentTool.handler({
      type: 'explore',
      prompt: 'Find all test files',
    });

    expect(result.error).toBeUndefined();
    const output = JSON.parse(result.output);
    expect(output.note).toContain('Agent tool invoked');
    expect(output.type).toBe('explore');
    expect(output.prompt).toBe('Find all test files');
    expect(output.runInBackground).toBe(false);
  });

  it('handles the executor agent type', async () => {
    const result = await agentTool.handler({
      type: 'executor',
      prompt: 'Implement the login page',
    });

    const output = JSON.parse(result.output);
    expect(output.type).toBe('executor');
    expect(output.prompt).toBe('Implement the login page');
  });

  it('handles the code-reviewer agent type', async () => {
    const result = await agentTool.handler({
      type: 'code-reviewer',
      prompt: 'Review PR #42',
    });

    const output = JSON.parse(result.output);
    expect(output.type).toBe('code-reviewer');
  });

  it('handles the plan agent type', async () => {
    const result = await agentTool.handler({
      type: 'plan',
      prompt: 'Plan the database migration',
    });

    const output = JSON.parse(result.output);
    expect(output.type).toBe('plan');
  });

  it('handles the debugger agent type', async () => {
    const result = await agentTool.handler({
      type: 'debugger',
      prompt: 'Debug the crash on startup',
    });

    const output = JSON.parse(result.output);
    expect(output.type).toBe('debugger');
  });

  it('handles the general-purpose agent type', async () => {
    const result = await agentTool.handler({
      type: 'general-purpose',
      prompt: 'Do a comprehensive analysis',
    });

    const output = JSON.parse(result.output);
    expect(output.type).toBe('general-purpose');
  });

  // --- Background mode ---

  it('returns runInBackground: true when requested', async () => {
    const result = await agentTool.handler({
      type: 'executor',
      prompt: 'Long running task',
      runInBackground: true,
    });

    const output = JSON.parse(result.output);
    expect(output.runInBackground).toBe(true);
  });

  it('defaults runInBackground to false when not specified', async () => {
    const result = await agentTool.handler({
      type: 'explore',
      prompt: 'Quick search',
    });

    const output = JSON.parse(result.output);
    expect(output.runInBackground).toBe(false);
  });

  // --- Model override ---

  it('accepts model override parameter', async () => {
    const result = await agentTool.handler({
      type: 'executor',
      prompt: 'Do something',
      model: 'opus',
    });

    const output = JSON.parse(result.output);
    // model is passed as part of args but the handler doesn't use it directly;
    // it returns whatever was passed in the prompt
    expect(output.prompt).toBe('Do something');
  });

  // --- Edge cases ---

  it('handles empty prompt gracefully', async () => {
    const result = await agentTool.handler({
      type: 'general-purpose',
      prompt: '',
    });

    expect(result.error).toBeUndefined();
    const output = JSON.parse(result.output);
    expect(output.prompt).toBe('');
    expect(output.type).toBe('general-purpose');
  });

  it('handles the note field being present in all responses', async () => {
    const allTypes = ['explore', 'executor', 'code-reviewer', 'plan', 'debugger', 'general-purpose'];

    for (const type of allTypes) {
      const result = await agentTool.handler({
        type,
        prompt: 'test prompt',
      });

      expect(result.error).toBeUndefined();
      const output = JSON.parse(result.output);
      expect(output.note).toBe('Agent tool invoked. Full agent output will be streamed separately.');
    }
  });
});
