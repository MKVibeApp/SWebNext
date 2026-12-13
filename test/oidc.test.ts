import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { buildApp } from "../src/app.js";
import { oidcSettings, webConfigSchema } from "../src/config.js";
import type { Installation } from "../src/installation.js";
import type { SpotRepository } from "../src/types.js";

const issuer = "https://auth.example/application/o/swebnext/";
const host = "spots.example";
const env = {
  OIDC_ISSUER: issuer,
  OIDC_CLIENT_ID: "web",
  OIDC_CLIENT_SECRET: "test-only",
};
test("OIDC is optional and requires a complete HTTPS issuer configuration", () => {
  assert.equal(oidcSettings({}), undefined);
  assert.throws(() => oidcSettings({ OIDC_ISSUER: issuer }));
  assert.throws(() =>
    oidcSettings({ ...env, OIDC_ISSUER: "http://auth.example/" }),
  );
});
test("OIDC code flow validates browser state, PKCE, nonce, signature and linked identity", async (t) => {
  const config = webConfigSchema.parse({
    DATABASE_URL: "postgres://unused/test",
    SESSION_SECRET: "x".repeat(32),
    ADMIN_PASSWORD: "x".repeat(16),
    oidc: oidcSettings(env),
  });
  const account = {
    id: 2,
    version: 4,
    username: "Alice",
    enabled: true,
    role: "user",
    language: null,
  };
  const installation = {
    general: async () => ({ publicUrl: "https://" + host }),
    account: async () => account,
    oidcAccount: async (iss: string, sub: string) =>
      iss === issuer && sub === "linked" ? account : null,
  } as unknown as Installation;
  const app = await buildApp(
    {} as SpotRepository,
    config,
    undefined,
    false,
    undefined,
    undefined,
    undefined,
    undefined,
    installation,
  );
  t.after(() => app.close());
  const { publicKey, privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  let params = new URLSearchParams(),
    exchanges = 0,
    pkce = false;
  t.mock.method(
    globalThis,
    "fetch",
    async (url: string, options: RequestInit) => {
      if (url === issuer + ".well-known/openid-configuration")
        return Response.json({
          issuer,
          authorization_endpoint: issuer + "authorize",
          token_endpoint: issuer + "token",
          jwks_uri: issuer + "keys",
          id_token_signing_alg_values_supported: ["RS256"],
        });
      if (url === issuer + "keys")
        return Response.json({
          keys: [
            { ...publicKey.export({ format: "jwk" }), kid: "1", alg: "RS256" },
          ],
        });
      if (url !== issuer + "token") throw Error("unexpected endpoint");
      exchanges++;
      const body = new URLSearchParams(String(options.body)),
        code = body.get("code");
      pkce =
        createHash("sha256")
          .update(body.get("code_verifier")!)
          .digest("base64url") === params.get("code_challenge");
      const now = Math.floor(Date.now() / 1000);
      const payload =
        encode({ alg: "RS256", kid: "1" }) +
        "." +
        encode({
          iss: issuer,
          aud: "web",
          iat: now,
          exp: now + 60,
          sub: code === "unknown" ? "Alice" : "linked",
          nonce: code === "nonce" ? "wrong" : params.get("nonce"),
        });
      const signature = sign("sha256", Buffer.from(payload), privateKey);
      if (code === "signature") signature[0] = signature[0]! ^ 1;
      return Response.json({
        token_type: "Bearer",
        access_token: "test",
        id_token: payload + "." + signature.toString("base64url"),
      });
    },
  );
  assert.deepEqual((await app.inject("/api/setup")).json(), {
    required: false,
    sso: true,
  });
  async function login(code: string) {
    const start = await app.inject({
      url: "/api/oidc/login",
      headers: { host },
    });
    params = new URL(start.headers.location!).searchParams;
    assert.equal(
      params.get("redirect_uri"),
      "https://spots.example/api/oidc/callback",
    );
    assert.equal(params.get("code_challenge_method"), "S256");
    const tmp = start.cookies[0]!;
    assert.ok(tmp.secure && tmp.httpOnly && tmp.sameSite === "Lax");
    const state = code === "state" ? "wrong" : params.get("state");
    return app.inject({
      url: "/api/oidc/callback?code=" + code + "&state=" + state,
      headers: { host },
      cookies: code === "missing" ? {} : { [tmp.name]: tmp.value },
    });
  }
  for (const code of ["state", "missing", "nonce", "signature", "unknown"]) {
    const response = await login(code);
    assert.equal(response.headers.location, "/?sso=failed", code);
    assert.ok(!response.cookies.some((c) => c.name === "swebnext"));
  }
  assert.equal(exchanges, 3);
  const response = await login("ok");
  assert.ok(pkce);
  assert.equal(response.headers.location, "/");
  const session = response.cookies.find((c) => c.name === "swebnext")!;
  assert.ok(
    session.secure && session.httpOnly && session.sameSite === "Strict",
  );
  const cookies = { swebnext: session.value };
  assert.equal(
    (await app.inject({ url: "/api/session", cookies })).json().username,
    "Alice",
  );
  assert.equal(
    (
      await app.inject({
        url: "/api/settings/users/2",
        method: "PUT",
        cookies,
        payload: { oidcSubject: "other" },
      })
    ).statusCode,
    403,
  );
  account.version++;
  assert.equal(
    (await app.inject({ url: "/api/session", cookies })).statusCode,
    401,
  );
});
