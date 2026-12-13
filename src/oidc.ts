import * as oidc from "openid-client";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Installation, UserAccount } from "./installation.js";
import type { WebConfig } from "./config.js";

type Settings = NonNullable<WebConfig["oidc"]>;
const callback = "/api/oidc/callback";
const cookie = "__Host-swebnext-oidc";
// Only the short-lived transaction cookie travels back from the external provider.
const lifetimeSeconds = 300;
const cookieOptions = {
  secure: true,
  httpOnly: true,
  sameSite: "lax",
  path: "/",
} as const;

export function startSession(
  request: FastifyRequest,
  account: Pick<UserAccount, "id" | "username" | "version">,
  secure: boolean,
) {
  request.session.regenerate();
  request.session.set("username", account.username);
  request.session.set("version", account.version);
  request.session.set("userId", account.id);
  request.session.options({ secure });
}

export function registerOidc(
  app: FastifyInstance,
  installation: Installation,
  settings: Settings,
) {
  let pending: Promise<oidc.Configuration> | undefined;
  function provider() {
    return (pending ??= oidc
      .discovery(
        new URL(settings.issuer),
        settings.clientId,
        settings.clientSecret,
        undefined,
        {
          execute: [oidc.enableNonRepudiationChecks],
          timeout: 10,
        },
      )
      .catch((error) => {
        pending = undefined;
        throw error;
      }));
  }
  async function redirectUri() {
    const url = new URL((await installation.general()).publicUrl);
    if (url.protocol !== "https:") throw new Error("HTTPS required");
    return new URL(callback, url.origin);
  }
  function headers(reply: FastifyReply) {
    reply
      .header("Cache-Control", "no-store")
      .header("Referrer-Policy", "no-referrer");
  }
  app.get(
    "/api/oidc/login",
    { config: { rateLimit: { max: 15, timeWindow: "1 minute" } } },
    async (request, reply) => {
      headers(reply);
      try {
        const redirect = await redirectUri();
        if (request.host !== redirect.host || !(await installation.account()))
          return reply.redirect("/?sso=failed");
        const state = oidc.randomState(),
          nonce = oidc.randomNonce(),
          verifier = oidc.randomPKCECodeVerifier();
        const url = oidc.buildAuthorizationUrl(await provider(), {
          scope: "openid",
          response_type: "code",
          redirect_uri: redirect.href,
          state,
          nonce,
          code_challenge_method: "S256",
          code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
        });
        const transaction = app.createSecureSession({
          oidc: {
            state,
            nonce,
            verifier,
            expires: Date.now() + lifetimeSeconds * 1000,
            issuer: settings.issuer,
            clientId: settings.clientId,
          },
        });
        reply.setCookie(cookie, app.encodeSecureSession(transaction), {
          ...cookieOptions,
          maxAge: lifetimeSeconds,
        });
        return reply.redirect(url.href);
      } catch {
        request.log.warn("OIDC sign-in unavailable");
        return reply.redirect("/?sso=failed");
      }
    },
  );
  app.get(callback, async (request, reply) => {
    headers(reply);
    reply.clearCookie(cookie, cookieOptions);
    try {
      const transaction = app
        .decodeSecureSession(request.cookies[cookie] ?? "")
        ?.get("oidc");
      if (
        !transaction ||
        transaction.expires <= Date.now() ||
        transaction.issuer !== settings.issuer ||
        transaction.clientId !== settings.clientId
      )
        return reply.redirect("/?sso=failed");
      const url = await redirectUri();
      if (request.host !== url.host) return reply.redirect("/?sso=failed");
      url.search = new URL(request.url, url).search;
      const tokens = await oidc.authorizationCodeGrant(await provider(), url, {
        pkceCodeVerifier: transaction.verifier,
        expectedState: transaction.state,
        expectedNonce: transaction.nonce,
        idTokenExpected: true,
      });
      const subject = tokens.claims()?.sub;
      const account =
        subject && (await installation.oidcAccount(settings.issuer, subject));
      if (!account) return reply.redirect("/?sso=failed");
      startSession(request, account, true);
      return reply.redirect("/");
    } catch {
      request.log.warn("OIDC sign-in failed");
      return reply.redirect("/?sso=failed");
    }
  });
}
