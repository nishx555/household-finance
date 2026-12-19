import { authenticator } from "otplib";
import { beforeAll, describe, expect, it } from "vitest";
import { makeContext, seedUser, type TestContext } from "./helpers.js";

describe("auth", () => {
  let ctx: TestContext;
  const totpSecret = authenticator.generateSecret();

  beforeAll(async () => {
    ctx = await makeContext();
    await seedUser(ctx.db, { email: "user@example.com", password: "correct-horse" });
    await seedUser(ctx.db, { email: "user2@example.com", password: "battery-staple", totpSecret });
  });

  it("logs in with the right password and sets an httpOnly session cookie", async () => {
    const res = await ctx.app.request("/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "user@example.com", password: "correct-horse" }),
    });
    expect(res.status).toBe(200);
    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toContain("fin_session=");
    expect(cookie.toLowerCase()).toContain("httponly");
    expect(cookie.toLowerCase()).toContain("samesite=lax");
    const body = await res.json();
    expect(body.user.email).toBe("user@example.com");
  });

  it("rejects a wrong password with 401", async () => {
    const res = await ctx.app.request("/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "user@example.com", password: "wrong" }),
    });
    expect(res.status).toBe(401);
  });

  it("requires a TOTP code when the user has TOTP enabled", async () => {
    const res = await ctx.app.request("/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "user2@example.com", password: "battery-staple" }),
    });
    expect(res.status).toBe(401);
    expect((await res.json()).error).toBe("totp_required");
  });

  it("accepts a valid TOTP code", async () => {
    const token = authenticator.generate(totpSecret);
    const res = await ctx.app.request("/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "user2@example.com", password: "battery-staple", token }),
    });
    expect(res.status).toBe(200);
  });

  it("rejects an invalid TOTP code", async () => {
    const res = await ctx.app.request("/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "user2@example.com",
        password: "battery-staple",
        token: "000000",
      }),
    });
    expect(res.status).toBe(401);
  });

  it("guards data routes: 401 without a session, 200 with one", async () => {
    const unauth = await ctx.app.request("/accounts");
    expect(unauth.status).toBe(401);

    const cookie = (await (async () => {
      const res = await ctx.app.request("/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "user@example.com", password: "correct-horse" }),
      });
      return (res.headers.get("set-cookie") ?? "").split(";")[0]!;
    })());

    const authed = await ctx.app.request("/accounts", { headers: { cookie } });
    expect(authed.status).toBe(200);
  });
});
