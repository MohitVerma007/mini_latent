import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Readable } from 'node:stream';
import { noOpFaultPoints, type FaultPoints } from '../db/faultPoints.js';

export interface BlobPutResult {
  path: string;
  sha256: string;
  bytes: number;
}

export class BlobSizeLimitError extends Error {
  constructor(readonly maxBytes: number) {
    super(`Chunk exceeds maximum size of ${maxBytes} bytes`);
    this.name = 'BlobSizeLimitError';
  }
}

type ByteSource = AsyncIterable<Uint8Array> | Readable;

export class BlobStore {
  constructor(
    private readonly dataDir: string,
    private readonly maxChunkBytes: number,
    private readonly faultPoints: FaultPoints = noOpFaultPoints,
  ) {
    if (!Number.isSafeInteger(maxChunkBytes) || maxChunkBytes < 1) {
      throw new RangeError('maxChunkBytes must be a positive safe integer');
    }
  }

  async put(source: ByteSource, finalPath: string): Promise<BlobPutResult> {
    const tempDir = join(this.dataDir, 'tmp');
    const tempPath = join(tempDir, randomUUID());
    await mkdir(tempDir, { recursive: true });
    await mkdir(dirname(finalPath), { recursive: true });

    let tempHandle: Awaited<ReturnType<typeof open>> | undefined;
    let tempExists = false;
    const hash = createHash('sha256');
    let bytes = 0;
    try {
      tempHandle = await open(tempPath, 'wx', 0o600);
      tempExists = true;
      for await (const chunk of source) {
        if (!(chunk instanceof Uint8Array))
          throw new TypeError('Blob source must yield byte chunks');
        bytes += chunk.byteLength;
        if (bytes > this.maxChunkBytes)
          throw new BlobSizeLimitError(this.maxChunkBytes);
        hash.update(chunk);
        let offset = 0;
        while (offset < chunk.byteLength) {
          const { bytesWritten } = await tempHandle.write(
            chunk,
            offset,
            chunk.byteLength - offset,
          );
          if (bytesWritten === 0)
            throw new Error('Unable to make progress writing blob');
          offset += bytesWritten;
        }
      }
      await tempHandle.sync();
      await tempHandle.close();
      tempHandle = undefined;

      this.faultPoints.hit('afterTmpWrite');
      await rename(tempPath, finalPath);
      tempExists = false;
      this.faultPoints.hit('afterRename');
      await this.syncDirectory(dirname(finalPath));

      return { path: finalPath, sha256: hash.digest('hex'), bytes };
    } catch (error) {
      if (tempHandle) await tempHandle.close().catch(() => undefined);
      if (tempExists)
        await rm(tempPath, { force: true }).catch(() => undefined);
      // A renamed blob is an orphan if a later durability step fails; startup reconciliation removes it.
      throw error;
    }
  }

  async readRange(path: string, start: number, len: number): Promise<Buffer> {
    if (
      !Number.isSafeInteger(start) ||
      start < 0 ||
      !Number.isSafeInteger(len) ||
      len < 0
    ) {
      throw new RangeError('start and len must be non-negative safe integers');
    }
    const handle = await open(path, 'r');
    try {
      const result = Buffer.alloc(len);
      let bytesRead = 0;
      while (bytesRead < len) {
        const read = await handle.read(
          result,
          bytesRead,
          len - bytesRead,
          start + bytesRead,
        );
        if (read.bytesRead === 0) break;
        bytesRead += read.bytesRead;
      }
      return bytesRead === len ? result : result.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }
  }

  private async syncDirectory(path: string): Promise<void> {
    let directory: Awaited<ReturnType<typeof open>>;
    try {
      directory = await open(path, 'r');
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (
        process.platform === 'win32' &&
        ['EACCES', 'EINVAL', 'EISDIR', 'EPERM'].includes(code ?? '')
      )
        return;
      throw error;
    }
    try {
      try {
        await directory.sync();
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (
          process.platform !== 'win32' ||
          !['EACCES', 'EINVAL', 'EISDIR', 'EPERM'].includes(code ?? '')
        )
          throw error;
      }
    } finally {
      await directory.close();
    }
  }
}
