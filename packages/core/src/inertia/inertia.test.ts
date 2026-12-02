import "reflect-metadata";
import path from "path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MeghApplication } from "../core/application";
import { ApiController } from "../http/controller";
import { Get } from "../http/route-methods";
import { Results } from "../http/results";
import { ValidationErrorException } from "../errors/http-exceptions";
import { ViewEngine, setViewEngine } from "../view";
import { currentSession } from "../http/session";
import { inertia, serializePage, type InertiaOptions } from "./index";

const root = path.join(__dirname, "__fixtures__", "views");
const SECRET = "inertia-test-secret-that-is-long-enough!!";

@ApiController("/users")
class UsersController {
  @Get("/:id")
  show() {
    return Results.Inertia("Users/Show", { user: { id: 42, name: "Ana" } });
  }
}

const apps: MeghApplication[] = [];

async function boot(
  setup: (app: MeghApplication) => void,
  options: InertiaOptions | null = { version: "v1" },
) {
  vi.spyOn(console, "log").mockImplementation(() => {});
  const app = MeghApplication.getInternalApp();
  app.useErrorLogger(false);
  app.useViews(new ViewEngine({ root, cache: false }));
  app.getViews().share("appTitle", "Megh");
  if (options) app.useInertia(options);
  setup(app);
  apps.push(app);
  const before = process.listeners("SIGTERM");
  await app.run(0, { host: "127.0.0.1" });
  for (const sig of ["SIGTERM", "SIGINT"] as const) {
    for (const l of process.listeners(sig)) {
      if (!before.includes(l)) process.removeListener(sig, l);
    }
  }
  return app;
}

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(apps.splice(0).map((a) => a.close()));
  setViewEngine(undefined);
});

const inertiaHeaders = (extra: Record<string, string> = {}) => ({
  "x-inertia": "true",
  "x-inertia-version": "v1",
  ...extra,
});

/** The page object embedded in an HTML response. */
function pageFromHtml(html: string) {
  const m = html.match(
    /<script data-page="(\w+)" type="application\/json">([\s\S]*?)<\/script>/,
  );
  if (!m) throw new Error("no page script in:\n" + html);
  return { id: m[1], page: JSON.parse(m[2]) };
}

describe("Inertia first visit (HTML)", () => {
  it("renders the root view with the page script and mount element", async () => {
    const app = await boot((a) => a.useControllers([UsersController]));
    const res = await app.inject({
      method: "GET",
      url: "/users/42?tab=profile",
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(res.headers.vary).toBe("X-Inertia");
    expect(res.body).toContain("<script type=\"module\" src=\"/build/app.js\">");
    expect(res.body).toContain("<div id=\"app\"></div>");
    const { id, page } = pageFromHtml(res.body);
    expect(id).toBe("app");
    expect(page).toEqual({
      component: "Users/Show",
      props: { user: { id: 42, name: "Ana" }, errors: {} },
      url: "/users/42?tab=profile",
      version: "v1",
    });
  });

  it("uses a custom root id in both places", async () => {
    const app = await boot((a) => a.mapGet("/", () => inertia("Home")), {
      rootId: "root",
    });
    const res = await app.inject("/");
    expect(res.body).toContain(
      "<script data-page=\"root\" type=\"application/json\">",
    );
    expect(res.body).toContain("<div id=\"root\"></div>");
  });

  it("keeps </script> in props from closing the page script", async () => {
    const evil = "</script><script>alert(1)</script><!--&";
    const app = await boot((a) =>
      a.mapGet("/", () => Results.Inertia("Home", { evil })),
    );
    const res = await app.inject("/");
    expect(res.body.match(/<\/script>/g)?.length).toBe(2); // asset + page
    expect(pageFromHtml(res.body).page.props.evil).toBe(evil);
  });
});

describe("Inertia visits (JSON)", () => {
  it("returns the same page object as JSON with protocol headers", async () => {
    const app = await boot((a) => a.useControllers([UsersController]));
    const html = await app.inject("/users/42?tab=profile");
    const res = await app.inject({
      method: "GET",
      url: "/users/42?tab=profile",
      headers: inertiaHeaders(),
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toMatch(/^application\/json/);
    expect(res.headers["x-inertia"]).toBe("true");
    expect(res.headers.vary).toBe("X-Inertia");
    expect(res.json()).toEqual(pageFromHtml(html.body).page);
  });

  it("keeps existing Vary values", async () => {
    const app = await boot((a) =>
      a.mapGet("/", () => inertia("Home").header("vary", "Accept-Encoding")),
    );
    const res = await app.inject({ url: "/", headers: inertiaHeaders() });
    expect(res.headers.vary).toBe("Accept-Encoding, X-Inertia");
  });

  it("adds Vary: X-Inertia to other responses too", async () => {
    const app = await boot((a) => a.mapGet("/plain", () => ({ ok: true })));
    const res = await app.inject("/plain");
    expect(res.json()).toEqual({ ok: true });
    expect(res.headers.vary).toBe("X-Inertia");
  });

  it("does not treat other X-Inertia values as Inertia visits", async () => {
    const app = await boot((a) => a.mapGet("/", () => inertia("Home")));
    const res = await app.inject({ url: "/", headers: { "x-inertia": "1" } });
    expect(res.headers["content-type"]).toBe("text/html; charset=utf-8");
  });
});

describe("Inertia props", () => {
  it("merges shared props under route props, per request", async () => {
    let n = 0;
    const app = await boot((a) => {
      a.shareInertia("appName", "Megh");
      a.shareInertia({ title: "Shared", hits: () => ++n });
      a.mapGet("/", () => inertia("Home", { title: "Route" }));
    });
    const one = await app.inject({ url: "/", headers: inertiaHeaders() });
    const two = await app.inject({ url: "/", headers: inertiaHeaders() });
    expect(one.json().props).toEqual({
      appName: "Megh",
      title: "Route",
      hits: 1,
      errors: {},
    });
    expect(two.json().props.hits).toBe(2);
  });

  it("does not leak per-request shared values between users", async () => {
    const app = await boot((a) => {
      a.shareInertia("who", ({ headers }) => headers["x-user"]);
      a.mapGet("/", async () => {
        await new Promise((r) => setTimeout(r, 5));
        return inertia("Home");
      });
    });
    const [a, b] = await Promise.all(
      ["ana", "bob"].map((u) =>
        app.inject({ url: "/", headers: inertiaHeaders({ "x-user": u }) }),
      ),
    );
    expect(a.json().props.who).toBe("ana");
    expect(b.json().props.who).toBe("bob");
  });

  it("partial reloads send only the asked props and skip the rest", async () => {
    const stats = vi.fn(() => ({ total: 3 }));
    const app = await boot((a) => {
      a.shareInertia("appName", "Megh");
      a.mapGet("/", () =>
        inertia("Users/Index", { users: () => ["ana"], stats }),
      );
    });
    const res = await app.inject({
      url: "/",
      headers: inertiaHeaders({
        "x-inertia-partial-component": "Users/Index",
        "x-inertia-partial-data": "users, nope",
      }),
    });
    expect(res.json().props).toEqual({ users: ["ana"], errors: {} });
    expect(stats).not.toHaveBeenCalled();

    const except = await app.inject({
      url: "/",
      headers: inertiaHeaders({
        "x-inertia-partial-component": "Users/Index",
        "x-inertia-partial-except": "users,appName",
      }),
    });
    expect(except.json().props).toEqual({ stats: { total: 3 }, errors: {} });
  });

  it("ignores partial headers for another component", async () => {
    const app = await boot((a) =>
      a.mapGet("/", () => inertia("Home", { a: 1, b: 2 })),
    );
    const res = await app.inject({
      url: "/",
      headers: inertiaHeaders({
        "x-inertia-partial-component": "Other",
        "x-inertia-partial-data": "a",
      }),
    });
    expect(res.json().props).toEqual({ a: 1, b: 2, errors: {} });
  });
});

describe("Inertia asset versions", () => {
  it("answers a stale version on GET with 409 and the location", async () => {
    const app = await boot((a) => a.useControllers([UsersController]), {
      version: () => "v2",
    });
    const res = await app.inject({
      url: "/users/42?tab=x",
      headers: inertiaHeaders(),
    });
    expect(res.statusCode).toBe(409);
    expect(res.headers["x-inertia-location"]).toMatch(
      /^http:\/\/[^/]+\/users\/42\?tab=x$/,
    );
    expect(res.headers["x-inertia-version"]).toBe("v2");
    expect(res.headers["x-inertia"]).toBeUndefined();
  });

  it("does not check versions on ordinary requests or mutations", async () => {
    const app = await boot((a) => {
      a.mapGet("/", () => inertia("Home"));
      a.mapPost("/", () => inertia("Home"));
    });
    const html = await app.inject("/");
    expect(html.statusCode).toBe(200);
    const post = await app.inject({
      method: "POST",
      url: "/",
      headers: inertiaHeaders({ "x-inertia-version": "old" }),
    });
    expect(post.statusCode).toBe(200);
  });
});

describe("Inertia redirects and errors", () => {
  it("turns 302 into 303 after PUT/PATCH/DELETE from the client only", async () => {
    const app = await boot((a) => {
      a.mapPut("/x", () => Results.Redirect("/done"));
      a.mapPost("/x", () => Results.Redirect("/done"));
    });
    const put = await app.inject({
      method: "PUT",
      url: "/x",
      headers: inertiaHeaders(),
    });
    expect(put.statusCode).toBe(303);
    expect(put.headers.location).toBe("/done");
    const plainPut = await app.inject({ method: "PUT", url: "/x" });
    expect(plainPut.statusCode).toBe(302);
    const post = await app.inject({
      method: "POST",
      url: "/x",
      headers: inertiaHeaders(),
    });
    expect(post.statusCode).toBe(302);
  });

  it("flashes validation errors and shows them on the next page", async () => {
    const app = await boot((a) => {
      a.useSession({ secret: SECRET });
      a.mapGet("/form", () => inertia("Form"));
      a.mapPost("/form", () => {
        // Something in the session, so the visitor gets a cookie.
        currentSession()?.set("seen", true);
        throw new ValidationErrorException("Validation failed", [
          { path: "name", constraints: { isNotEmpty: "name is required" } },
        ]);
      });
    });
    const post = await app.inject({
      method: "POST",
      url: "/form",
      headers: inertiaHeaders({ referer: "http://evil.test/steal" }),
    });
    expect(post.statusCode).toBe(303);
    expect(post.headers.location).toBe("/");
    const cookie = String(post.headers["set-cookie"]).split(";")[0];

    const next = await app.inject({
      url: "/form",
      headers: inertiaHeaders({ cookie }),
    });
    expect(next.json().props.errors).toEqual({ name: "name is required" });

    // Flashed once: gone on the following request.
    const after = await app.inject({
      url: "/form",
      headers: inertiaHeaders({ cookie }),
    });
    expect(after.json().props.errors).toEqual({});

    // Another visitor never sees them.
    const other = await app.inject({ url: "/form", headers: inertiaHeaders() });
    expect(other.json().props.errors).toEqual({});
  });

  it("puts errors under the error bag the client names", async () => {
    const app = await boot((a) => {
      a.useSession({ secret: SECRET });
      a.mapGet("/form", () => inertia("Form"));
      a.mapPost("/form", () => {
        throw new ValidationErrorException("bad", [
          { path: "email", constraints: { isEmail: "email is invalid" } },
        ]);
      });
    });
    const post = await app.inject({
      method: "POST",
      url: "/form",
      headers: inertiaHeaders({
        "x-inertia-error-bag": "login",
        referer: "http://localhost:80/form",
        host: "localhost:80",
      }),
    });
    expect(post.statusCode).toBe(303);
    expect(post.headers.location).toBe("/form");
    const cookie = String(post.headers["set-cookie"]).split(";")[0];
    const next = await app.inject({
      url: "/form",
      headers: inertiaHeaders({ cookie }),
    });
    expect(next.json().props.errors).toEqual({
      login: { email: "email is invalid" },
    });
  });

  it("leaves validation errors alone for non-Inertia requests", async () => {
    const app = await boot((a) => {
      a.useSession({ secret: SECRET });
      a.mapPost("/form", () => {
        throw new ValidationErrorException("bad", [
          { path: "name", constraints: { isNotEmpty: "required" } },
        ]);
      });
    });
    const res = await app.inject({ method: "POST", url: "/form" });
    expect(res.statusCode).toBe(400);
  });
});

describe("Inertia setup errors", () => {
  it("answers 500 when useInertia() was not called", async () => {
    const app = await boot((a) => a.mapGet("/", () => inertia("Home")), null);
    const res = await app.inject("/");
    expect(res.statusCode).toBe(500);
  });

  it("answers 500 when the root view is missing", async () => {
    const app = await boot((a) => a.mapGet("/", () => inertia("Home")), {
      rootView: "missing",
    });
    expect((await app.inject("/")).statusCode).toBe(500);
  });

  it("fails a root view that has no @inertia data", async () => {
    const engine = new ViewEngine({ root, cache: false });
    expect(() => engine.renderString("@inertia")).toThrow(/root view/);
  });

  it("rejects bad options and names", () => {
    const app = MeghApplication.getInternalApp();
    expect(() => app.shareInertia("a", 1)).toThrow(/useInertia/);
    expect(() => app.useInertia({ rootId: "x\" onload=\"" })).toThrow(/rootId/);
    expect(() => inertia("")).toThrow(/component/);
  });

  it("serializes to valid JSON without raw <", () => {
    const page = {
      component: "A",
      props: { errors: {}, s: "<b>&</b>" },
      url: "/",
      version: "",
    };
    const json = serializePage(page);
    expect(json).not.toMatch(/[<>&]/);
    expect(JSON.parse(json)).toEqual(page);
  });
});
