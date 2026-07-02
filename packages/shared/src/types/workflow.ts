export interface WorkflowDefinition {
  id: string;
  name: string;
  description: string;
  steps: WorkflowStep[];
}

export interface WorkflowStep {
  id: string;
  instruction: string;
  expectedOutput: string;
  tools?: string[]; // tool names this step can use
  dependsOn?: string[]; // step IDs this step depends on
}

export interface WorkflowContext {
  sessionId: string;
  providerId: string;
  modelId: string;
  variables: Record<string, string>;
  messages: Array<{ role: string; content: string }>;
}

export type WorkflowEvent =
  | { type: 'step-start'; stepId: string; instruction: string }
  | { type: 'step-output'; stepId: string; output: string }
  | { type: 'step-error'; stepId: string; error: string }
  | { type: 'workflow-done'; summary: string }
  | { type: 'workflow-error'; error: string };
