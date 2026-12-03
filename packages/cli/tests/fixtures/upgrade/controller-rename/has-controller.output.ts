import { Controller, Get, Results } from "@meghjs/core";

@Controller("/")
export class HomeController {
  @Get()
  index() {
    return Results.View("index");
  }
}

@Controller("/about")
export class AboutController {
  @Get()
  index() {
    return Results.View("about");
  }
}
