import { spamReportSchema, type SpamReports } from "./spam-reports.js";
import {
  publicationSchema,
  type SpotPublications,
} from "./spot-publication.js";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { ContentError } from "./content.js";
import type { SpotRepository } from "./types.js";
import { PostingService, commentSchema, identitySchema } from "./posting.js";

export function registerPostingRoutes(
  app: FastifyInstance,
  posting: PostingService,
  repository: SpotRepository,
  publications?: SpotPublications,
  spamReports?: SpamReports,
  withdrawals?: SpamReports,
) {
  if (withdrawals) {
    app.get<{ Params: { messageId: string } }>(
      "/spots/:messageId/withdrawal",
      async (r) => {
        const report = await withdrawals.get(
          r.currentUser!.id,
          r.params.messageId,
        );
        const spot = await repository.get(r.params.messageId);
        return {
          report,
          eligible: spot
            ? await withdrawals.eligible(r.currentUser!.id, spot)
            : false,
        };
      },
    );
    app.post<{ Params: { messageId: string } }>(
      "/spots/:messageId/withdrawal",
      { config: { rateLimit: { max: 3, timeWindow: "1 minute" } } },
      async (r) => {
        z.object({ confirm: z.literal(true) })
          .strict()
          .parse(r.body);
        const spot = await repository.get(r.params.messageId);
        if (!spot) throw new ContentError(404, "Post not found");
        return {
          report: await withdrawals.post(r.currentUser!.id, spot, {
            reason: "Author withdrawal",
          }),
        };
      },
    );
  }
  if (spamReports) {
    const spotPath = z
      .object({ messageId: z.string().min(1).max(200) })
      .strict();
    app.get("/spots/:messageId/usenet-report", async (r) => ({
      report: await spamReports.get(
        r.currentUser!.id,
        spotPath.parse(r.params).messageId,
      ),
    }));
    app.post(
      "/spots/:messageId/usenet-report",
      { config: { rateLimit: { max: 5, timeWindow: "1 minute" } } },
      async (r) => {
        const body = spamReportSchema.parse(r.body);
        const spot = await repository.get(spotPath.parse(r.params).messageId);
        if (!spot) throw new ContentError(404, "Post not found");
        return {
          report: await spamReports.post(r.currentUser!.id, spot, body),
        };
      },
    );
  }
  if (publications) {
    const idSchema = z.object({ id: z.uuid() }).strict();
    app.get("/publications", async (request) => ({
      items: await publications.list(request.currentUser!.id),
    }));
    app.post(
      "/publications",
      {
        bodyLimit: 8 * 1024 * 1024,
        config: { rateLimit: { max: 3, timeWindow: "1 minute" } },
      },
      async (request) =>
        publications.prepare(
          request.currentUser!.id,
          publicationSchema.parse(request.body),
        ),
    );
    app.get("/publications/:id", async (request) =>
      publications.get(
        request.currentUser!.id,
        idSchema.parse(request.params).id,
      ),
    );
    app.post(
      "/publications/:id/publish",
      { config: { rateLimit: { max: 5, timeWindow: "1 minute" } } },
      async (request) =>
        publications.publish(
          request.currentUser!.id,
          idSchema.parse(request.params).id,
        ),
    );
    app.get("/publications/:id/image", async (request, reply) => {
      const image = await publications.previewImage(
        request.currentUser!.id,
        idSchema.parse(request.params).id,
      );
      return reply
        .type(image.contentType)
        .header("X-Content-Type-Options", "nosniff")
        .send(image.data);
    });
    app.delete("/publications/:id", async (request, reply) => {
      await publications.discard(
        request.currentUser!.id,
        idSchema.parse(request.params).id,
      );
      return reply.code(204).send();
    });
  }
  app.get("/account/spotnet", async (request) => ({
    identity: await posting.identity(request.currentUser!.id),
  }));
  app.put(
    "/account/spotnet",
    { config: { rateLimit: { max: 5, timeWindow: "1 minute" } } },
    async (request) => ({
      identity: await posting.saveIdentity(
        request.currentUser!.id,
        identitySchema.parse(request.body).name,
      ),
    }),
  );
  const path = z.object({ messageId: z.string().min(1).max(200) }).strict();
  app.get("/spots/:messageId/submissions", async (request) => ({
    items: await posting.recent(
      request.currentUser!.id,
      path.parse(request.params).messageId,
    ),
  }));
  app.post(
    "/spots/:messageId/comments",
    {
      bodyLimit: 65536,
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
    },
    async (request) => {
      const input = commentSchema.parse(request.body);
      const spot = await repository.get(path.parse(request.params).messageId);
      if (!spot) throw new ContentError(404, "Post not found");
      return posting.post(request.currentUser!.id, spot, input);
    },
  );
}
