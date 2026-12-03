import { Catch, ErrorContext, ExceptionFilter, getViewEngine } from "@meghjs/core";

const PAGES: Record<number, { title: string; message: string }> = {
  403: { title: "Not allowed", message: "Your role doesn't give you access to this page." },
  404: { title: "Not found", message: "There's nothing here. It may have been deleted." },
};

/**
 * Browsers get an error page instead of a JSON body for 403 and 404.
 * 401 is left alone: `useSession({ loginPath })` turns it into a redirect
 * to the login page. API clients (Accept: application/json) keep the JSON.
 */
@Catch()
export class HtmlErrorFilter implements ExceptionFilter {
  catch(_error: unknown, { request, reply, response }: ErrorContext) {
    const page = PAGES[response.statusCode];
    if (!page || !String(request.headers.accept ?? "").includes("text/html")) return;
    const html = getViewEngine().render("errors.error", { status: response.statusCode, ...page });
    reply.code(response.statusCode).type("text/html; charset=utf-8").send(html);
  }
}
