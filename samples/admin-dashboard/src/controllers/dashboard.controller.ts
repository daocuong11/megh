import { Controller, Get, Results } from "@meghjs/core";
import { DashboardService } from "../services/dashboard.service";

/** Every logged-in user sees the dashboard (the app-wide default). */
@Controller("/")
export class DashboardController {
  constructor(private readonly dashboard: DashboardService) {}

  @Get("/")
  home() {
    return Results.Redirect("/dashboard");
  }

  @Get("/dashboard")
  async index() {
    const stats = await this.dashboard.stats();
    return Results.View("dashboard", { active: "dashboard", stats });
  }
}
