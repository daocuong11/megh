import { ApiController, Get, Results } from "@meghjs/core";

// TODO(megh-upgrade): ShopController has views (home) and JSON routes (products). Move the views to a class with @Controller; @ApiController answers JSON only. See https://meghjs.github.io/next/getting-started/upgrading-next#views-and-inertia-need-controller
@ApiController
export class ShopController {
  @Get("/")
  home() {
    return Results.View("shop/home");
  }

  @Get("/api/products")
  products() {
    return [{ id: 1 }];
  }
}
