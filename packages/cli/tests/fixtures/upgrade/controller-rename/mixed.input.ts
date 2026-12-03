import { ApiController, Get, Results } from "@meghjs/core";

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
