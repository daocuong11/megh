import { AppMiddleware, HttpExceptions, IRequest, MeghMiddleware } from "@meghjs/core";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * CSRF protection for the forms: a POST (PUT, PATCH, DELETE) must come
 * from a page on this site.
 *
 * Browsers send an `Origin` header with every cross-site form POST, so a
 * request whose Origin (or, failing that, Referer) is another site is
 * refused. The session cookie is also `SameSite=Lax`, so other sites'
 * forms don't carry it in the first place; this check is the second layer.
 * Requests with neither header (curl, tests) aren't browsers with a victim's
 * cookie, so they pass.
 */
@AppMiddleware
export class SameOriginMiddleware extends MeghMiddleware {
  async invoke(req: IRequest) {
    if (SAFE_METHODS.has(req.method)) return req;

    const source = req.headers.origin ?? req.headers.referer;
    if (!source) return req;

    let host: string | undefined;
    try {
      host = new URL(String(source)).host;
    } catch {
      host = undefined;
    }
    if (host !== req.headers.host) {
      throw HttpExceptions.forbidden("Cross-site form submissions are not allowed.");
    }
    return req;
  }
}
