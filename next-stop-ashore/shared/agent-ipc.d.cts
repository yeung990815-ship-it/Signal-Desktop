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
