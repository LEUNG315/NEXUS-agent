// Sandbox Layer — Docker isolation, Git snapshots, circuit breakers, HITL gateway
// Phase 9 of the Nexus architecture plan.

export { DockerRuntime } from './DockerRuntime.js';
export type { DockerRunResult, DockerContainerInfo } from './DockerRuntime.js';

export { GitTimeMachine } from './GitTimeMachine.js';
export type { GitSnapshot } from './GitTimeMachine.js';

export { SandboxRunner } from './SandboxRunner.js';
export type { SandboxRunResult } from './SandboxRunner.js';

export { TestRunner } from './sensors/TestRunner.js';
export type { TestRunnerResult } from './sensors/TestRunner.js';

export { NumericalWatchdog } from './sensors/NumericalWatchdog.js';
export type { WatchdogConfig, WatchdogResult } from './sensors/NumericalWatchdog.js';

export { CircuitBreaker } from './CircuitBreaker.js';
export type { BreakerState } from './CircuitBreaker.js';

export { HITLGateway } from './HITLGateway.js';
export type { HITLApprovalRequest, HITLApprovalResult } from './HITLGateway.js';
