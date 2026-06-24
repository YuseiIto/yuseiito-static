/**
 * static.yuseiito.com — serves objects from a private R2 bucket through a Worker.
 *
 * R2 is never exposed directly: every read passes through here, which lets us add
 * edge caching and (later) per-path access control in one place.
 */

const DEFAULT_CACHE_CONTROL = "public, max-age=3600";
const INDEX_FILE = "index.html";
const NOT_FOUND_KEY = "404.html";

/** Access decision for a path. v1 is public-only; this is the seam for future auth. */
type Access = "public";

/**
 * Resolve the future access policy for a path. In v1 everything is public; this
 * keeps a single place to slot in path-prefix-based Basic/Auth0 gating later.
 */
function resolveAccess(_pathname: string): Access {
  return "public";
}

/** Map a URL path to an R2 object key, resolving directories to their index file. */
function resolveKey(pathname: string): string {
  const key = decodeURIComponent(pathname.replace(/^\/+/, ""));
  if (key === "" || key.endsWith("/")) {
    return key + INDEX_FILE;
  }
  return key;
}

/** Build response headers from an R2 object, applying a default Cache-Control. */
function buildHeaders(object: R2Object): Headers {
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("etag", object.httpEtag);
  if (!headers.has("cache-control")) {
    headers.set("cache-control", DEFAULT_CACHE_CONTROL);
  }
  return headers;
}

/**
 * Compute a Content-Range header value for a satisfied ranged read.
 *
 * R2Range is a class instance whose `suffix`/`offset`/`length` all exist on the
 * prototype, so discriminate on the value type — `"suffix" in range` is always true.
 */
function contentRange(object: R2ObjectBody): string | undefined {
  const range = object.range as { offset?: number; length?: number; suffix?: number } | undefined;
  if (!range) return undefined;
  let offset: number;
  let length: number;
  if (typeof range.suffix === "number") {
    offset = object.size - range.suffix;
    length = range.suffix;
  } else {
    offset = range.offset ?? 0;
    length = range.length ?? object.size - offset;
  }
  return `bytes ${offset}-${offset + length - 1}/${object.size}`;
}

async function serveNotFound(bucket: R2Bucket, method: string): Promise<Response> {
  const page = await bucket.head(NOT_FOUND_KEY);
  if (page === null) {
    return new Response("Not Found", { status: 404 });
  }
  const headers = buildHeaders(page);
  if (method === "HEAD") {
    return new Response(null, { status: 404, headers });
  }
  const body = await bucket.get(NOT_FOUND_KEY);
  return new Response(body?.body ?? null, { status: 404, headers });
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method Not Allowed", {
        status: 405,
        headers: { allow: "GET, HEAD" },
      });
    }

    const url = new URL(request.url);
    resolveAccess(url.pathname); // v1: always public; gate would apply here later.
    const key = resolveKey(url.pathname);

    const isConditional = request.headers.has("if-none-match") || request.headers.has("if-match");
    const isRanged = request.headers.has("range");
    const cacheable = request.method === "GET" && !isConditional && !isRanged;

    const cache = caches.default;
    const cacheKey = new Request(url.toString(), { method: "GET" });
    if (cacheable) {
      const hit = await cache.match(cacheKey);
      if (hit) return hit;
    }

    if (request.method === "HEAD") {
      const object = await env.BUCKET.head(key);
      if (object === null) return serveNotFound(env.BUCKET, "HEAD");
      return new Response(null, { status: 200, headers: buildHeaders(object) });
    }

    const object = await env.BUCKET.get(key, {
      onlyIf: request.headers,
      range: isRanged ? request.headers : undefined,
    });
    if (object === null) return serveNotFound(env.BUCKET, "GET");

    const headers = buildHeaders(object);

    // No body means a conditional precondition was not met (If-None-Match matched).
    if (!("body" in object) || object.body === null) {
      return new Response(null, { status: 304, headers });
    }

    if (isRanged && object.range) {
      const range = contentRange(object);
      if (range) headers.set("content-range", range);
      return new Response(object.body, { status: 206, headers });
    }

    const response = new Response(object.body, { status: 200, headers });
    if (cacheable) {
      ctx.waitUntil(cache.put(cacheKey, response.clone()));
    }
    return response;
  },
} satisfies ExportedHandler<Env>;
