import type pg from "pg";
import { z } from "zod";
import { ContentError } from "./content.js";
import { permissions, type Permission } from "./permission-types.js";
export { permissions, type Permission } from "./permission-types.js";
export const groupSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    permissions: z.array(z.enum(permissions)).max(permissions.length),
  })
  .strict();
export function routePermission(
  route: string,
  method: string,
): Permission | null {
  const path = route.replace(/^\/api/, "");
  if (path.startsWith("/download-client/queue")) return "queue";
  if (/^\/spots(?:\/[^/]+)?\/(nzb|send)$/.test(path)) return "download";
  if (
    path.startsWith("/publications") ||
    path.endsWith("/withdrawal") ||
    path.endsWith("/repost-data")
  )
    return "publish";
  if (method === "POST" && path.endsWith("/comments")) return "comment";
  if (method === "POST" && /\/(report|usenet-report)$/.test(path))
    return "report";
  if (path.startsWith("/library/filters")) return "filters";
  if (path.startsWith("/settings/api-keys")) return "api";
  if (
    path.startsWith("/spots") ||
    path.startsWith("/library") ||
    path.startsWith("/statistics")
  )
    return "browse";
  return null;
}
export class Permissions {
  constructor(private pool: pg.Pool) {}
  async allowed(userId: number, permission: Permission) {
    const row = (
      await this.pool.query(
        "SELECT a.enabled,a.role,a.security_group,g.permissions FROM owner_account a LEFT JOIN security_groups g ON g.id=a.security_group WHERE a.id=$1",
        [userId],
      )
    ).rows[0];
    return Boolean(
      row?.enabled &&
      (row.role === "admin" ||
        row.security_group === null ||
        row.permissions?.includes(permission)),
    );
  }
  async list() {
    return {
      items: (
        await this.pool.query(
          "SELECT g.*,count(a.id)::int AS members FROM security_groups g LEFT JOIN owner_account a ON a.security_group=g.id GROUP BY g.id ORDER BY lower(g.name),g.id",
        )
      ).rows,
      users: (
        await this.pool.query(
          'SELECT id,username,role,security_group AS "groupId" FROM owner_account ORDER BY lower(username),id',
        )
      ).rows,
    };
  }
  async save(raw: z.infer<typeof groupSchema>, id?: number) {
    const b = groupSchema.parse(raw);
    if (id) {
      const r = await this.pool.query(
        "UPDATE security_groups SET name=$2,permissions=$3 WHERE id=$1 RETURNING id",
        [id, b.name, [...new Set(b.permissions)]],
      );
      if (!r.rowCount) throw new ContentError(404, "Group not found");
      return r.rows[0];
    }
    return (
      await this.pool.query(
        "INSERT INTO security_groups(name,permissions) VALUES($1,$2) RETURNING id",
        [b.name, [...new Set(b.permissions)]],
      )
    ).rows[0];
  }
  async assign(userId: number, groupId: number | null) {
    try {
      const r = await this.pool.query(
        "UPDATE owner_account SET security_group=$2 WHERE id=$1 AND role='user'",
        [userId, groupId],
      );
      if (!r.rowCount)
        throw new ContentError(
          409,
          "Only regular users can be assigned to security groups",
        );
    } catch (e) {
      if ((e as { code?: string }).code === "23503")
        throw new ContentError(404, "Group not found");
      throw e;
    }
  }
  async remove(id: number) {
    try {
      await this.pool.query("DELETE FROM security_groups WHERE id=$1", [id]);
    } catch (e) {
      if ((e as { code?: string }).code === "23503")
        throw new ContentError(
          409,
          "Reassign group members before deleting this group",
        );
      throw e;
    }
  }
}
