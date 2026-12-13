import type pg from "pg";
import { z } from "zod";
export const associationSchema = z
  .object({
    family: z.enum(["movie", "tv"]),
    ids: z
      .object({
        imdbid: z
          .string()
          .regex(/^(?:tt)?\d{5,12}$/)
          .optional(),
        tmdbid: z
          .string()
          .regex(/^[1-9]\d{0,11}$/)
          .optional(),
        tvdbid: z
          .string()
          .regex(/^[1-9]\d{0,11}$/)
          .optional(),
        tvmazeid: z
          .string()
          .regex(/^[1-9]\d{0,11}$/)
          .optional(),
        rid: z
          .string()
          .regex(/^[1-9]\d{0,11}$/)
          .optional(),
      })
      .strict(),
  })
  .strict();
export class SpotMetadata {
  constructor(private pool: pg.Pool) {}
  async get(id: string) {
    return {
      items: (
        await this.pool.query(
          'SELECT family,provider,external_id AS "externalId",updated_at AS "updatedAt" FROM spot_metadata WHERE spot_id=$1 ORDER BY family,provider',
          [id],
        )
      ).rows,
    };
  }
  async save(
    id: string,
    adminId: number,
    raw: z.infer<typeof associationSchema>,
  ) {
    const b = associationSchema.parse(raw),
      c = await this.pool.connect();
    try {
      await c.query("BEGIN");
      await c.query(
        "SELECT message_id FROM spots WHERE message_id=$1 FOR UPDATE",
        [id],
      );
      await c.query(
        "DELETE FROM spot_metadata WHERE spot_id=$1 AND family=$2",
        [id, b.family],
      );
      for (const [provider, value] of Object.entries(b.ids)) {
        await c.query(
          "INSERT INTO spot_metadata(spot_id,family,provider,external_id,admin_id) VALUES($1,$2,$3,$4,$5)",
          [id, b.family, provider, value.replace(/^tt/, ""), adminId],
        );
      }
      await c.query("COMMIT");
    } catch (e) {
      await c.query("ROLLBACK");
      throw e;
    } finally {
      c.release();
    }
  }
}
