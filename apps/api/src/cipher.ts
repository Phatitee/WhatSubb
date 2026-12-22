import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/** A key setting must decode to 32 bytes (openssl rand -base64 32). */
export function isValidTokenKey(key: string): boolean {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(key)) return false;
  return Buffer.from(key, "base64").length === 32;
}

/**
 * AES-256-GCM sealing of a small secret with a server-side key. `context` ties a sealed value to
 * its owner: it is not stored in the value, and opening with a different one fails.
 */
export class TokenCipher {
  private readonly key: Buffer;

  constructor(keyMaterial: string) {
    const decoded = Buffer.from(keyMaterial, "base64");
    if (decoded.length !== 32) throw new Error("The encryption key must be 32 bytes, base64 encoded");
    this.key = decoded;
  }

  seal(plaintext: string, context?: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    if (context !== undefined) cipher.setAAD(Buffer.from(context, "utf8"));
    const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    return ["v1", iv.toString("base64"), cipher.getAuthTag().toString("base64"), body.toString("base64")].join(".");
  }

  open(sealed: string, context?: string): string {
    const [version, iv, tag, body] = sealed.split(".");
    if (version !== "v1" || !iv || !tag || !body) throw new Error("Unreadable token");
    const decipher = createDecipheriv("aes-256-gcm", this.key, Buffer.from(iv, "base64"));
    if (context !== undefined) decipher.setAAD(Buffer.from(context, "utf8"));
    decipher.setAuthTag(Buffer.from(tag, "base64"));
    return Buffer.concat([decipher.update(Buffer.from(body, "base64")), decipher.final()]).toString("utf8");
  }
}
