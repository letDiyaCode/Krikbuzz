import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { SignJWT } from "jose";

process.env.NODE_ENV = "test";
process.env.JWT_SECRET = randomBytes(32).toString("hex");
const { createAuthenticate } = await import("../dist/middleware/authenticate.js");
const { signingKey, signToken } = await import("../dist/modules/auth/token.js");

const account = { id: "u1", role: "ADMIN" };
const token = await signToken(account, signingKey());
const now = Math.floor(Date.now() / 1000);
const claims = { sub: account.id, role: account.role, iat: now, exp: now + 3600 };

async function run(header, lookup) {
  const req = {
    get: (name) => name.toLowerCase() === "authorization" ? header : "forged",
    body: { userId: "forged", role: "ADMIN" },
  };
  const res = { set: (key, value) => {
    assert.equal(key, "WWW-Authenticate");
    assert.equal(value, "Bearer");
  }};
  let calls = 0;
  await createAuthenticate(lookup)(req, res, () => calls++);
  assert.equal(calls, 1);
  return req.auth;
}

for (const role of ["FAN", "ADMIN"]) {
  test(`uses current ${role} identity, ignoring request fields and stale token role`, async () => {
    const auth = await run(`bearer ${token}`, async (id) => {
      assert.equal(id, account.id);
      return { id, role };
    });
    assert.deepEqual(auth, { userId: account.id, role });
  });
}

const unauthorized = { status: 401, code: "UNAUTHORIZED" };
test("rejects missing and malformed authorization before database lookup", async () => {
  for (const header of [undefined, "", "Bearer", "Basic abc", "Bearer invalid", `Bearer ${token} extra`]) {
    await assert.rejects(run(header, assert.fail), unauthorized);
  }
});

for (const [name, changes, algorithm = "HS256", key = signingKey()] of [
  ["wrong key", {}, "HS256", randomBytes(32)],
  ["wrong algorithm", {}, "HS384"],
  ["expired", { iat: now - 3601, exp: now - 1 }],
  ["future issue time", { iat: now + 60 }],
  ["excessive lifetime", { exp: now + 7200 }],
  ["empty subject", { sub: " " }],
  ["invalid role", { role: "OWNER" }],
  ...Object.keys(claims).map((field) => [`missing ${field}`, { [field]: undefined }]),
]) {
  test(`rejects ${name} before database lookup`, async () => {
    const jwt = await new SignJWT({ ...claims, ...changes })
      .setProtectedHeader({ alg: algorithm }).sign(key);
    await assert.rejects(run(`Bearer ${jwt}`, assert.fail), unauthorized);
  });
}

test("rejects a deleted user", async () => {
  await assert.rejects(run(`Bearer ${token}`, async () => null), unauthorized);
});

test("propagates storage errors to the centralized handler", async () => {
  const error = new Error("Database unavailable");
  await assert.rejects(run(`Bearer ${token}`, async () => { throw error; }), error);
});

const { requireRole } = await import("../dist/middleware/requireRole.js");

test("missing authentication cannot be replaced by a submitted role", () => {
  const req = { body: { role: "ADMIN" }, headers: { "x-role": "ADMIN" } };
  const res = { set: (key, value) => assert.deepEqual([key, value], ["WWW-Authenticate", "Bearer"]) };
  assert.throws(() => requireRole("ADMIN")(req, res, assert.fail), unauthorized);
});

for (const [role, allowed] of [
  ["FAN", ["FAN"]],
  ["ADMIN", ["FAN"]],
  ["ADMIN", ["ADMIN"]],
  ["FAN", ["FAN", "ADMIN"]],
]) {
  test(`${role} can access operations allowing ${allowed.join(" or ")}`, async () => {
    const auth = await run(`Bearer ${token}`, async (id) => ({ id, role }));
    let calls = 0;
    requireRole(...allowed)({ auth }, {}, () => calls++);
    assert.equal(calls, 1);
  });
}

for (const tokenRole of ["FAN", "ADMIN"]) {
  test(`current FAN cannot run admin operation with a ${tokenRole} token`, async () => {
    const jwt = await signToken({ id: account.id, role: tokenRole }, signingKey());
    const auth = await run(`Bearer ${jwt}`, async (id) => ({ id, role: "FAN" }));
    const req = { auth, body: { role: "ADMIN" }, headers: { "x-role": "ADMIN" } };
    assert.throws(() => requireRole("ADMIN")(req, {}, assert.fail), {
      status: 403, code: "FORBIDDEN",
    });
  });
}
