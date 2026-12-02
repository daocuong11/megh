import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { SystemUseError } from "../common/exceptions/system-exception";
import { ValidationErrorException } from "../errors/http-exceptions";
import type { ErrorContext } from "../errors/exception-filter";
import { sessionOf, type MeghSession } from "../http/session";
import { getViewEngine } from "../view/engine";
import { HtmlString } from "../view/runtime";
import { viteOf } from "../vite/vite";
import type { InertiaProp, InertiaResult } from "./result";

export type InertiaOptions = {
  /** The view holding the HTML document for first visits. Defaults to `"app"`. */
  rootView?: string;
  /** The id of the element the client mounts on. Defaults to `"app"`. */
  rootId?: string;
  /**
   * The asset version, e.g. a hash of the frontend build manifest. When the
   * client's version differs, an Inertia GET gets a 409 and the browser
   * reloads the page. A function is called once per request; it must return
   * the same value for the whole deployment. Defaults to the build's version
   * when `app.useVite()` is on, else `""` (no checks).
   */
  version?: string | (() => string | Promise<string>);
};

/** What a shared-prop function receives. */
export type InertiaContext = {
  readonly method: string;
  /** Path and query string, as received. */
  readonly url: string;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  /** The session, when `app.useSession()` is on. */
  readonly session: MeghSession | undefined;
};

export type InertiaSharedProp =
  unknown | ((ctx: InertiaContext) => unknown | Promise<unknown>);

/** The page object Inertia sends on every response. */
export type InertiaPage = {
  component: string;
  props: Record<string, unknown> & { errors: Record<string, unknown> };
  url: string;
  version: string;
};

/** Session key the validation errors are flashed under. */
export const INERTIA_ERRORS_KEY = "errors";

const ROOT_ID = /^[A-Za-z][\w-]*$/;
/** Methods whose 302 must become 303 so the client follows with a GET. */
const SEE_OTHER_METHODS = new Set(["PUT", "PATCH", "DELETE", "QUERY"]);
const versions = new WeakMap<FastifyRequest, string>();

/** @internal App-scoped Inertia settings, held on the Fastify instance. */
export class InertiaConfig {
  readonly rootView: string;
  readonly rootId: string;
  private readonly version: InertiaOptions["version"];
  private readonly shared = new Map<string, InertiaSharedProp>();

  constructor(options: InertiaOptions = {}) {
    const { rootView = "app", rootId = "app", version } = options;
    if (typeof rootView !== "string" || rootView === "") {
      throw new SystemUseError(
        "[Megh] useInertia() rootView must be a view name.",
      );
    }
    if (typeof rootId !== "string" || !ROOT_ID.test(rootId)) {
      throw new SystemUseError(
        `[Megh] useInertia() rootId must be a simple element id such as "app"; got ${JSON.stringify(rootId)}.`,
      );
    }
    if (
      version !== undefined &&
      typeof version !== "string" &&
      typeof version !== "function"
    ) {
      throw new SystemUseError(
        "[Megh] useInertia() version must be a string or a function returning one.",
      );
    }
    this.rootView = rootView;
    this.rootId = rootId;
    this.version = version;
  }

  share(key: string, value: InertiaSharedProp) {
    if (typeof key !== "string" || key === "") {
      throw new SystemUseError("[Megh] shareInertia() needs a prop name.");
    }
    this.shared.set(key, value);
  }

  /** The asset version for this request, resolved once and remembered. */
  async versionFor(request: FastifyRequest): Promise<string> {
    const known = versions.get(request);
    if (known !== undefined) return known;
    const value =
      this.version === undefined
        ? (viteOf(request.server)?.version() ?? "")
        : typeof this.version === "function"
          ? await this.version()
          : this.version;
    const version = value == null ? "" : String(value);
    versions.set(request, version);
    return version;
  }

  sharedEntries() {
    return this.shared.entries();
  }
}

const CONFIG_KEY = "meghInertia";

/** @internal The config `useInertia()` installed, if any. */
export function inertiaConfigOf(
  instance: FastifyInstance,
): InertiaConfig | undefined {
  return (instance as unknown as Record<string, InertiaConfig | undefined>)[
    CONFIG_KEY
  ];
}

// ─── Request helpers ─────────────────────────────────────────────────────────

function header(request: FastifyRequest, name: string): string | undefined {
  const value = request.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

/** True only for requests from the Inertia client. */
export function isInertiaRequest(request: FastifyRequest): boolean {
  return header(request, "x-inertia") === "true";
}

function list(value: string | undefined): string[] {
  if (!value) return [];
  return value
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Add `token` to the response's `Vary` header without dropping others. */
function addVary(reply: FastifyReply, token: string) {
  const current = reply.getHeader("vary");
  const tokens = (
    Array.isArray(current) ? current.join(",") : String(current ?? "")
  )
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
  if (tokens.includes("*")) return;
  if (tokens.some((t) => t.toLowerCase() === token.toLowerCase())) return;
  reply.header("vary", [...tokens, token].join(", "));
}

function contextOf(request: FastifyRequest): InertiaContext {
  return {
    method: request.method,
    url: request.url,
    headers: request.headers,
    session: sessionOf(request),
  };
}

// ─── Props ───────────────────────────────────────────────────────────────────

/** Errors flashed by the previous request, as an object (empty: `{}`). */
function errorsFor(request: FastifyRequest): Record<string, unknown> {
  const flashed = sessionOf(request)?.get<unknown>(INERTIA_ERRORS_KEY);
  const errors =
    flashed && typeof flashed === "object" && !Array.isArray(flashed)
      ? { ...(flashed as Record<string, unknown>) }
      : {};
  const bag = header(request, "x-inertia-error-bag");
  if (bag && Object.keys(errors).length) return { [bag]: errors };
  return errors;
}

/**
 * Merge framework defaults, shared props and route props (later wins), keep
 * only the props a partial reload asked for, then resolve them. Functions
 * that were filtered out are never called.
 */
async function resolveProps(
  request: FastifyRequest,
  config: InertiaConfig,
  result: InertiaResult,
): Promise<InertiaPage["props"]> {
  const ctx = contextOf(request);
  const candidates = new Map<string, () => unknown>();
  for (const [key, value] of config.sharedEntries()) {
    candidates.set(key, () =>
      typeof value === "function"
        ? (value as (c: InertiaContext) => unknown)(ctx)
        : value,
    );
  }
  for (const key of Object.keys(result.props)) {
    const value: InertiaProp = result.props[key];
    candidates.set(key, () =>
      typeof value === "function" ? (value as () => unknown)() : value,
    );
  }

  const partial =
    isInertiaRequest(request) &&
    header(request, "x-inertia-partial-component") === result.component;
  let keys = [...candidates.keys()];
  if (partial) {
    const only = list(header(request, "x-inertia-partial-data"));
    const except = new Set(list(header(request, "x-inertia-partial-except")));
    if (only.length) {
      const wanted = new Set(only);
      keys = keys.filter((k) => wanted.has(k));
    }
    keys = keys.filter((k) => !except.has(k));
  }

  const entries = await Promise.all(
    keys
      .filter((k) => k !== "errors")
      .map(async (k) => [k, await candidates.get(k)!()] as const),
  );
  // `errors` is always sent. A route or shared `errors` prop replaces the
  // session's, as any later prop does.
  const errors = candidates.has("errors")
    ? await candidates.get("errors")!()
    : errorsFor(request);
  return Object.fromEntries([
    ...entries,
    ["errors", errors ?? {}],
  ]) as InertiaPage["props"];
}

/** Build the page object both response forms send. */
export async function buildPage(
  request: FastifyRequest,
  config: InertiaConfig,
  result: InertiaResult,
): Promise<InertiaPage> {
  return {
    component: result.component,
    props: await resolveProps(request, config, result),
    url: request.url,
    version: await config.versionFor(request),
  };
}

/**
 * JSON for a `<script type="application/json">` element. `<`, `>` and `&`
 * become `<` etc. so a prop cannot close the element; the result is
 * still valid JSON and is not HTML-entity encoded.
 */
export function serializePage(page: InertiaPage): string {
  return JSON.stringify(page).replace(
    /[<>&]/g,
    (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"),
  );
}

/** The page-data script and mount element for the root view. */
export function inertiaMarkup(page: InertiaPage, rootId: string): HtmlString {
  return new HtmlString(
    `<script data-page="${rootId}" type="application/json">${serializePage(page)}</script>\n` +
      `<div id="${rootId}"></div>`,
  );
}

// ─── Responses ───────────────────────────────────────────────────────────────

/** @internal Send an `InertiaResult` as HTML or as the page JSON. */
export async function sendInertia(res: FastifyReply, result: InertiaResult) {
  const request = res.request;
  const config = inertiaConfigOf(res.server);
  if (!config) {
    throw new SystemUseError(
      "[Megh] Results.Inertia() needs app.useInertia() to be called first.",
    );
  }
  const page = await buildPage(request, config, result);
  for (const [k, v] of Object.entries(result.headers)) res.header(k, v);
  addVary(res, "X-Inertia");

  if (isInertiaRequest(request)) {
    return res
      .code(200)
      .header("X-Inertia", "true")
      .type("application/json; charset=utf-8")
      .send(JSON.stringify(page));
  }

  // Render first: if the view throws, the error handler can still answer.
  const session = sessionOf(request);
  const html = getViewEngine().render(config.rootView, {
    ...(session ? { session } : {}),
    page,
    inertia: inertiaMarkup(page, config.rootId),
  });
  return res.code(200).type("text/html; charset=utf-8").send(html);
}

/** `https://host/path?query` for the current request. */
function absoluteUrl(request: FastifyRequest) {
  return `${request.protocol}://${request.host}${request.url}`;
}

/** Turn a validation failure into `{ field: message }`. */
function errorBag(error: ValidationErrorException): Record<string, string> {
  const bag: Record<string, string> = {};
  for (const issue of error.errors ?? []) {
    if (!issue || typeof issue !== "object") continue;
    const { path, field, constraints, message } = issue as Record<
      string,
      unknown
    >;
    const key =
      typeof path === "string"
        ? path
        : typeof field === "string"
          ? field
          : undefined;
    if (!key || key in bag) continue;
    if (constraints && typeof constraints === "object") {
      const first = Object.values(constraints as Record<string, unknown>)[0];
      if (first !== undefined) bag[key] = String(first);
    } else if (typeof message === "string") {
      bag[key] = message;
    }
  }
  return bag;
}

/** Where "back" is: the Referer when it is this site, else `/`. */
function backUrl(request: FastifyRequest): string {
  const referer = header(request, "referer");
  if (referer) {
    try {
      const url = new URL(referer);
      // Both sides through URL, so default ports compare equal.
      const self = new URL(`${request.protocol}://${request.host}`);
      if (url.origin === self.origin) return url.pathname + url.search;
    } catch {
      // Not a URL: fall back.
    }
  }
  return "/";
}

/**
 * @internal The exception filter `useInertia()` installs: a validation
 * failure on an Inertia form visit is flashed to the session and the client
 * is sent back, where the page's `errors` prop shows it.
 */
export function inertiaValidationFilter(error: unknown, ctx: ErrorContext) {
  const { request, reply } = ctx;
  if (!(error instanceof ValidationErrorException)) return undefined;
  if (!isInertiaRequest(request)) return undefined;
  const session = sessionOf(request);
  if (!session) return undefined;
  const bag = errorBag(error);
  if (!Object.keys(bag).length) return undefined;
  const name = header(request, "x-inertia-error-bag");
  session.flash(INERTIA_ERRORS_KEY, name ? { [name]: bag } : bag);
  return reply.redirect(backUrl(request), 303);
}

/**
 * @internal Install the protocol hooks: asset-version checks, 303 for
 * redirects after PUT/PATCH/DELETE, and `Vary: X-Inertia` on every response.
 */
export function installInertia(app: FastifyInstance, config: InertiaConfig) {
  app.decorate(CONFIG_KEY, config);

  app.addHook("preHandler", async (request, reply) => {
    if (!isInertiaRequest(request)) return;
    if (request.method !== "GET" && request.method !== "HEAD") return;
    const current = await config.versionFor(request);
    const given = header(request, "x-inertia-version") ?? "";
    if (given === current) return;
    // Keep flashed data for the reload that follows.
    sessionOf(request)?.reflash();
    addVary(reply, "X-Inertia");
    return reply
      .code(409)
      .header("X-Inertia-Location", absoluteUrl(request))
      .header("X-Inertia-Version", current)
      .send();
  });

  app.addHook("onSend", async (request, reply, payload) => {
    addVary(reply, "X-Inertia");
    if (
      reply.statusCode === 302 &&
      isInertiaRequest(request) &&
      SEE_OTHER_METHODS.has(request.method)
    ) {
      reply.code(303);
    }
    return payload;
  });
}
