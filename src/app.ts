import { registerOidc, startSession } from "./oidc.js";
import { posterIdentity } from "./spotnet.js";
import { publicParts } from "./posting.js";
import { routePermission } from "./permissions.js";
import { spotQuerySchema as query } from "./search-query.js";
import type { SpamReports } from "./spam-reports.js";
import type { SpotPublications } from "./spot-publication.js";
import { registerPostingRoutes } from "./posting-routes.js";
import type { PostingService } from "./posting.js";
import { queueActionSchema } from "./download-queue.js";
import { languages } from "./languages.js";
import { mergeNzbs, MAX_NZB_BYTES } from "./nzb.js";
import { MetadataSettings, metadataSchema } from "./metadata.js";
import { registerLibraryRoutes } from "./library-routes.js";
import { DownloadClient, downloadClientSchema } from "./download-client.js";
import {
  Installation,
  setupSchema,
  generalSchema,
  accountSchema,
  userCreateSchema,
  userUpdateSchema,
  type UserAccount,
} from "./installation.js";
import { registerNewznab, type NewznabServices } from "./newznab.js";
import {
  cacheSettingsSchema,
  type CacheSettingsProvider,
} from "./cache-settings.js";
import {
  nntpSettingsSchema,
  type NntpSettingsProvider,
} from "./nntp-settings.js";
import Fastify from "fastify";
import secureSession from "@fastify/secure-session";
import rateLimit from "@fastify/rate-limit";
import fastifyStatic from "@fastify/static";
import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { retrievalDateSchema, type WebConfig } from "./config.js";
import type { SpotRepository, SpotContentProvider } from "./types.js";
import { ContentError } from "./content.js";

declare module "fastify" {
  interface FastifyRequest {
    currentUser: UserAccount | null;
  }
}
declare module "@fastify/secure-session" {
  interface SessionData {
    username: string;
    version: number;
    userId: number;
  }
}
const credentials = z
  .object({
    username: z.string().min(1).max(200),
    password: z.string().min(1).max(1024),
  })
  .strict();
const digest = (input: string) => createHash("sha256").update(input).digest();

export async function buildApp(
  repository: SpotRepository,
  config: WebConfig,
  staticRoot?: string,
  logging = false,
  content?: SpotContentProvider,
  nntpSettings?: NntpSettingsProvider,
  cacheSettings?: CacheSettingsProvider,
  newznab?: NewznabServices,
  installation?: Installation,
  downloadClient?: DownloadClient,
  metadataSettings?: MetadataSettings,
  posting?: PostingService,
  publications?: SpotPublications,
  spamReports?: SpamReports,
  withdrawals?: SpamReports,
) {
  const app = Fastify({
    logger: logging
      ? {
          redact: [
            "req.url",
            "req.headers.cookie",
            "req.headers.authorization",
            "req.headers.x-api-key",
          ],
        }
      : false,
    bodyLimit: 16384,
  });
  app.decorateRequest("currentUser", null);
  await app.register(secureSession, {
    key: digest(config.SESSION_SECRET),
    cookieName: "swebnext",
    expiry: 43200,
    cookie: {
      path: "/",
      httpOnly: true,
      sameSite: "strict",
      secure: config.COOKIE_SECURE,
      maxAge: 43200,
    },
  });
  await app.register(rateLimit, {
    max: 300,
    timeWindow: "1 minute",
    errorResponseBuilder: () => ({
      statusCode: 429,
      error: "Too many requests",
    }),
  });
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof ContentError)
      return reply.code(error.statusCode).send({ error: error.message });
    if (error instanceof z.ZodError)
      return reply.code(400).send({ error: "Invalid request" });
    const code =
      typeof error === "object" && error !== null && "statusCode" in error
        ? error.statusCode
        : undefined;
    const status =
      typeof code === "number" && code >= 400 && code < 500 ? code : 500;
    if (status === 500) request.log.error(error, "Request failed");
    return reply.code(status).send({
      error:
        status === 500
          ? "Internal server error"
          : status === 429
            ? "Too many requests"
            : "Invalid request",
    });
  });
  app.addHook("onRequest", async (request, reply) => {
    if (
      ["POST", "PUT", "PATCH", "DELETE"].includes(request.method) &&
      request.headers.origin
    ) {
      let host: string;
      try {
        host = new URL(request.headers.origin).host;
      } catch {
        return reply.code(403).send({ error: "Invalid origin" });
      }
      if (host !== request.headers.host)
        return reply.code(403).send({ error: "Invalid origin" });
    }
  });
  app.get("/healthz", async (_request, reply) => {
    try {
      await repository.health();
      return { status: "ok" };
    } catch {
      return reply.code(503).send({ error: "Database unavailable" });
    }
  });
  app.post(
    "/api/session",
    { config: { rateLimit: { max: 5, timeWindow: "5 minutes" } } },
    async (request, reply) => {
      const body = credentials.parse(request.body);
      const account = installation
        ? await installation.authenticate(body.username, body.password)
        : timingSafeEqual(
              digest(body.password),
              digest(config.ADMIN_PASSWORD),
            ) &&
            timingSafeEqual(
              digest(body.username),
              digest(config.ADMIN_USERNAME),
            )
          ? {
              username: config.ADMIN_USERNAME,
              version: 1,
              id: 1,
              role: "admin",
            }
          : null;
      if (!account)
        return reply.code(401).send({ error: "Invalid credentials" });
      startSession(
        request,
        account,
        installation
          ? (await installation.general()).publicUrl.startsWith("https:")
          : config.COOKIE_SECURE,
      );
      return {
        username: account.username,
        ...(installation
          ? {
              id: account.id,
              role: account.role,
              language: "language" in account ? account.language : null,
            }
          : {}),
      };
    },
  );
  if (installation && config.oidc) registerOidc(app, installation, config.oidc);
  app.get("/api/setup", async (_request, reply) => {
    reply.header("Cache-Control", "no-store");
    const required = installation ? !(await installation.account()) : false;
    const sso =
      !required &&
      installation &&
      config.oidc &&
      (await installation.general()).publicUrl.startsWith("https:");
    return { required, ...(sso ? { sso: true } : {}) };
  });
  app.post(
    "/api/setup",
    { config: { rateLimit: { max: 5, timeWindow: "5 minutes" } } },
    async (request, reply) => {
      if (!installation)
        throw new ContentError(409, "Setup has already been completed");
      await installation.setup(setupSchema.parse(request.body));
      return reply.code(201).send({ complete: true });
    },
  );
  if (newznab) {
    if (installation)
      newznab.authorize = async (userId, action) =>
        (await installation.permissions.allowed(userId, "api")) &&
        (await installation.permissions.allowed(
          userId,
          action === "get" ? "download" : "browse",
        ));
    registerNewznab(app, newznab);
  }
  await app.register(
    async (protectedRoutes) => {
      protectedRoutes.addHook("onRequest", async (request, reply) => {
        reply.header("Cache-Control", "no-store");
        const account = installation
          ? await installation.account(request.session.get("userId") ?? 1)
          : {
              username: config.ADMIN_USERNAME,
              version: 1,
              id: 1,
              role: "admin" as const,
              enabled: true,
              theme: "system" as const,
              language: null,
            };
        if (
          !account ||
          !account.enabled ||
          request.session.get("username") !== account.username ||
          (installation && request.session.get("version") !== account.version)
        )
          return reply.code(401).send({ error: "Authentication required" });
        request.currentUser = account;
        const route = request.routeOptions.url ?? "";
        const permission = routePermission(route, request.method);
        if (
          installation &&
          permission &&
          !(await installation.permissions.allowed(account.id, permission))
        )
          return reply
            .code(403)
            .send({ error: "Your group does not allow this action" });
        if (
          account.role !== "admin" &&
          (/^\/api\/settings\/(general|users|nntp|cache|retrieval|download-client|metadata)(\/|$)/.test(
            route,
          ) ||
            route === "/api/retrieval")
        )
          return reply
            .code(403)
            .send({ error: "Administrator access required" });
      });
      registerLibraryRoutes(protectedRoutes, installation, repository, query);
      if (posting)
        registerPostingRoutes(
          protectedRoutes,
          posting,
          repository,
          publications,
          spamReports,
          withdrawals,
        );
      protectedRoutes.get("/session", async (request) => ({
        username: request.session.get("username"),
        ...(installation
          ? {
              id: request.currentUser!.id,
              role: request.currentUser!.role,
              language: request.currentUser!.language,
            }
          : {}),
      }));
      protectedRoutes.get("/settings/users", async () => {
        if (!installation) throw new ContentError(503, "Users unavailable");
        return {
          items: await installation.users(config.oidc?.issuer),
          ...(config.oidc ? { oidcIssuer: config.oidc.issuer } : {}),
        };
      });
      protectedRoutes.post("/settings/users", async (request, reply) => {
        if (!installation) throw new ContentError(503, "Users unavailable");
        return reply
          .code(201)
          .send(
            await installation.createUser(userCreateSchema.parse(request.body)),
          );
      });
      protectedRoutes.put<{ Params: { id: string } }>(
        "/settings/users/:id",
        async (request) => {
          if (!installation) throw new ContentError(503, "Users unavailable");
          return installation.updateUser(
            z.coerce.number().int().positive().parse(request.params.id),
            userUpdateSchema.parse(request.body),
            config.oidc?.issuer,
          );
        },
      );
      protectedRoutes.get("/settings/language", async (request) => ({
        language: request.currentUser!.language,
      }));
      protectedRoutes.put("/settings/language", async (request, reply) => {
        if (!installation)
          throw new ContentError(503, "Language settings unavailable");
        const { language } = z
          .object({ language: z.enum(languages) })
          .strict()
          .parse(request.body);
        await installation.saveLanguage(language, request.currentUser!.id);
        return reply.code(204).send();
      });
      protectedRoutes.get("/settings/library", async (request) => ({
        view: installation
          ? await installation.libraryView(request.currentUser!.id)
          : "list",
      }));
      protectedRoutes.put("/settings/library", async (request, reply) => {
        if (!installation) throw new ContentError(503, "Settings unavailable");
        const { view } = z
          .object({ view: z.enum(["list", "posters"]) })
          .strict()
          .parse(request.body);
        await installation.saveLibraryView(view, request.currentUser!.id);
        return reply.code(204).send();
      });
      protectedRoutes.get("/settings/appearance", async (r) => {
        if (!installation) throw new ContentError(503, "Settings unavailable");
        return installation.appearance(r.currentUser!.id);
      });
      protectedRoutes.put(
        "/settings/appearance",
        { bodyLimit: 65536 },
        async (r, reply) => {
          if (!installation)
            throw new ContentError(503, "Settings unavailable");
          const { css } = z
            .object({ css: z.string().max(32768) })
            .strict()
            .parse(r.body);
          await installation.saveAppearance(r.currentUser!.id, css);
          return reply.code(204).send();
        },
      );
      protectedRoutes.get("/settings/theme", async (request) => ({
        theme: request.currentUser!.theme,
      }));
      protectedRoutes.get("/settings/general", async () => {
        if (!installation) throw new ContentError(503, "Settings unavailable");
        return installation.general();
      });
      protectedRoutes.put("/settings/general", async (request) => {
        if (!installation) throw new ContentError(503, "Settings unavailable");
        await installation.saveGeneral(generalSchema.parse(request.body));
        return installation.general();
      });
      protectedRoutes.put("/settings/theme", async (request, reply) => {
        if (!installation) throw new ContentError(503, "Settings unavailable");
        const { theme } = z
          .object({ theme: generalSchema.shape.theme })
          .strict()
          .parse(request.body);
        await installation.theme(theme, request.currentUser!.id);
        return reply.code(204).send();
      });
      protectedRoutes.put(
        "/settings/account",
        { config: { rateLimit: { max: 5, timeWindow: "5 minutes" } } },
        async (request, reply) => {
          if (!installation)
            throw new ContentError(503, "Settings unavailable");
          await installation.changeAccount(
            accountSchema.parse(request.body),
            request.currentUser!.id,
          );
          request.session.delete();
          return reply.code(204).send();
        },
      );
      protectedRoutes.post("/logout", async (request, reply) => {
        request.session.delete();
        return reply.code(204).send();
      });
      protectedRoutes.get("/spots", async (request) => {
        const parsed = query.parse(request.query);
        if (installation)
          await installation.library.visit(request.currentUser!.id);
        return repository.list({
          ...parsed,
          ...(installation ? { userId: request.currentUser!.id } : {}),
        });
      });
      protectedRoutes.post(
        "/spots/search",
        { bodyLimit: 65536 },
        async (request) => {
          const parsed = query.parse(request.body);
          if (installation)
            await installation.library.visit(request.currentUser!.id);
          return repository.list({
            ...parsed,
            ...(installation ? { userId: request.currentUser!.id } : {}),
          });
        },
      );
      protectedRoutes.get("/sync-status", async () =>
        repository.syncStatus
          ? repository.syncStatus()
          : {
              status: "offline",
              phase: null,
              lastBatch: null,
              heartbeat: null,
            },
      );
      protectedRoutes.put<{ Params: { messageId: string } }>(
        "/spots/:messageId/state",
        async (request, reply) => {
          if (!installation || !repository.setSpotState)
            throw new ContentError(503, "Personal library unavailable");
          const state = z
            .object({
              favorite: z.boolean().optional(),
              read: z.boolean().optional(),
              downloaded: z.boolean().optional(),
            })
            .strict()
            .refine((v) => Object.keys(v).length > 0)
            .parse(request.body);
          if (!(await repository.get(request.params.messageId)))
            throw new ContentError(404, "Spot not found");
          await repository.setSpotState(
            request.currentUser!.id,
            request.params.messageId,
            state,
          );
          return reply.code(204).send();
        },
      );
      protectedRoutes.get<{ Params: { messageId: string } }>(
        "/spots/:messageId",
        async (request, reply) => {
          const id = z
            .string()
            .min(3)
            .max(998)
            .regex(/^[^\s<>]+@[^\s<>]+$/)
            .parse(request.params.messageId);
          const result = await repository.get(id);
          if (!result) return reply.code(404).send({ error: "Spot not found" });
          if (installation)
            await repository.setSpotState?.(request.currentUser!.id, id, {
              read: true,
            });
          return result;
        },
      );
      protectedRoutes.get("/settings/api-keys", async (request) => {
        if (!newznab) throw new ContentError(503, "API keys unavailable");
        return { items: await newznab.keys.list(request.currentUser!.id) };
      });
      protectedRoutes.post("/settings/api-keys", async (request, reply) => {
        if (!newznab) throw new ContentError(503, "API keys unavailable");
        const { name } = z
          .object({ name: z.string().trim().min(1).max(80) })
          .strict()
          .parse(request.body);
        return reply
          .code(201)
          .send(await newznab.keys.create(name, request.currentUser!.id));
      });
      protectedRoutes.delete<{ Params: { id: string } }>(
        "/settings/api-keys/:id",
        async (request, reply) => {
          if (!newznab) throw new ContentError(503, "API keys unavailable");
          const id = z.coerce
            .number()
            .int()
            .positive()
            .parse(request.params.id);
          if (!(await newznab.keys.revoke(id, request.currentUser!.id)))
            throw new ContentError(404, "API key not found");
          return reply.code(204).send();
        },
      );
      protectedRoutes.get("/retrieval", async () => ({
        states: await repository.states(),
      }));
      const requireContent = async (id: string) => {
        z.string()
          .min(3)
          .max(998)
          .regex(/^[^\s<>]+@[^\s<>]+$/)
          .parse(id);
        if (!(await repository.get(id)))
          throw new ContentError(404, "Spot not found");
        if (!content)
          throw new ContentError(503, "Content retrieval is not configured");
        return content;
      };
      const readContent = async <T>(operation: () => Promise<T>) => {
        try {
          return await operation();
        } catch (error) {
          if (error instanceof ContentError) throw error;
          throw new ContentError(
            502,
            "Unable to retrieve this content from its provider. Please try again.",
          );
        }
      };
      protectedRoutes.get<{ Params: { messageId: string } }>(
        "/spots/:messageId/ownership",
        async (r) => {
          const spot = await repository.get(r.params.messageId);
          if (!spot || !posting || !(await posting.identity(r.currentUser!.id)))
            return { owned: false };
          const identity = await posting.signingIdentity(r.currentUser!.id);
          return {
            owned:
              spot.verification === "signature" &&
              spot.posterKey ===
                posterIdentity(publicParts(identity.userKey).modulus).posterKey,
          };
        },
      );
      protectedRoutes.get<{ Params: { messageId: string } }>(
        "/spots/:messageId/repost-data",
        { config: { rateLimit: { max: 3, timeWindow: "1 minute" } } },
        async (r) => {
          if (!content?.nzb || !posting)
            throw new ContentError(503, "Publication unavailable");
          const spot = await repository.get(r.params.messageId);
          if (!spot) throw new ContentError(404, "Post not found");
          const identity = await posting.signingIdentity(r.currentUser!.id);
          if (
            spot.verification !== "signature" ||
            spot.posterKey !==
              posterIdentity(publicParts(identity.userKey).modulus).posterKey
          )
            throw new ContentError(
              403,
              "Only the original signing identity can replace this spot",
            );
          const details = await content.details(spot.messageId),
            image = await content.image(spot.messageId),
            nzb = await content.nzb(spot.messageId);
          if (
            !image ||
            image.data.length > 1024 * 1024 ||
            nzb.length > 4 * 1024 * 1024 ||
            !["image/png", "image/jpeg"].includes(image.contentType)
          )
            throw new ContentError(
              409,
              "Original attachments cannot be reused; upload replacement files",
            );
          return {
            previousId: spot.messageId,
            title: details.title || spot.title,
            description: details.description,
            tag: spot.tag,
            website: details.website,
            category: spot.category,
            subcategories: spot.subcategories,
            image: image.data.toString("base64"),
            imageType: image.contentType,
            nzb: nzb.toString("base64"),
          };
        },
      );
      protectedRoutes.get<{ Params: { messageId: string } }>(
        "/spots/:messageId/details",
        async (request) => {
          const provider = await requireContent(request.params.messageId);
          return readContent(() => provider.details(request.params.messageId));
        },
      );
      protectedRoutes.get<{ Params: { messageId: string } }>(
        "/spots/:messageId/thumbnail",
        async (request, reply) => {
          const provider = await requireContent(request.params.messageId);
          const result = await provider.cachedImage?.(request.params.messageId);
          if (!result)
            return reply
              .code(404)
              .header("Cache-Control", "no-store")
              .send({ error: "No cached cover available" });
          return reply
            .type(result.contentType)
            .header("X-Content-Type-Options", "nosniff")
            .header("Content-Security-Policy", "default-src 'none'; sandbox")
            .header("Cache-Control", "private, max-age=300")
            .send(result.data);
        },
      );
      protectedRoutes.get<{ Params: { messageId: string } }>(
        "/spots/:messageId/image",
        async (request, reply) => {
          const provider = await requireContent(request.params.messageId);
          const result = await readContent(() =>
            provider.image(request.params.messageId),
          );
          if (!result) throw new ContentError(404, "This post has no image");
          return reply
            .type(result.contentType)
            .header("X-Content-Type-Options", "nosniff")
            .header("Content-Security-Policy", "default-src 'none'; sandbox")
            .header("Cache-Control", "private, max-age=3600")
            .send(result.data);
        },
      );
      protectedRoutes.get<{ Params: { messageId: string } }>(
        "/spots/:messageId/comments",
        async (request) => {
          const provider = await requireContent(request.params.messageId);
          const { offset } = z
            .object({
              offset: z.coerce.number().int().min(0).max(100000).default(0),
            })
            .strict()
            .parse(request.query);
          return readContent(() =>
            provider.comments(request.params.messageId, offset),
          );
        },
      );
      protectedRoutes.get<{ Params: { messageId: string } }>(
        "/spots/:messageId/nzb",
        async (request, reply) => {
          const provider = await requireContent(request.params.messageId);
          if (!provider.nzb)
            throw new ContentError(503, "NZB retrieval unavailable");
          const data = await readContent(() =>
            provider.nzb!(request.params.messageId),
          );
          if (installation)
            await repository.setSpotState?.(
              request.currentUser!.id,
              request.params.messageId,
              { downloaded: true },
            );
          return reply
            .type("application/x-nzb")
            .header("Content-Disposition", 'attachment; filename="spot.nzb"')
            .header("X-Content-Type-Options", "nosniff")
            .send(data);
        },
      );
      protectedRoutes.get("/settings/metadata", async () => {
        if (!metadataSettings)
          throw new ContentError(503, "Metadata settings unavailable");
        return metadataSettings.settings();
      });
      protectedRoutes.put("/settings/metadata", async (request) => {
        if (!metadataSettings)
          throw new ContentError(503, "Metadata settings unavailable");
        return metadataSettings.save(metadataSchema.parse(request.body));
      });
      protectedRoutes.post(
        "/spots/nzb",
        { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } },
        async (request, reply) => {
          const { ids } = z
            .object({
              ids: z
                .array(
                  z
                    .string()
                    .min(3)
                    .max(998)
                    .regex(/^[^\s<>]+@[^\s<>]+$/),
                )
                .min(1)
                .max(50)
                .transform((ids) => [...new Set(ids)]),
            })
            .strict()
            .parse(request.body);
          // Check all visibility before fetching or updating any personal state.
          for (const id of ids) await requireContent(id);
          if (!content?.nzb)
            throw new ContentError(503, "NZB retrieval unavailable");
          const parts: Buffer[] = [];
          let size = 0;
          for (const id of ids) {
            const part = await readContent(() => content.nzb!(id));
            size += part.length;
            if (size > MAX_NZB_BYTES)
              throw new ContentError(
                413,
                "Combined NZB exceeds 32 MiB; select fewer spots",
              );
            parts.push(part);
          }
          let result: Buffer;
          try {
            result = mergeNzbs(parts);
          } catch {
            throw new ContentError(
              502,
              "One or more NZBs could not be combined",
            );
          }
          if (installation)
            await repository.setSpotsDownloaded?.(request.currentUser!.id, ids);
          return reply
            .type("application/x-nzb")
            .header(
              "Content-Disposition",
              'attachment; filename="swebnext-selection.nzb"',
            )
            .send(result);
        },
      );
      const queueQuery = z
        .object({
          scope: z.enum(["personal", "shared"]).default("personal"),
          view: z.enum(["queue", "history"]).default("queue"),
          offset: z.coerce.number().int().min(0).max(100000).default(0),
        })
        .strict();
      for (const method of ["GET", "POST"] as const) {
        protectedRoutes.route({
          method,
          url: "/download-client/queue",
          handler: async (request) => {
            const query = queueQuery.parse(request.query);
            if (
              query.scope === "shared" &&
              request.currentUser!.role !== "admin"
            )
              throw new ContentError(403, "Administrator access required");
            if (!downloadClient)
              throw new ContentError(503, "Download client unavailable");
            return downloadClient.queue(
              request.currentUser!.id,
              query.scope === "shared",
              query.offset,
              method === "POST"
                ? queueActionSchema.parse(request.body)
                : undefined,
              query.view === "history",
            );
          },
        });
      }
      protectedRoutes.get("/settings/my-download-client", async (request) => {
        if (!downloadClient)
          throw new ContentError(503, "Download client unavailable");
        return downloadClient.settings(request.currentUser!.id);
      });
      protectedRoutes.put("/settings/my-download-client", async (request) => {
        if (!downloadClient)
          throw new ContentError(503, "Download client unavailable");
        await downloadClient.save(
          downloadClientSchema.parse(request.body),
          request.currentUser!.id,
        );
        return downloadClient.settings(request.currentUser!.id);
      });
      protectedRoutes.delete(
        "/settings/my-download-client",
        async (request, reply) => {
          if (!downloadClient)
            throw new ContentError(503, "Download client unavailable");
          await downloadClient.inherit(request.currentUser!.id);
          return reply.code(204).send();
        },
      );
      protectedRoutes.post(
        "/settings/my-download-client/test",
        async (request) => {
          if (!downloadClient)
            throw new ContentError(503, "Download client unavailable");
          return downloadClient.test(request.currentUser!.id);
        },
      );
      protectedRoutes.get("/settings/download-client", async () => {
        if (!downloadClient)
          throw new ContentError(503, "Download client unavailable");
        return downloadClient.settings();
      });
      protectedRoutes.put("/settings/download-client", async (request) => {
        if (!downloadClient)
          throw new ContentError(503, "Download client unavailable");
        await downloadClient.save(downloadClientSchema.parse(request.body));
        return downloadClient.settings();
      });
      protectedRoutes.post("/settings/download-client/test", async () => {
        if (!downloadClient)
          throw new ContentError(503, "Download client unavailable");
        return downloadClient.test();
      });
      protectedRoutes.get("/download-client", async (request) =>
        downloadClient
          ? downloadClient.availability(request.currentUser!.id)
          : { enabled: false, type: "disabled" },
      );
      protectedRoutes.post<{ Params: { messageId: string } }>(
        "/spots/:messageId/send",
        { config: { rateLimit: { max: 100, timeWindow: "1 minute" } } },
        async (request) => {
          if (!downloadClient || !content?.nzb)
            throw new ContentError(503, "Download client unavailable");
          const id = z
            .string()
            .min(3)
            .max(998)
            .regex(/^[^\s<>]+@[^\s<>]+$/)
            .parse(request.params.messageId);
          const spot = await repository.get(id);
          if (!spot) throw new ContentError(404, "Spot not found");
          if (
            !(await downloadClient.availability(request.currentUser!.id))
              .enabled
          )
            throw new ContentError(409, "Download client is disabled");
          const sent = await downloadClient.send(
            spot.title,
            id,
            await readContent(() => content.nzb!(id)),
            request.currentUser!.id,
            spot,
          );
          if (installation)
            await repository.setSpotState?.(request.currentUser!.id, id, {
              downloaded: true,
            });
          return sent;
        },
      );
      protectedRoutes.get("/settings/cache", async () => {
        if (!cacheSettings)
          throw new ContentError(503, "Cache settings unavailable");
        return cacheSettings.get();
      });
      protectedRoutes.put("/settings/cache", async (request) => {
        if (!cacheSettings)
          throw new ContentError(503, "Cache settings unavailable");
        await cacheSettings.save(cacheSettingsSchema.parse(request.body));
        return cacheSettings.get();
      });
      protectedRoutes.get("/settings/nntp", async () => {
        if (!nntpSettings)
          throw new ContentError(503, "NNTP settings unavailable");
        return nntpSettings.publicSettings();
      });
      protectedRoutes.put("/settings/nntp", async (request) => {
        if (!nntpSettings)
          throw new ContentError(503, "NNTP settings unavailable");
        await nntpSettings.save(nntpSettingsSchema.parse(request.body));
        return nntpSettings.publicSettings();
      });
      protectedRoutes.get("/settings/retrieval", async () => ({
        since: await repository.retrievalSince(config.RETRIEVE_SINCE),
        initialArticles: installation
          ? (await installation.general()).initialArticles
          : config.RETRIEVE_INITIAL_ARTICLES,
      }));
      protectedRoutes.put("/settings/retrieval", async (request) => {
        const { since } = z
          .object({ since: retrievalDateSchema })
          .strict()
          .parse(request.body);
        await repository.setRetrievalSince(since);
        return {
          since,
          initialArticles: installation
            ? (await installation.general()).initialArticles
            : config.RETRIEVE_INITIAL_ARTICLES,
        };
      });
    },
    { prefix: "/api" },
  );
  if (staticRoot)
    await app.register(fastifyStatic, {
      root: staticRoot,
      index: "index.html",
    });
  app.setNotFoundHandler((_request, reply) =>
    reply.code(404).send({ error: "Not found" }),
  );
  return app;
}
