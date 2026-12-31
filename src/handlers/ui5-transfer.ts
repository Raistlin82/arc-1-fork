/**
 * Large files of UI5 apps that wait on this instance between two calls: the archive on its way to SAP and the file
 * on its way to the caller (ADR-0019). One of each kind, in a temporary file, for the caller that started it.
 */
import { createHash, randomUUID } from 'node:crypto';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import type { TempFile } from '../adt/temp-file.js';
import type { ServerConfig } from '../server/types.js';

export const MAX_PART_BYTES = 8 * 1024 * 1024;
const IDLE_MS = 15 * 60_000;
const TOTAL_MS = 60 * 60_000;
/** Asked of callers that find the place taken: short, because its holder may finish at any time. */
const RETRY_SECONDS = 30;

export class TransferBusy extends Error {
  readonly retryAfterSeconds = RETRY_SECONDS;
}

/**
 * Who is calling, on which system. The random transfer id already keeps others out; this also refuses an id that
 * leaked. A verified user survives a renewed token; an API key is known only by itself.
 */
export function transferOwner(config: ServerConfig | undefined, auth: AuthInfo | undefined): string {
  const { iss, sub, userName, email } = (auth?.extra ?? {}) as Record<string, unknown>;
  const isJwt = auth?.token?.split('.').length === 3;
  const caller =
    iss && sub ? [iss, sub] : isJwt ? [auth.clientId, userName ?? null, email ?? null] : [auth?.token ?? null];
  return createHash('sha256')
    .update(JSON.stringify([config?.url, config?.client, config?.destinationName, config?.targetId, caller]))
    .digest('base64url');
}

export interface Transfer<T> {
  readonly id: string;
  readonly owner: string;
  readonly file: TempFile;
  readonly data: T;
  readonly startedAt: number;
  /** Last call that named it; attempts of others do not keep it alive. */
  usedAt: number;
  /** Nothing is missing for its caller: another one may take the place. */
  finished: boolean;
}

/** The one place of its kind on this instance, and the one operation at a time that may use it. */
export class TransferPlace<T> {
  private held?: Transfer<T>;
  private running = false;
  private timer?: NodeJS.Timeout;

  constructor(private readonly onCloseError: (error: unknown) => void) {}

  /** Take the place, at once or not at all. The returned function gives it back. */
  enter(owner: string): () => void {
    if (this.running || (this.held && this.held.owner !== owner && !this.held.finished)) {
      throw new TransferBusy('Another transfer or deployment is using this server.');
    }
    this.running = true;
    clearTimeout(this.timer);
    return () => {
      this.running = false;
      // Also with no further call: the disk space comes back when the time is over.
      if (this.held) this.timer = setTimeout(() => void this.drop(), this.remainingMs(this.held)).unref();
    };
  }

  async run<R>(owner: string, work: () => Promise<R>): Promise<R> {
    const leave = this.enter(owner);
    try {
      return await work();
    } finally {
      leave();
    }
  }

  async hold(owner: string, file: TempFile, data: T): Promise<Transfer<T>> {
    await this.drop();
    this.held = { id: randomUUID(), owner, file, data, startedAt: Date.now(), usedAt: Date.now(), finished: false };
    return this.held;
  }

  find(id: string, owner: string): Transfer<T> | undefined {
    const { held } = this;
    if (!held || held.id !== id || held.owner !== owner || this.remainingMs(held) <= 0) return undefined;
    held.usedAt = Date.now();
    return held;
  }

  /** What is held for this caller. Two jobs can share one credential, so finding it is no leave to replace it. */
  heldFor(owner: string): Transfer<T> | undefined {
    const { held } = this;
    return held?.owner === owner && !held.finished && this.remainingMs(held) > 0 ? held : undefined;
  }

  async drop(): Promise<void> {
    const { held } = this;
    this.held = undefined;
    try {
      await held?.file.close();
    } catch (error) {
      this.onCloseError(error);
    }
  }

  expiresInSeconds(transfer: Transfer<T>): number {
    return Math.floor(this.remainingMs(transfer) / 1000);
  }

  private remainingMs(transfer: Transfer<T>): number {
    return Math.max(0, Math.min(transfer.usedAt + IDLE_MS, transfer.startedAt + TOTAL_MS) - Date.now());
  }
}
