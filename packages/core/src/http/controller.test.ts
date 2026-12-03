import "reflect-metadata";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  Controller,
  createControllerDecorator,
  ControllerOptions,
} from "./controller";
import { Injectable } from "../di";
import * as containerModule from "../common/container";
describe("Controller Decorators", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("Controller", () => {
    it("should apply metadata and Service decorator when used as a class decorator", () => {
      const registerControllerSpy = vi.spyOn(
        containerModule,
        "registerController",
      );

      @Controller
      class TestController {}

      expect(
        Reflect.getMetadata(
          containerModule.API_CONTROLLER_METADATA_KEY,
          TestController,
        ),
      ).toBe(true);
      expect(registerControllerSpy).toHaveBeenCalledWith(TestController);
      expect(
        Reflect.getMetadata(
          containerModule.CONTROLLER_META_KEY,
          TestController,
        ),
      ).toEqual({
        type: "api",
        path: "/",
        options: {},
      });
    });

    it("should apply metadata and Service decorator when used with a path", () => {
      const registerControllerSpy = vi.spyOn(
        containerModule,
        "registerController",
      );

      @Controller("/test")
      class TestController {}

      expect(
        Reflect.getMetadata(
          containerModule.API_CONTROLLER_METADATA_KEY,
          TestController,
        ),
      ).toBe(true);
      expect(registerControllerSpy).toHaveBeenCalledWith(TestController);
      expect(
        Reflect.getMetadata(
          containerModule.CONTROLLER_META_KEY,
          TestController,
        ),
      ).toEqual({
        type: "api",
        path: "/test",
        options: {},
      });
    });

    it("should apply metadata and Service decorator when used with options", () => {
      const registerControllerSpy = vi.spyOn(
        containerModule,
        "registerController",
      );
      const options: ControllerOptions = { name: "Custom", path: "/custom" };

      @Controller(options)
      class TestController {}

      expect(
        Reflect.getMetadata(
          containerModule.API_CONTROLLER_METADATA_KEY,
          TestController,
        ),
      ).toBe(true);
      expect(registerControllerSpy).toHaveBeenCalledWith(TestController);
      expect(
        Reflect.getMetadata(
          containerModule.CONTROLLER_META_KEY,
          TestController,
        ),
      ).toEqual({
        type: "api",
        path: "/custom",
        options,
      });
    });
  });
});
