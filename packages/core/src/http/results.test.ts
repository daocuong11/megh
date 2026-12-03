import "reflect-metadata";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { Readable } from "stream";
import { MeghApplication } from "../core/application";
import { Controller } from "./controller";
import { Get } from "./route-methods";
import { Results } from "./results";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "megh-results-"));
const pdf = path.join(dir, "report.pdf");
fs.writeFileSync(pdf, "%PDF-1.4 test");

@Controller("/r")
class ResultsController {
  @Get("/created")
  created() {
    return Results.Created({ id: 7 }, "/users/7");
  }
  @Get("/accepted")
  accepted() {
    return Results.Accepted({ jobId: "j1" });
  }
  @Get("/accepted-empty")
  acceptedEmpty() {
    return Results.Accepted();
  }
  @Get("/not-found-default")
  notFoundDefault() {
    return Results.NotFound();
  }
  @Get("/bad-request")
  badRequest() {
    return Results.BadRequest("Invalid input", { email: ["required"] });
  }
  @Get("/unauthorized")
  unauthorized() {
    return Results.Unauthorized();
  }
  @Get("/forbidden")
  forbidden() {
    return Results.Forbidden("No access");
  }
  @Get("/conflict")
  conflict() {
    return Results.Conflict("Email taken");
  }
  @Get("/unprocessable")
  unprocessable() {
    return Results.UnprocessableEntity("Invalid", { name: ["too short"] });
  }
  @Get("/too-many")
  tooMany() {
    return Results.TooManyRequests("Slow down", 30);
  }
  @Get("/error")
  error() {
    return Results.Error(402, "Payment required", { plan: "pro" });
  }
  @Get("/json")
  json() {
    return Results.Json({ ok: true }, 207);
  }
  @Get("/json-string")
  jsonString() {
    return Results.Json("ok");
  }
  @Get("/text")
  text() {
    return Results.Text("pong");
  }
  @Get("/html")
  html() {
    return Results.Html("<p>Hi</p>", 201);
  }
  @Get("/status")
  status() {
    return Results.Status(418);
  }
  @Get("/header")
  header() {
    return Results.Ok({ a: 1 })
      .header("Cache-Control", "no-store")
      .withHeaders({ "X-Trace": "t1", "X-Count": 2 });
  }
  @Get("/file")
  file() {
    return Results.File(pdf);
  }
  @Get("/file-missing")
  fileMissing() {
    return Results.File(path.join(dir, "missing.pdf"));
  }
  @Get("/download-buffer")
  downloadBuffer() {
    return Results.Download(Buffer.from("a,b\n"), "export.csv");
  }
  @Get("/download-stream")
  downloadStream() {
    return Results.Download(Readable.from(["x"]), "x.txt", {
      contentType: "text/plain",
    });
  }
  @Get("/download-path")
  downloadPath() {
    return Results.Download(pdf);
  }
}

let app: MeghApplication;

beforeAll(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  app = MeghApplication.getInternalApp();
  app.useErrorLogger(false);
  app.useControllers([ResultsController]);
  await app.run(0);
});

afterAll(async () => {
  await app.close();
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

const get = (url: string) => app.inject({ method: "GET", url: `/r${url}` });

describe("Results: success", () => {
  it("Created sets Location when given", async () => {
    const res = await get("/created");
    expect(res.statusCode).toBe(201);
    expect(res.headers.location).toBe("/users/7");
    expect(res.json()).toEqual({ data: { id: 7 } });
  });

  it("Accepted answers 202, with or without data", async () => {
    const res = await get("/accepted");
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ data: { jobId: "j1" } });
    const empty = await get("/accepted-empty");
    expect(empty.statusCode).toBe(202);
    expect(empty.body).toBe("");
  });
});

describe("Results: errors use the error handler's body", () => {
  it.each([
    ["/not-found-default", 404, { message: "Not Found" }],
    [
      "/bad-request",
      400,
      { message: "Invalid input", errors: { email: ["required"] } },
    ],
    ["/unauthorized", 401, { message: "Unauthorized" }],
    ["/forbidden", 403, { message: "No access" }],
    ["/conflict", 409, { message: "Email taken" }],
    [
      "/unprocessable",
      422,
      { message: "Invalid", errors: { name: ["too short"] } },
    ],
    ["/too-many", 429, { message: "Slow down" }],
    ["/error", 402, { message: "Payment required", data: { plan: "pro" } }],
  ])("%s → %i", async (url, code, extra) => {
    const res = await get(url);
    expect(res.statusCode).toBe(code);
    expect(res.json()).toEqual({ code, status: "Error", ...extra });
  });

  it("TooManyRequests sets Retry-After", async () => {
    expect((await get("/too-many")).headers["retry-after"]).toBe("30");
  });

  it("refuses status codes outside their range", () => {
    expect(() => Results.Error(200, "no")).toThrow(/4xx or 5xx/);
    expect(() => Results.Status(99)).toThrow(/100 to 599/);
  });
});

describe("Results: raw bodies", () => {
  it("Json sends the value as it is, with its status", async () => {
    const res = await get("/json");
    expect(res.statusCode).toBe(207);
    expect(res.json()).toEqual({ ok: true });
    expect((await get("/json-string")).body).toBe(JSON.stringify("ok"));
  });

  it("Text and Html set their content types", async () => {
    const text = await get("/text");
    expect(text.headers["content-type"]).toBe("text/plain; charset=utf-8");
    expect(text.body).toBe("pong");
    const html = await get("/html");
    expect(html.statusCode).toBe(201);
    expect(html.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(html.body).toBe("<p>Hi</p>");
  });

  it("Status sends only a status code", async () => {
    const res = await get("/status");
    expect(res.statusCode).toBe(418);
    expect(res.body).toBe("");
  });

  it("header() and withHeaders() chain on any result", async () => {
    const res = await get("/header");
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.headers["x-trace"]).toBe("t1");
    expect(res.headers["x-count"]).toBe("2");
    expect(res.json()).toEqual({ data: { a: 1 } });
  });
});

describe("Results: files", () => {
  it("File shows a path inline, with its type and length", async () => {
    const res = await get("/file");
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("application/pdf");
    expect(res.headers["content-disposition"]).toMatch(
      /^inline; filename="report.pdf"/,
    );
    expect(res.headers["content-length"]).toBe(String("%PDF-1.4 test".length));
    expect(res.body).toBe("%PDF-1.4 test");
  });

  it("File answers 404 for a missing path", async () => {
    const res = await get("/file-missing");
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ code: 404, message: "File not found." });
  });

  it("Download sends a Buffer, a stream or a path as an attachment", async () => {
    const buf = await get("/download-buffer");
    expect(buf.headers["content-type"]).toMatch(/^text\/csv/);
    expect(buf.headers["content-disposition"]).toMatch(
      /^attachment; filename="export.csv"/,
    );
    expect(buf.body).toBe("a,b\n");

    const stream = await get("/download-stream");
    expect(stream.headers["content-type"]).toBe("text/plain");
    expect(stream.body).toBe("x");

    const byPath = await get("/download-path");
    expect(byPath.headers["content-disposition"]).toMatch(
      /^attachment; filename="report.pdf"/,
    );
  });
});
