// Household settings round-trip: GET defaults to an empty pattern list; PUT
// stores a list under app_settings["household.name_patterns"] and GET reads it
// back. Synthetic patterns only (no real names).
import { describe, expect, it } from "vitest";
import { login, makeContext, seedUser, type TestContext } from "./helpers.js";

describe("household settings", () => {
  let ctx: TestContext;
  let cookie: string;

  async function setup() {
    ctx = await makeContext();
    await seedUser(ctx.db, { email: "user@example.com", password: "correct-horse" });
    cookie = await login(ctx, "user@example.com", "correct-horse");
  }

  it("defaults to an empty list when unset", async () => {
    await setup();
    const res = await ctx.app.request("/settings/household", { headers: { cookie } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ patterns: [] });
  });

  it("round-trips a pattern list through PUT then GET", async () => {
    await setup();
    const put = await ctx.app.request("/settings/household", {
      method: "PUT",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ patterns: ["alpha", "beta gamma"] }),
    });
    expect(put.status).toBe(200);
    expect(await put.json()).toEqual({ patterns: ["alpha", "beta gamma"] });

    const get = await ctx.app.request("/settings/household", { headers: { cookie } });
    expect(await get.json()).toEqual({ patterns: ["alpha", "beta gamma"] });
  });

  it("overwrites on a second PUT", async () => {
    await setup();
    await ctx.app.request("/settings/household", {
      method: "PUT",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ patterns: ["one"] }),
    });
    await ctx.app.request("/settings/household", {
      method: "PUT",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ patterns: ["two", "three"] }),
    });
    const get = await ctx.app.request("/settings/household", { headers: { cookie } });
    expect(await get.json()).toEqual({ patterns: ["two", "three"] });
  });
});
