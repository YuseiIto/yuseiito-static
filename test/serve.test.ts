import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import worker from "../src/index";

const ORIGIN = "https://static.yuseiito.com";

async function dispatch(
  path: string,
  init?: RequestInit<IncomingRequestCfProperties>,
): Promise<Response> {
  const request = new Request(ORIGIN + path, init);
  const ctx = createExecutionContext();
  const response = await worker.fetch(request, env, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

async function seed(key: string, body: string, contentType?: string, cacheControl?: string) {
  await env.BUCKET.put(key, body, {
    httpMetadata: { contentType, cacheControl },
  });
}

describe("serving", () => {
  beforeEach(async () => {
    // cloudflare:test isolates storage per test, but be explicit about a clean slate.
    const listed = await env.BUCKET.list();
    await Promise.all(listed.objects.map((o) => env.BUCKET.delete(o.key)));
  });

  it("serves an existing object with its content-type and body", async () => {
    await seed("hello.txt", "hi there", "text/plain");

    const res = await dispatch("/hello.txt");

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/plain");
    expect(await res.text()).toBe("hi there");
  });

  it("sets an ETag header from the stored object", async () => {
    await seed("hello.txt", "hi there", "text/plain");

    const res = await dispatch("/hello.txt");

    expect(res.headers.get("etag")).toBeTruthy();
  });

  it("applies a default Cache-Control when the object has none", async () => {
    await seed("hello.txt", "hi there", "text/plain");

    const res = await dispatch("/hello.txt");

    expect(res.headers.get("cache-control")).toBe("public, max-age=3600");
  });

  it("prefers the object's own Cache-Control when present", async () => {
    await seed("asset.js", "console.log(1)", "text/javascript", "public, max-age=31536000, immutable");

    const res = await dispatch("/asset.js");

    expect(res.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
  });

  it("resolves the root path to index.html", async () => {
    await seed("index.html", "<h1>home</h1>", "text/html");

    const res = await dispatch("/");

    expect(res.status).toBe(200);
    expect(await res.text()).toBe("<h1>home</h1>");
  });

  it("resolves a trailing-slash directory path to its index.html", async () => {
    await seed("docs/index.html", "<h1>docs</h1>", "text/html");

    const res = await dispatch("/docs/");

    expect(res.status).toBe(200);
    expect(await res.text()).toBe("<h1>docs</h1>");
  });

  it("returns 404 for a missing object", async () => {
    const res = await dispatch("/nope.txt");

    expect(res.status).toBe(404);
  });

  it("serves 404.html when present for a missing object", async () => {
    await seed("404.html", "<h1>not found</h1>", "text/html");

    const res = await dispatch("/nope.txt");

    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toBe("text/html");
    expect(await res.text()).toBe("<h1>not found</h1>");
  });

  it("supports HEAD without a body", async () => {
    await seed("hello.txt", "hi there", "text/plain");

    const res = await dispatch("/hello.txt", { method: "HEAD" });

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/plain");
    expect(await res.text()).toBe("");
  });

  it("rejects non-GET/HEAD methods with 405", async () => {
    const res = await dispatch("/hello.txt", { method: "POST" });

    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("GET, HEAD");
  });

  it("returns 304 when If-None-Match matches the current ETag", async () => {
    await seed("hello.txt", "hi there", "text/plain");
    const first = await dispatch("/hello.txt");
    const etag = first.headers.get("etag")!;

    const res = await dispatch("/hello.txt", { headers: { "If-None-Match": etag } });

    expect(res.status).toBe(304);
    expect(await res.text()).toBe("");
  });

  it("serves a byte range with 206 and Content-Range", async () => {
    await seed("hello.txt", "0123456789", "text/plain");

    const res = await dispatch("/hello.txt", { headers: { Range: "bytes=2-5" } });

    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe("bytes 2-5/10");
    expect(await res.text()).toBe("2345");
  });
});

describe("access seam", () => {
  it("treats every path as public in v1", async () => {
    await seed("private/secret.txt", "shh", "text/plain");

    const res = await dispatch("/private/secret.txt");

    expect(res.status).toBe(200);
  });
});
