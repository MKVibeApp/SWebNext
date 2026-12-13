import { ContentError } from "./content.js";
import { randomBytes, createHash } from "node:crypto";
import type pg from "pg";
export interface ApiKeyInfo {
  id: number;
  name: string;
  createdAt: string;
  prefix: string;
}
export interface ApiKeyProvider {
  list(userId?: number): Promise<ApiKeyInfo[]>;
  create(name: string, userId?: number): Promise<ApiKeyInfo & { key: string }>;
  revoke(id: number, userId?: number): Promise<boolean>;
  authenticate(key: string): Promise<boolean>;
  userId?(key: string): Promise<number | null>;
}
export class ApiKeys implements ApiKeyProvider {
  constructor(private pool: pg.Pool) {}
  async list(userId = 1) {
    return (
      await this.pool.query<ApiKeyInfo>(
        'SELECT id,name,created_at::text AS "createdAt",prefix FROM api_keys WHERE user_id=$1 ORDER BY id DESC',
        [userId],
      )
    ).rows;
  }
  async create(name: string, userId = 1) {
    const key = randomBytes(32).toString("hex"),
      hash = createHash("sha256").update(key).digest("hex");
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(734925)");
      const user = (
        await client.query(
          "SELECT enabled FROM owner_account WHERE id=$1 FOR UPDATE",
          [userId],
        )
      ).rows[0];
      if (!user?.enabled) throw new ContentError(403, "Account unavailable");
      if (
        Number(
          (
            await client.query(
              "SELECT count(*) FROM api_keys WHERE user_id=$1",
              [userId],
            )
          ).rows[0].count,
        ) >= 20
      )
        throw new ContentError(
          409,
          "Revoke an existing API key before creating another",
        );
      const result = await client.query<ApiKeyInfo>(
        'INSERT INTO api_keys(name,key_hash,prefix,user_id) VALUES($1,$2,$3,$4) RETURNING id,name,created_at::text AS "createdAt",prefix',
        [name, hash, key.slice(0, 8), userId],
      );
      await client.query("COMMIT");
      return { ...result.rows[0]!, key };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
  async revoke(id: number, userId = 1) {
    return Boolean(
      (
        await this.pool.query(
          "DELETE FROM api_keys WHERE id=$1 AND user_id=$2",
          [id, userId],
        )
      ).rowCount,
    );
  }
  async userId(key: string): Promise<number | null> {
    if (!/^[a-f0-9]{64}$/.test(key)) return null;
    const result = await this.pool.query<{ user_id: number }>(
      "SELECT k.user_id FROM api_keys k JOIN owner_account u ON u.id=k.user_id WHERE k.key_hash=$1 AND u.enabled",
      [createHash("sha256").update(key).digest("hex")],
    );
    return result.rows[0]?.user_id ?? null;
  }
  async authenticate(key: string) {
    return (await this.userId(key)) !== null;
  }
}
