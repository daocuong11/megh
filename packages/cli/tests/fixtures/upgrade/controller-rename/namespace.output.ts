import * as megh from "@meghjs/core";

@megh.Controller("/inertia")
export class AppController {
  @megh.Get("/")
  index() {
    return megh.Results.Inertia("Home");
  }
}
