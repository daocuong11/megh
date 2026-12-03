import { Megh } from "@meghjs/core";
import { HomeController } from "./controllers/home.controller";
import { TodoController } from "./controllers/todo.controller";
import { OpenApiConfig } from "./config/openapi.config";

const app = Megh.createApplication();

if (app.isDevelopment()) {
  app.useOpenApi(OpenApiConfig);
}

// GET /health and GET /ready.
app.useHealth();

// Live dashboard for `npx megh monit`: metrics, logs, routes and services.
// Answers only this machine unless MEGH_MONITOR_TOKEN is set.
if (app.isDevelopment() || process.env.MEGH_MONITOR_TOKEN) {
  app.useTracing();
  app.useMonitor();
}

app.useControllers([HomeController, TodoController]);

export default app;
