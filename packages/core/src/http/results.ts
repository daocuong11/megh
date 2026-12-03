/**
 * @copyright 2024
 * @author Tareq Hossain
 * @email xtrinsic96@gmail.com
 * @url https://github.com/xtareq
 */
import type { Readable } from "stream";
import { ViewResult } from "../view/result";
import { InertiaResult, type InertiaProps } from "../inertia/result";

/**
 * Non-enumerable marker the router reads to pick the response status code for
 * a plain object (see `HttpResponse.Created`). It never appears in the JSON.
 */
export const HTTP_STATUS_KEY = Symbol.for("megh:http-status");

/** Attach a status code to a plain response object without changing its JSON. */
export function withStatus<T extends object>(body: T, statusCode: number): T {
  Object.defineProperty(body, HTTP_STATUS_KEY, {
    value: statusCode,
    enumerable: false,
    configurable: true,
  });
  return body;
}

/**
 * Base class for values a route can return to control the status code,
 * headers and body. The router sends `body` with `statusCode`.
 */
export abstract class HttpResult<B = unknown> {
  abstract readonly statusCode: number;
  readonly headers: Record<string, string> = {};
  abstract readonly body: B | undefined;

  /**
   * Set a response header. Returns the result, so calls chain:
   *
   *   return Results.Ok(report).header("Cache-Control", "no-store");
   */
  header(name: string, value: string | number): this {
    this.headers[name.toLowerCase()] = String(value);
    return this;
  }

  /** Set several response headers at once. */
  withHeaders(headers: Record<string, string | number>): this {
    for (const [name, value] of Object.entries(headers))
      this.header(name, value);
    return this;
  }
}

export class Ok<T> extends HttpResult<{ data: T }> {
  readonly statusCode = 200;
  constructor(public readonly data: T) {
    super();
  }
  get body() {
    return { data: this.data };
  }
}

export class Created<T> extends HttpResult<{ data: T }> {
  readonly statusCode = 201;
  constructor(public readonly data: T) {
    super();
  }
  get body() {
    return { data: this.data };
  }
}

/** 202: the request was accepted for later processing, e.g. a queued job. */
export class Accepted<T = undefined> extends HttpResult<
  { data: T } | undefined
> {
  readonly statusCode = 202;
  constructor(public readonly data?: T) {
    super();
  }
  get body() {
    return this.data === undefined ? undefined : { data: this.data as T };
  }
}

export class NoContent extends HttpResult<undefined> {
  readonly statusCode = 204;
  readonly body = undefined;
}

export class NotFound<T = string> extends HttpResult<{
  code: 404;
  status: "Error";
  message: T;
}> {
  readonly statusCode = 404;
  constructor(public readonly message: T) {
    super();
  }
  get body() {
    return {
      code: 404 as const,
      status: "Error" as const,
      message: this.message,
    };
  }
}

/** The JSON body of an error result: the same shape Megh's error handler sends. */
export type ErrorBody<D = unknown> = {
  code: number;
  status: "Error";
  message: string;
  /** Field errors, e.g. from validation. */
  errors?: unknown;
  data?: D;
};

/**
 * A 4xx or 5xx answer with the same body as a thrown `HttpException`, for
 * routes that return their errors instead of throwing them.
 */
export class ErrorResult<D = unknown> extends HttpResult<ErrorBody<D>> {
  constructor(
    public readonly statusCode: number,
    public readonly message: string,
    public readonly extra: { errors?: unknown; data?: D } = {},
  ) {
    super();
    if (!Number.isInteger(statusCode) || statusCode < 400 || statusCode > 599) {
      throw new Error(
        `[Megh] Results.Error expects a 4xx or 5xx status code, got ${statusCode}.`,
      );
    }
  }
  get body(): ErrorBody<D> {
    const body: ErrorBody<D> = {
      code: this.statusCode,
      status: "Error",
      message: this.message,
    };
    if (this.extra.errors !== undefined) body.errors = this.extra.errors;
    if (this.extra.data !== undefined) body.data = this.extra.data;
    return body;
  }
}

/**
 * Any JSON value as it is (no `{ data }` wrapper), with any status. The value
 * is serialized here, so a string is sent as a JSON string.
 */
export class JsonResult<T = unknown> extends HttpResult<string> {
  constructor(
    public readonly value: T,
    public readonly statusCode: number = 200,
  ) {
    super();
    this.headers["content-type"] = "application/json; charset=utf-8";
  }
  get body() {
    return JSON.stringify(this.value);
  }
}

/** A string sent with its own content type (`text/plain`, `text/html`, ...). */
export class ContentResult extends HttpResult<string> {
  constructor(
    public readonly body: string,
    contentType: string,
    public readonly statusCode: number = 200,
  ) {
    super();
    this.headers["content-type"] = contentType;
  }
}

/** Just a status code, with no body. */
export class StatusResult extends HttpResult<undefined> {
  readonly body = undefined;
  constructor(public readonly statusCode: number) {
    super();
    if (!Number.isInteger(statusCode) || statusCode < 100 || statusCode > 599) {
      throw new Error(
        `[Megh] Results.Status expects a status code from 100 to 599, got ${statusCode}.`,
      );
    }
  }
}

export type FileResultOptions = {
  /** The name the browser shows or saves. Defaults to the file's own name. */
  filename?: string;
  /** Defaults to the type of `filename` (or the path), else `application/octet-stream`. */
  contentType?: string;
  /** `true`: shown in the browser (`inline`). `false`: downloaded (`attachment`). */
  inline?: boolean;
};

/**
 * A file: a path on disk, a Buffer or a stream. The router checks a path
 * before sending it, so a missing file answers 404.
 */
export class FileResult extends HttpResult<
  Readable | Buffer | Uint8Array | string
> {
  readonly statusCode = 200;
  constructor(
    public readonly source: string | Buffer | Uint8Array | Readable,
    public readonly options: FileResultOptions = {},
  ) {
    super();
  }
  get body() {
    return this.source;
  }
}

export type OkStreamOptions = {
  /** Defaults to `application/octet-stream`. */
  contentType?: string;
  /** When set, the stream is sent as an attachment with this filename. */
  filename?: string;
};

export class OkStream extends HttpResult<Readable> {
  readonly statusCode = 200;
  constructor(
    public readonly stream: Readable,
    public readonly options: OkStreamOptions = {},
  ) {
    super();
  }
  get body() {
    return this.stream;
  }
}

/** A redirect: `Location: url` with a 3xx status (302 unless given). */
export class RedirectResult extends HttpResult<undefined> {
  readonly body = undefined;
  constructor(
    public readonly url: string,
    public readonly statusCode: number = 302,
  ) {
    super();
    if (!Number.isInteger(statusCode) || statusCode < 300 || statusCode > 399) {
      throw new Error(
        `[Megh] Results.Redirect expects a 3xx status code, got ${statusCode}.`,
      );
    }
    this.headers.location = url;
  }
}

/**
 * Factory helpers for route results. Each one sets the status code:
 *
 *   return Results.Ok(user);          // 200 { data: user }
 *   return Results.Created(user, `/users/${user.id}`);  // 201 + Location
 *   return Results.Accepted({ jobId });  // 202 { data: { jobId } }
 *   return Results.NoContent();       // 204, empty body
 *   return Results.NotFound("nope");  // 404 { code, status, message }
 *   return Results.BadRequest("Invalid", errors);  // 400, also 401/403/409/422/429
 *   return Results.Error(402, "Payment required");  // any 4xx/5xx
 *   return Results.Json({ ok: true }, 200);  // any JSON, no { data } wrapper
 *   return Results.Text("pong");      // text/plain
 *   return Results.Html("<p>Hi</p>"); // text/html
 *   return Results.Status(418);       // status only
 *   return Results.File("reports/q1.pdf");  // shown inline
 *   return Results.Download(buffer, "export.csv");  // downloaded
 *   return Results.Redirect("/login");  // 302 Location: /login
 *   return Results.OkStream(stream, { contentType: "text/csv" });
 *
 * Every one of these takes `.header(name, value)`.
 *   return Results.View("pages.home", { user });  // text/html
 *   return Results.Inertia("Users/Show", { user });  // Inertia page
 */
export class Results {
  static Ok<T>(data: T): Ok<T> {
    return new Ok<T>(data);
  }
  /** 201 `{ data }`. With `location`, also sets the `Location` header. */
  static Created<T>(data: T, location?: string): Created<T> {
    const result = new Created<T>(data);
    return location === undefined
      ? result
      : result.header("location", location);
  }
  /** 202, with `{ data }` when given: accepted for later processing. */
  static Accepted<T = undefined>(data?: T): Accepted<T> {
    return new Accepted<T>(data);
  }
  static NoContent(): NoContent {
    return new NoContent();
  }
  static OkStream(stream: Readable, options?: OkStreamOptions): OkStream {
    return new OkStream(stream, options);
  }
  static NotFound<T = string>(message: T = "Not Found" as T): NotFound<T> {
    return new NotFound<T>(message);
  }
  /** 400. `errors` holds field errors, like a failed validation. */
  static BadRequest(message = "Bad Request", errors?: unknown): ErrorResult {
    return new ErrorResult(400, message, { errors });
  }
  /** 401: not signed in, or the credentials are wrong. */
  static Unauthorized(message = "Unauthorized"): ErrorResult {
    return new ErrorResult(401, message);
  }
  /** 403: signed in, but not allowed. */
  static Forbidden(message = "Forbidden"): ErrorResult {
    return new ErrorResult(403, message);
  }
  /** 409: the request conflicts with the current state, e.g. a duplicate. */
  static Conflict(message = "Conflict"): ErrorResult {
    return new ErrorResult(409, message);
  }
  /** 422. `errors` holds field errors. */
  static UnprocessableEntity(
    message = "Unprocessable Entity",
    errors?: unknown,
  ): ErrorResult {
    return new ErrorResult(422, message, { errors });
  }
  /** 429. With `retryAfter` (seconds), also sets `Retry-After`. */
  static TooManyRequests(
    message = "Too Many Requests",
    retryAfter?: number,
  ): ErrorResult {
    const result = new ErrorResult(429, message);
    return retryAfter === undefined
      ? result
      : result.header("retry-after", Math.ceil(retryAfter));
  }
  /** Any 4xx or 5xx with the error body: `{ code, status, message, data? }`. */
  static Error<D = unknown>(
    statusCode: number,
    message: string,
    data?: D,
  ): ErrorResult<D> {
    return new ErrorResult<D>(statusCode, message, { data });
  }
  /** Any JSON body as it is, without the `{ data }` wrapper. */
  static Json<T>(body: T, statusCode = 200): JsonResult<T> {
    return new JsonResult<T>(body, statusCode);
  }
  /** Plain text: `text/plain; charset=utf-8`. */
  static Text(text: string, statusCode = 200): ContentResult {
    return new ContentResult(text, "text/plain; charset=utf-8", statusCode);
  }
  /** An HTML string: `text/html; charset=utf-8`. For templates, use `Results.View`. */
  static Html(html: string, statusCode = 200): ContentResult {
    return new ContentResult(html, "text/html; charset=utf-8", statusCode);
  }
  /** Just a status code, with no body. */
  static Status(statusCode: number): StatusResult {
    return new StatusResult(statusCode);
  }
  /**
   * A file shown in the browser (`inline`), from a path, a Buffer or a
   * stream. Set `inline: false` to download it instead.
   */
  static File(
    source: string | Buffer | Uint8Array | Readable,
    options: FileResultOptions = {},
  ): FileResult {
    return new FileResult(source, { inline: true, ...options });
  }
  /** A file to download (`attachment`), saved as `filename`. */
  static Download(
    source: string | Buffer | Uint8Array | Readable,
    filename?: string,
    options: Omit<FileResultOptions, "filename" | "inline"> = {},
  ): FileResult {
    return new FileResult(source, { ...options, filename, inline: false });
  }
  /** Render a view (see `app.useViews()`) and send it as `text/html`. */
  static View(
    name: string,
    data?: Record<string, unknown>,
    statusCode?: number,
  ): ViewResult {
    return new ViewResult(name, data, statusCode);
  }
  /**
   * An Inertia page (see `app.useInertia()`): the root view as HTML on a
   * first visit, the page object as JSON for the Inertia client. Function
   * props are called only when sent.
   */
  static Inertia(component: string, props?: InertiaProps): InertiaResult {
    return new InertiaResult(component, props);
  }
  /** Redirect to `url`: 302 by default, or `statusCode` (301, 303, 307, 308). */
  static Redirect(url: string, statusCode = 302): RedirectResult {
    return new RedirectResult(url, statusCode);
  }
}

export type RouteResult<T = any> = typeof Results.Ok<T>;
