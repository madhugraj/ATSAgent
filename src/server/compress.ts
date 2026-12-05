/**
 * Response compression (perf evidence 2026-12-05: nothing was compressed; gzip
 * cuts server-function JSON about 6x). Lossless — the browser restores the
 * exact bytes. Streamed with CompressionStream, so large responses are never
 * buffered whole.
 *
 * Skipped: clients that don't accept gzip, HEAD, bodiless statuses, responses
 * already encoded, small bodies, and live streams (SSE / NDJSON), where
 * compression would hold back chunks the client is waiting for.
 */
const COMPRESSIBLE =
  /^(text\/(?!event-stream)|application\/(json|javascript|xml|manifest\+json|[a-z.+-]*\+json)|image\/svg\+xml)/i;
const MIN_BYTES = 1024;

export function shouldCompress(request: Request, response: Response): boolean {
  if (!response.body || request.method === "HEAD") return false;
  if (response.status < 200 || response.status === 204 || response.status === 304) return false;
  if (response.headers.has("content-encoding")) return false;
  if (!/\bgzip\b/i.test(request.headers.get("accept-encoding") ?? "")) return false;
  const type = response.headers.get("content-type") ?? "";
  if (!COMPRESSIBLE.test(type)) return false;
  const length = Number(response.headers.get("content-length") ?? NaN);
  if (Number.isFinite(length) && length < MIN_BYTES) return false;
  return true;
}

export function compressResponse(request: Request, response: Response): Response {
  if (!shouldCompress(request, response)) return response;
  const headers = new Headers(response.headers);
  headers.set("content-encoding", "gzip");
  headers.delete("content-length");
  const vary = headers.get("vary");
  if (!vary || !/accept-encoding/i.test(vary))
    headers.set("vary", vary ? `${vary}, Accept-Encoding` : "Accept-Encoding");
  return new Response(response.body!.pipeThrough(new CompressionStream("gzip")), {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
