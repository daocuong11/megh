import { Controller, Get } from '@meghjs/core';
import { HomeService } from '../services/home.service';

@Controller('/')
export class HomeController {
  constructor(private readonly homeService: HomeService) {}

  @Get()
  sayHello() {
    return this.homeService.sayHello();
  }
}
