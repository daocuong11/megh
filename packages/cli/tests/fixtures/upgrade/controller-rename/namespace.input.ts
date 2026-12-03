import * as megh from "@meghjs/core";

@megh.ApiController("/inertia")
export class AppController {
  @megh.Get("/")
  index() {
    return megh.Results.Inertia("Home");
  }
}
