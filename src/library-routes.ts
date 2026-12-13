import { smtpSchema, mailPreferenceSchema } from "./notification-mail.js";
import { associationSchema } from "./spot-metadata.js";
import { groupSchema } from "./permissions.js";
import { importClassic, exportClassic } from "./classic-filters.js";
import { centralSettingsSchema } from "./central-blocklist.js";
import { retentionSchema } from "./retention.js";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Installation } from "./installation.js";
import type { SpotRepository } from "./types.js";
import { ContentError } from "./content.js";
const idSchema = z.coerce.number().int().positive();
const filterBody = z
  .object({
    name: z.string().trim().min(1).max(80),
    query: z.record(z.string(), z.union([z.string(), z.number()])),
  })
  .strict();

export function registerLibraryRoutes(
  app: FastifyInstance,
  installation: Installation | undefined,
  repository: SpotRepository,
  querySchema: z.ZodType,
) {
  const store = () => {
    if (!installation)
      throw new ContentError(503, "Library settings unavailable");
    return installation.library;
  };
  const admin = (role: string) => {
    if (role !== "admin")
      throw new ContentError(403, "Administrator access required");
  };
  function filter(value: unknown) {
    const body = filterBody.parse(value);
    // Use exactly the same allowlist/range/category validation as live searches.
    querySchema.parse(body.query);
    const { limit, offset, ...query } = body.query;
    return { name: body.name, query };
  }
  const central = () => {
    if (!installation) throw new ContentError(503, "Settings unavailable");
    return installation.central;
  };
  const mail = () => {
    if (!installation) throw new ContentError(503, "Settings unavailable");
    return installation.mail();
  };
  app.get("/settings/smtp", async (r) => {
    admin(r.currentUser!.role);
    return (await mail()).settings();
  });
  app.put("/settings/smtp", async (r, reply) => {
    admin(r.currentUser!.role);
    await (await mail()).save(smtpSchema.parse(r.body));
    return reply.code(204).send();
  });
  app.get("/settings/notification-email", async (r) =>
    (await mail()).preference(r.currentUser!.id),
  );
  app.put("/settings/notification-email", async (r, reply) => {
    await (
      await mail()
    ).savePreference(r.currentUser!.id, mailPreferenceSchema.parse(r.body));
    return reply.code(204).send();
  });
  const groups = () => {
    if (!installation) throw new ContentError(503, "Settings unavailable");
    return installation.permissions;
  };
  app.get("/settings/groups", async (r) => {
    admin(r.currentUser!.role);
    return groups().list();
  });
  app.post("/settings/groups", async (r) => {
    admin(r.currentUser!.role);
    return groups().save(groupSchema.parse(r.body));
  });
  app.put<{ Params: { id: string } }>("/settings/groups/:id", async (r) => {
    admin(r.currentUser!.role);
    return groups().save(
      groupSchema.parse(r.body),
      idSchema.parse(r.params.id),
    );
  });
  app.delete<{ Params: { id: string } }>(
    "/settings/groups/:id",
    async (r, reply) => {
      admin(r.currentUser!.role);
      await groups().remove(idSchema.parse(r.params.id));
      return reply.code(204).send();
    },
  );
  app.put("/settings/group-member", async (r, reply) => {
    admin(r.currentUser!.role);
    const b = z
      .object({ userId: idSchema, groupId: idSchema.nullable() })
      .strict()
      .parse(r.body);
    await groups().assign(b.userId, b.groupId);
    return reply.code(204).send();
  });
  app.get<{ Params: { messageId: string } }>(
    "/spots/:messageId/external-ids",
    async (r) => {
      if (!installation) throw new ContentError(503, "Settings unavailable");
      if (!(await repository.get(r.params.messageId)))
        throw new ContentError(404, "Post not found");
      return {
        ...(await installation.metadata.get(r.params.messageId)),
        editable: r.currentUser!.role === "admin",
      };
    },
  );
  app.put<{ Params: { messageId: string } }>(
    "/spots/:messageId/external-ids",
    async (r, reply) => {
      admin(r.currentUser!.role);
      if (!installation) throw new ContentError(503, "Settings unavailable");
      if (!(await repository.get(r.params.messageId)))
        throw new ContentError(404, "Post not found");
      await installation.metadata.save(
        r.params.messageId,
        r.currentUser!.id,
        associationSchema.parse(r.body),
      );
      return reply.code(204).send();
    },
  );
  const incoming = () => {
    if (!installation) throw new ContentError(503, "Settings unavailable");
    return installation.incoming;
  };
  app.get("/moderation/incoming", async (r) => {
    admin(r.currentUser!.role);
    const q = z
      .object({
        kind: z.enum(["reports", "notices"]).default("reports"),
        offset: z.coerce.number().int().min(0).max(100000).default(0),
      })
      .strict()
      .parse(r.query);
    return incoming().list(q.kind, q.offset);
  });
  app.put("/moderation/incoming/exception", async (r, reply) => {
    admin(r.currentUser!.role);
    const b = z
      .object({ spotId: z.string().min(1).max(998), allowed: z.boolean() })
      .strict()
      .parse(r.body);
    await incoming().exception(b.spotId, b.allowed, r.currentUser!.id);
    return reply.code(204).send();
  });
  app.get("/spots/:messageId/report-count", async (r) => {
    const { messageId } = z
      .object({ messageId: z.string().max(998) })
      .parse(r.params);
    if (!(await repository.get(messageId)))
      throw new ContentError(404, "Spot not found");
    return incoming().count(messageId);
  });
  app.get("/settings/blocklist", async (r) => {
    admin(r.currentUser!.role);
    return central().status();
  });
  app.put("/settings/blocklist", async (r) => {
    admin(r.currentUser!.role);
    await central().save(centralSettingsSchema.parse(r.body));
    return central().status();
  });
  app.post(
    "/settings/blocklist/refresh",
    { config: { rateLimit: { max: 2, timeWindow: "1 minute" } } },
    async (r) => {
      admin(r.currentUser!.role);
      await central().sync(true);
      return central().status();
    },
  );
  app.get("/settings/blocklist/entries", async (r) => {
    admin(r.currentUser!.role);
    const q = z
      .object({
        offset: z.coerce.number().int().min(0).max(10000).default(0),
        q: z.string().trim().max(200).default(""),
      })
      .strict()
      .parse(r.query);
    return central().entries(q.offset, q.q);
  });
  app.put("/settings/blocklist/exception", async (r, reply) => {
    admin(r.currentUser!.role);
    const b = z
      .object({
        posterKey: z.string().regex(/^[a-f0-9]{64}$/),
        allowed: z.boolean(),
      })
      .strict()
      .parse(r.body);
    await central().exception(b.posterKey, b.allowed);
    return reply.code(204).send();
  });
  const whitelist = () => {
    if (!installation) throw new ContentError(503, "Settings unavailable");
    return installation.whitelist;
  };
  app.get("/settings/whitelist", async (r) => {
    admin(r.currentUser!.role);
    return whitelist().status();
  });
  app.put("/settings/whitelist", async (r) => {
    admin(r.currentUser!.role);
    await whitelist().save(centralSettingsSchema.parse(r.body));
    return whitelist().status();
  });
  app.post(
    "/settings/whitelist/refresh",
    { config: { rateLimit: { max: 2, timeWindow: "1 minute" } } },
    async (r) => {
      admin(r.currentUser!.role);
      await whitelist().sync(true);
      return whitelist().status();
    },
  );
  app.get("/settings/whitelist/entries", async (r) => {
    admin(r.currentUser!.role);
    const q = z
      .object({
        offset: z.coerce.number().int().min(0).max(10000).default(0),
        q: z.string().trim().max(200).default(""),
      })
      .strict()
      .parse(r.query);
    return whitelist().entries(q.offset, q.q);
  });
  app.put("/settings/whitelist/exception", async (r, reply) => {
    admin(r.currentUser!.role);
    const b = z
      .object({
        posterKey: z.string().regex(/^[a-f0-9]{64}$/),
        allowed: z.boolean(),
      })
      .strict()
      .parse(r.body);
    await whitelist().exception(b.posterKey, b.allowed);
    return reply.code(204).send();
  });
  app.get("/settings/retention", async (r) => {
    admin(r.currentUser!.role);
    if (!installation) throw new ContentError(503, "Settings unavailable");
    return installation.retention.status();
  });
  app.post("/settings/retention/preview", async (r) => {
    admin(r.currentUser!.role);
    if (!installation) throw new ContentError(503, "Settings unavailable");
    return installation.retention.preview(retentionSchema.parse(r.body));
  });
  app.put("/settings/retention", async (r, reply) => {
    admin(r.currentUser!.role);
    if (!installation) throw new ContentError(503, "Settings unavailable");
    await installation.retention.save(retentionSchema.parse(r.body));
    return reply.code(204).send();
  });
  app.get("/library/downloads", async (r) => {
    const params = z
      .object({
        q: z.string().trim().max(200).optional(),
        offset: z.coerce.number().int().min(0).max(100000).default(0),
        section: z.enum(["library", "erotica"]).default("library"),
      })
      .strict()
      .parse(r.query);
    return repository.list({
      userId: r.currentUser!.id,
      state: "downloaded",
      sort: "downloaded",
      direction: "desc",
      q: params.q || undefined,
      offset: params.offset,
      limit: 50,
      ...(params.section === "erotica"
        ? { category: 0, subcategories: ["z3"] }
        : {}),
    });
  });
  app.get("/library/statistics", async (r) => {
    const { days } = z
      .object({
        days: z.coerce
          .number()
          .refine((n) => [7, 30, 90].includes(n))
          .default(30),
      })
      .strict()
      .parse(r.query);
    return store().statistics(r.currentUser!.id, days);
  });
  app.get("/library/unread", async (r) =>
    store().unreadCounts(r.currentUser!.id),
  );
  const notifications = () => {
    if (!installation) throw new ContentError(503, "Settings unavailable");
    return installation.notifications;
  };
  app.get("/library/notifications", async (r) => {
    const q = z
      .object({ offset: z.coerce.number().int().min(0).max(10000).default(0) })
      .strict()
      .parse(r.query);
    return notifications().list(r.currentUser!.id, q.offset);
  });
  app.put("/library/notifications/read", async (r, reply) => {
    const b = z
      .object({ id: z.coerce.number().int().positive().optional() })
      .strict()
      .parse(r.body);
    await notifications().read(r.currentUser!.id, b.id);
    return reply.code(204).send();
  });
  app.put<{ Params: { id: string } }>(
    "/library/filters/:id/notifications",
    async (r, reply) => {
      const b = z.object({ enabled: z.boolean() }).strict().parse(r.body);
      await notifications().enable(
        r.currentUser!.id,
        idSchema.parse(r.params.id),
        b.enabled,
      );
      return reply.code(204).send();
    },
  );
  app.get("/library/filters", async (r) => ({
    items: await store().filters(r.currentUser!.id),
  }));
  app.get("/library/filters/export.xml", async (r, reply) =>
    reply
      .type("application/xml")
      .header(
        "Content-Disposition",
        'attachment; filename="swebnext-filters.xml"',
      )
      .send(exportClassic(await store().filters(r.currentUser!.id))),
  );
  app.post(
    "/library/filters/import.xml",
    { bodyLimit: 512 * 1024 },
    async (r) => {
      const body = z
        .object({ xml: z.string().max(256 * 1024) })
        .strict()
        .parse(r.body);
      return store().importFilters(
        r.currentUser!.id,
        importClassic(body.xml).map(filter),
      );
    },
  );
  app.get("/library/filters/export", async (r, reply) => {
    const items = await store().filters(r.currentUser!.id);
    return reply
      .header(
        "Content-Disposition",
        'attachment; filename="swebnext-filters.json"',
      )
      .send({
        format: "swebnext-filters",
        version: 1,
        items: items.map(({ name, query }) => ({ name, query })),
      });
  });
  app.post("/library/filters/import", { bodyLimit: 256 * 1024 }, async (r) => {
    const body = z
      .object({
        format: z.literal("swebnext-filters"),
        version: z.literal(1),
        items: z.array(filterBody).max(100),
      })
      .strict()
      .parse(r.body);
    const items = body.items.map(filter);
    return store().importFilters(r.currentUser!.id, items);
  });
  app.post("/library/filters", async (r, reply) => {
    const body = filter(r.body);
    return reply
      .code(201)
      .send(await store().saveFilter(r.currentUser!.id, body.name, body.query));
  });
  app.put<{ Params: { id: string } }>("/library/filters/:id", async (r) => {
    const body = filter(r.body);
    return store().saveFilter(
      r.currentUser!.id,
      body.name,
      body.query,
      idSchema.parse(r.params.id),
    );
  });
  app.delete<{ Params: { id: string } }>(
    "/library/filters/:id",
    async (r, reply) => {
      await store().deleteFilter(
        r.currentUser!.id,
        idSchema.parse(r.params.id),
      );
      return reply.code(204).send();
    },
  );
  app.post("/library/visit", async (r) => store().visit(r.currentUser!.id));
  app.post("/library/action", async (r, reply) => {
    const { action } = z
      .object({ action: z.enum(["read-all", "clear-downloads"]) })
      .strict()
      .parse(r.body);
    await store().action(r.currentUser!.id, action);
    return reply.code(204).send();
  });
  app.get("/library/identity-blocks", async (r) => ({
    items: await store().identityBlocks(r.currentUser!.id),
  }));
  app.post("/library/identity-blocks", async (r, reply) => {
    const { messageId } = z
      .object({ messageId: z.string().min(3).max(998) })
      .strict()
      .parse(r.body);
    if (!(await repository.get(messageId)))
      throw new ContentError(404, "Spot not found");
    await store().blockIdentity(r.currentUser!.id, messageId);
    return reply.code(204).send();
  });
  app.delete<{ Params: { key: string } }>(
    "/library/identity-blocks/:key",
    async (r, reply) => {
      await store().unblockIdentity(
        r.currentUser!.id,
        z
          .string()
          .regex(/^[a-f0-9]{64}$/)
          .parse(r.params.key),
      );
      return reply.code(204).send();
    },
  );
  app.get("/library/blocks", async (r) => ({
    items: await store().blocks(r.currentUser!.id),
  }));
  app.put("/library/blocks", async (r, reply) => {
    const { poster, blocked } = z
      .object({
        poster: z.string().trim().min(1).max(200),
        blocked: z.boolean(),
      })
      .strict()
      .parse(r.body);
    await store().block(r.currentUser!.id, poster, blocked);
    return reply.code(204).send();
  });
  app.post<{ Params: { messageId: string } }>(
    "/spots/:messageId/report",
    async (r, reply) => {
      const { reason } = z
        .object({ reason: z.string().trim().min(3).max(2000) })
        .strict()
        .parse(r.body);
      if (!(await repository.get(r.params.messageId)))
        throw new ContentError(404, "Spot not found");
      await store().report(r.currentUser!.id, r.params.messageId, reason);
      return reply.code(204).send();
    },
  );
  app.get("/moderation/log", async (r) => {
    admin(r.currentUser!.role);
    const params = z
      .object({
        offset: z.coerce.number().int().min(0).max(100000).default(0),
        action: z.enum(["hide", "restore", "dismiss"]).optional(),
      })
      .strict()
      .parse(r.query);
    return store().moderationLog(params.offset, params.action);
  });
  app.get("/moderation/reports", async (r) => {
    admin(r.currentUser!.role);
    const { status, offset } = z
      .object({
        status: z.enum(["open", "resolved"]).default("open"),
        offset: z.coerce.number().int().min(0).max(100000).default(0),
      })
      .strict()
      .parse(r.query);
    return { items: await store().reports(status, offset) };
  });
  app.put<{ Params: { id: string } }>(
    "/moderation/reports/:id",
    async (r, reply) => {
      admin(r.currentUser!.role);
      const { action } = z
        .object({ action: z.enum(["hide", "dismiss", "restore"]) })
        .strict()
        .parse(r.body);
      await store().resolve(
        r.currentUser!.id,
        idSchema.parse(r.params.id),
        action,
      );
      return reply.code(204).send();
    },
  );
}
