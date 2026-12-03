import {
  ApiController, Controller,
  Get,
  Results,
} from "@meghjs/core";

@Controller({ path: "/" })
export class HomeController {
  @Get()
  index() {
    return Results.View("index");
  }
}

@ApiController("/api/users")
export class UserController {
  @Get()
  list() {
    return Results.Ok([]);
  }
}
