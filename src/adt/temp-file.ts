/**
 * A temporary file that cannot outlive its use. It is unlinked as soon as it is open: from then on only this
 * handle reaches it, and the operating system frees it when the handle closes or the process ends, crash included.
 * Its short-lived name says nothing about the content.
 */
import { type FileHandle, mkdtemp, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export class TempFile {
  private written = 0;
  private constructor(private readonly handle: FileHandle) {}

  static async create(): Promise<TempFile> {
    // mkdtemp makes the directory readable by this user only.
    const directory = await mkdtemp(join(tmpdir(), 'arc1-'));
    let handle: FileHandle | undefined;
    try {
      handle = await open(join(directory, 'data'), 'wx+', 0o600);
      await rm(directory, { recursive: true });
      return new TempFile(handle);
    } catch (error) {
      await handle?.close();
      await rm(directory, { recursive: true, force: true });
      throw error;
    }
  }

  get size(): number {
    return this.written;
  }

  /** Add bytes at the end. After a failure (disk full) the file is as it was before. */
  async append(bytes: Uint8Array): Promise<void> {
    let done = 0;
    while (done < bytes.length) {
      const { bytesWritten } = await this.handle.write(bytes, done, bytes.length - done, this.written + done);
      done += bytesWritten;
    }
    // Only now: bytes beyond `written` are never read and the next append overwrites them.
    this.written += bytes.length;
  }

  async read(position: number, length: number): Promise<Buffer> {
    if (position < 0 || length < 0 || position + length > this.written) throw new RangeError('Read outside the file.');
    const buffer = Buffer.alloc(length);
    let filled = 0;
    while (filled < length) {
      const { bytesRead } = await this.handle.read(buffer, filled, length - filled, position + filled);
      if (bytesRead === 0) throw new Error('The temporary file is shorter than expected.');
      filled += bytesRead;
    }
    return buffer;
  }

  /** Bytes from `start` up to `end` (exclusive), in pieces of `pieceBytes`; only the last one can be shorter. */
  async *pieces(start = 0, end = this.written, pieceBytes = 192 * 1024): AsyncGenerator<Buffer> {
    for (let at = start; at < end; at += pieceBytes) yield await this.read(at, Math.min(pieceBytes, end - at));
  }

  async close(): Promise<void> {
    await this.handle.close();
  }
}
