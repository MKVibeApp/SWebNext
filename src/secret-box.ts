import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";
export class SecretBox {
  private key: Buffer;
  constructor(secret: string, context: string) {
    this.key = createHash("sha256").update(`${context}:${secret}`).digest();
  }
  seal(value: unknown) {
    const iv = randomBytes(12),
      cipher = createCipheriv("aes-256-gcm", this.key, iv);
    const body = Buffer.concat([
      cipher.update(JSON.stringify(value)),
      cipher.final(),
    ]);
    return [iv, cipher.getAuthTag(), body]
      .map((b) => b.toString("base64"))
      .join(".");
  }
  open(value: string): unknown {
    const [iv, tag, body] = value
      .split(".")
      .map((s) => Buffer.from(s, "base64"));
    const cipher = createDecipheriv("aes-256-gcm", this.key, iv!);
    cipher.setAuthTag(tag!);
    return JSON.parse(
      Buffer.concat([cipher.update(body!), cipher.final()]).toString(),
    );
  }
}
