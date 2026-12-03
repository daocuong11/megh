import { ApiController, Results } from "./my-framework";

@ApiController("/")
export class HomeController {
  index() {
    return Results.View("index");
  }
}
