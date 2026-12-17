import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

export interface DocumentStorage {
  readonly kind: "local" | "memory" | "s3";
  put(key: string, data: Buffer, mimeType: string): Promise<void>;
  get(key: string): Promise<Buffer | null>;
  delete(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
}

const SAFE_KEY_RE = /^[a-zA-Z0-9/_-]{1,512}$/;

export function assertSafeStorageKey(key: string): void {
  if (!SAFE_KEY_RE.test(key) || key.includes("..") || key.startsWith("/")) {
    throw new Error("Invalid storage key");
  }
}

export function buildStorageKey(accountId: string, documentId: string): string {
  return `accounts/${accountId}/documents/${documentId}`;
}

export class LocalDiskDocumentStorage implements DocumentStorage {
  readonly kind = "local" as const;
  private readonly baseDir: string;

  constructor(baseDir: string) {
    this.baseDir = resolve(baseDir);
  }

  private resolvePath(key: string): string {
    assertSafeStorageKey(key);
    const full = resolve(this.baseDir, key);
    if (!full.startsWith(this.baseDir + "/") && full !== this.baseDir) {
      throw new Error("Storage path traversal rejected");
    }
    return full;
  }

  async put(key: string, data: Buffer, _mimeType: string): Promise<void> {
    const target = this.resolvePath(key);
    const dir = dirname(target);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const tempPath = join(dir, `.tmp-${randomBytes(8).toString("hex")}`);
    await writeFile(tempPath, data, { mode: 0o600 });
    await rename(tempPath, target);
  }

  async get(key: string): Promise<Buffer | null> {
    const target = this.resolvePath(key);
    try {
      return await readFile(target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  async delete(key: string): Promise<void> {
    const target = this.resolvePath(key);
    try {
      await unlink(target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
  }

  async exists(key: string): Promise<boolean> {
    const target = this.resolvePath(key);
    try {
      await stat(target);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
  }
}

export class MemoryDocumentStorage implements DocumentStorage {
  readonly kind = "memory" as const;
  private readonly files = new Map<string, Buffer>();

  async put(key: string, data: Buffer, _mimeType: string): Promise<void> {
    assertSafeStorageKey(key);
    this.files.set(key, Buffer.from(data));
  }

  async get(key: string): Promise<Buffer | null> {
    assertSafeStorageKey(key);
    const buf = this.files.get(key);
    return buf ? Buffer.from(buf) : null;
  }

  async delete(key: string): Promise<void> {
    assertSafeStorageKey(key);
    this.files.delete(key);
  }

  async exists(key: string): Promise<boolean> {
    assertSafeStorageKey(key);
    return this.files.has(key);
  }

  size(): number {
    return this.files.size;
  }
}

export function documentStorageFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): DocumentStorage {
  const driver = (env.RECEIPT_STORAGE_DRIVER ?? "local").trim().toLowerCase();
  if (driver === "memory") {
    return new MemoryDocumentStorage();
  }
  if (driver === "local") {
    const dir = env.RECEIPT_STORAGE_DIR?.trim() || resolve(".data/receipts");
    return new LocalDiskDocumentStorage(dir);
  }
  if (driver === "s3" || driver === "r2") {
    throw new Error(
      "S3/R2 storage driver requires an S3/R2 bucket adapter configured with RECEIPT_S3_BUCKET, RECEIPT_S3_ENDPOINT, RECEIPT_S3_ACCESS_KEY_ID, and RECEIPT_S3_SECRET_ACCESS_KEY.",
    );
  }
  throw new Error(`Unsupported RECEIPT_STORAGE_DRIVER: ${driver}`);
}
