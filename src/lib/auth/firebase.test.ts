import assert from "node:assert/strict";
import { createServer } from "node:http";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import test from "node:test";
import {
  clearFirebaseWebConfig,
  getFirebaseWebConfig,
  mintFirebaseSessionToken,
  resolveFirebaseSessionFromRequest,
  saveFirebaseWebConfig,
  verifyFirebaseIdToken,
  verifyFirebaseSessionToken,
} from "./firebase.server.ts";
import { parseFirebaseConfigSnippet } from "./firebase-browser.ts";
import { createAcceptancePglite } from "../../tests/acceptance/helpers/pglite-harness.ts";

async function startMockJwksServer(publicJwk: Record<string, unknown>) {
  const server = createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ keys: [publicJwk] }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Failed to bind JWKS server");
  return {
    url: `http://127.0.0.1:${addr.port}/jwks`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

test("Firebase Auth: verifies RS256 ID token against JWKS and rejects bad aud/iss/exp/key", async (t) => {
  const projectId = "thryvexa-test-proj";
  const goodPair = await generateKeyPair("RS256");
  const badPair = await generateKeyPair("RS256");
  const publicJwk = await exportJWK(goodPair.publicKey);
  publicJwk.kid = "kid-fb-test-1";
  publicJwk.alg = "RS256";
  publicJwk.use = "sig";

  const jwks = await startMockJwksServer(publicJwk);
  t.after(() => jwks.close());

  const makeToken = (opts: {
    key?: CryptoKey;
    aud?: string;
    iss?: string;
    exp?: string;
    sub?: string;
  }) =>
    new SignJWT({
      email: "ada@thryvexa.dev",
      name: "Ada Lovelace",
      picture: "https://example.com/ada.png",
      email_verified: true,
      firebase: { sign_in_provider: "google.com" },
    })
      .setProtectedHeader({ alg: "RS256", kid: "kid-fb-test-1" })
      .setSubject(opts.sub ?? "uid_ada_123")
      .setIssuer(opts.iss ?? `https://securetoken.google.com/${projectId}`)
      .setAudience(opts.aud ?? projectId)
      .setIssuedAt()
      .setExpirationTime(opts.exp ?? "1h")
      .sign(opts.key ?? goodPair.privateKey);

  // 1. Valid token passes
  const validToken = await makeToken({});
  const verified = await verifyFirebaseIdToken(validToken, { projectId, jwksUrl: jwks.url });
  assert.equal(verified.uid, "uid_ada_123");
  assert.equal(verified.email, "ada@thryvexa.dev");
  assert.equal(verified.name, "Ada Lovelace");
  assert.equal(verified.picture, "https://example.com/ada.png");
  assert.equal(verified.emailVerified, true);
  assert.equal(verified.signInProvider, "google.com");

  // 2. Wrong audience rejected
  const wrongAud = await makeToken({ aud: "other-project" });
  await assert.rejects(() => verifyFirebaseIdToken(wrongAud, { projectId, jwksUrl: jwks.url }));

  // 3. Wrong issuer rejected
  const wrongIss = await makeToken({ iss: "https://securetoken.google.com/other-project" });
  await assert.rejects(() => verifyFirebaseIdToken(wrongIss, { projectId, jwksUrl: jwks.url }));

  // 4. Expired token rejected
  const expired = await makeToken({ exp: "-10s" });
  await assert.rejects(() => verifyFirebaseIdToken(expired, { projectId, jwksUrl: jwks.url }));

  // 5. Wrong signing key rejected
  const wrongKey = await makeToken({ key: badPair.privateKey });
  await assert.rejects(() => verifyFirebaseIdToken(wrongKey, { projectId, jwksUrl: jwks.url }));
});

test("Firebase Auth: session token mint/verify resolves from HttpOnly cookie and Bearer header", async () => {
  const secret = "test-firebase-session-secret-0123456789abcdef";
  const token = await mintFirebaseSessionToken(
    {
      uid: "uid_grace_456",
      email: "grace@thryvexa.dev",
      name: "Grace Hopper",
      picture: null,
    },
    secret,
  );

  const direct = await verifyFirebaseSessionToken(token, secret);
  assert.equal(direct?.id, "uid_grace_456");
  assert.equal(direct?.provider, "firebase");

  const fromCookie = await resolveFirebaseSessionFromRequest(
    new Request("http://localhost:8080/api/projects", {
      headers: { Cookie: `other=1; thryvexa_fb_session=${encodeURIComponent(token)}` },
    }),
    { secret },
  );
  assert.equal(fromCookie?.id, "uid_grace_456");
  assert.equal(fromCookie?.email, "grace@thryvexa.dev");

  const fromBearer = await resolveFirebaseSessionFromRequest(
    new Request("http://localhost:8080/api/projects", {
      headers: { Authorization: `Bearer ${token}` },
    }),
    { secret },
  );
  assert.equal(fromBearer?.id, "uid_grace_456");

  const badSecret = await verifyFirebaseSessionToken(token, "wrong-secret-0123456789abcdef");
  assert.equal(badSecret, null);
});

test("Firebase Auth: PGLite runtime config save/get/clear and Console snippet parser", async (t) => {
  const snippet = `
    const firebaseConfig = {
      apiKey: "AIzaSyExampleKey1234567890",
      authDomain: "thryvexa-app.firebaseapp.com",
      projectId: "thryvexa-app",
      storageBucket: "thryvexa-app.appspot.com",
      messagingSenderId: "123456789012",
      appId: "1:123456789012:web:abcdef123456"
    };
  `;
  const parsed = parseFirebaseConfigSnippet(snippet);
  assert.ok(parsed);
  assert.equal(parsed.projectId, "thryvexa-app");
  assert.equal(parsed.authDomain, "thryvexa-app.firebaseapp.com");

  const jsonParsed = parseFirebaseConfigSnippet(JSON.stringify(parsed));
  assert.deepEqual(jsonParsed, parsed);

  const { pg, sql } = await createAcceptancePglite();
  t.after(() => pg.close());

  const initial = await getFirebaseWebConfig(sql);
  assert.equal(initial.configured, false);
  assert.equal(initial.source, "none");

  await saveFirebaseWebConfig(parsed, sql);
  const loaded = await getFirebaseWebConfig(sql);
  assert.equal(loaded.configured, true);
  assert.equal(loaded.source, "db");
  assert.equal(loaded.config?.projectId, "thryvexa-app");

  await clearFirebaseWebConfig(sql);
  const cleared = await getFirebaseWebConfig(sql);
  assert.equal(cleared.configured, false);
});
