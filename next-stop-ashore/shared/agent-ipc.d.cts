import type { EventEmitter } from 'node:events';

export class AgentIpcServer extends EventEmitter {
  constructor(options: {
    endpoint: string;
    token: string;
    accountId: string;
    dispatch: (method: string, params: Record<string, unknown>) => Promise<unknown> | unknown;
  });
  listen(): Promise<unknown>;
  sendEvent(name: string, payload?: unknown): boolean;
  close(): Promise<void>;
}

export class AgentIpcClient extends EventEmitter {
  constructor(options: {
    endpoint: string;
    token: string;
    accountId?: string;
    timeoutMs?: number;
  });
  connect(): Promise<void>;
  request(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<unknown>;
  close(): void;
  readonly connected: boolean;
}
