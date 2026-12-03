import { ApiController, Get, Post, Results } from "@meghjs/core";

@ApiController("/pages")
export class PagesController {
  @Get("/")
  index() {
    return Results.View("home", { title: "Home" });
  }

  @Get("/dashboard")
  async dashboard() {
    const stats = await this.load();
    return Results.Inertia("Dashboard", { stats });
  }

  @Post("/contact")
  contact() {
    return Results.Redirect("/thanks");
  }

  private async load() {
    return { users: 1 };
  }
}
