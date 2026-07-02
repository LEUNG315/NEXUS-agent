export interface Plan {
  id: string;
  title: string;
  task: string;
  steps: PlanStep[];
  createdAt: string;
  updatedAt: string;
  status: 'draft' | 'approved' | 'executing' | 'completed' | 'rejected';
}

export interface PlanStep {
  id: string;
  description: string;
  files: string[];
  status: 'pending' | 'in_progress' | 'completed' | 'skipped';
}
