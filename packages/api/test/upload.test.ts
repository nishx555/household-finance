import { beforeAll, describe, expect, it } from "vitest";
import { login, makeContext, seedUser, type TestContext } from "./helpers.js";

describe("upload dedup", () => {
  let ctx: TestContext;
  let cookie: string;

  beforeAll(async () => {
    ctx = await makeContext();
    await seedUser(ctx.db, { email: "user@example.com", password: "correct-horse" });
    cookie = await login(ctx, "user@example.com", "correct-horse");
  });

  function form(bytes: string, name: string): FormData {
    const fd = new FormData();
    fd.append("files", new File([bytes], name, { type: "application/pdf" }));
    return fd;
  }

  it("accepts a new PDF then reports the identical bytes as a duplicate", async () => {
    const first = await ctx.app.request("/upload", {
      method: "POST",
      headers: { cookie },
      body: form("%PDF-1.4 fake statement bytes", "statement.pdf"),
    });
    expect(first.status).toBe(200);
    const firstBody = await first.json();
    expect(firstBody.results[0].status).toBe("accepted");
    expect(firstBody.results[0].documentId).toBeTypeOf("number");

    const second = await ctx.app.request("/upload", {
      method: "POST",
      headers: { cookie },
      body: form("%PDF-1.4 fake statement bytes", "statement-renamed.pdf"),
    });
    const secondBody = await second.json();
    expect(secondBody.results[0].status).toBe("duplicate");
    expect(secondBody.results[0].documentId).toBe(firstBody.results[0].documentId);
  });

  it("rejects a non-PDF file", async () => {
    const res = await ctx.app.request("/upload", {
      method: "POST",
      headers: { cookie },
      body: (() => {
        const fd = new FormData();
        fd.append("files", new File(["hello"], "notes.txt", { type: "text/plain" }));
        return fd;
      })(),
    });
    const body = await res.json();
    expect(body.results[0].status).toBe("rejected");
  });

  it("requires a session", async () => {
    const res = await ctx.app.request("/upload", {
      method: "POST",
      body: form("%PDF-1.4", "x.pdf"),
    });
    expect(res.status).toBe(401);
  });
});
