/**
 * @copyright 2024
 * @author Tareq Hossain
 * @email xtrinsic96@gmail.com
 * @url https://github.com/xtareq
 */

import { Injectable } from "../di";
import {
  API_CONTROLLER_METADATA_KEY,
  CONTROLLER_META_KEY,
  registerController,
} from "../common/container";

export const REQUEST_METADATA_KEY = Symbol("megh:request");

export function MeghRequest(): ParameterDecorator {
  return (target, propertyKey: any, parameterIndex) => {
    const existingParams =
      Reflect.getMetadata(REQUEST_METADATA_KEY, target, propertyKey) || [];

    existingParams.push({
      index: parameterIndex,
      type: "request",
    });

    Reflect.defineMetadata(
      REQUEST_METADATA_KEY,
      existingParams,
      target,
      propertyKey,
    );
  };
}

/**
 * Options for configuring a controller.
 */
export type ControllerOptions = {
  /**
   * Name of the controller, used as its OpenAPI tag.
   * @default the class name without the `Controller` suffix
   */
  name?: string;
  /** Base path for the controller's routes. */
  path?: string;
  /**
   * API version(s) of every route in the controller, once
   * `app.useVersioning()` is on. Same as `@Version()` on the class.
   */
  version?: string | string[];
};

export function createControllerDecorator(
  type: "api" | "web" = "web",
): (
  pathOrOptions?: string | ControllerOptions,
  maybeOptions?: ControllerOptions,
) => ClassDecorator {
  return function (
    pathOrOptions?: string | ControllerOptions,
    maybeOptions?: ControllerOptions,
  ): ClassDecorator {
    return function (target: Function) {
      let path = "/";
      let options: ControllerOptions = {};

      if (typeof pathOrOptions === "string") {
        path = pathOrOptions;
        options = maybeOptions || {};
      } else if (typeof pathOrOptions === "object") {
        options = pathOrOptions;
        path = options.path || "/";
      }
      Reflect.defineMetadata(API_CONTROLLER_METADATA_KEY, true, target);
      // Ensure Injectable is applied as a ClassDecorator
      if (typeof Injectable === "function") {
        registerController(target); // Add to custom registry
        Injectable()(target); // Apply DI decorator
        Reflect.defineMetadata(
          CONTROLLER_META_KEY,
          { type, path, options },
          target,
        );
      } else {
        throw new Error("Injectable decorator is not a function");
      }
    };
  };
}

/**
 * Marks a class as a controller. Its routes can return anything: JSON (a
 * plain value or `Results.Ok`), `Results.View`, `Results.Inertia`,
 * `Results.Redirect`, a stream or a download.
 *
 * @param path Route prefix for every route in the class.
 */

export function Controller(target: Function): void;
export function Controller(path: string): ClassDecorator;
/**
 * Marks a class as a controller, with a route prefix, a name (its OpenAPI
 * tag) and API versions in `options`.
 */
export function Controller(options: ControllerOptions): ClassDecorator;
export function Controller(
  path: string,
  options?: ControllerOptions,
): ClassDecorator;
export function Controller(
  pathOrOptions: Function | string | ControllerOptions = "/",
  mayBeOptions?: ControllerOptions,
): any {
  if (typeof pathOrOptions == "function") {
    Reflect.defineMetadata(API_CONTROLLER_METADATA_KEY, true, pathOrOptions);
    // Ensure Injectable is applied as a ClassDecorator
    if (typeof Injectable === "function") {
      registerController(pathOrOptions); // Add to custom registry
      Injectable()(pathOrOptions); // Apply DI decorator
      Reflect.defineMetadata(
        CONTROLLER_META_KEY,
        { type: "api", path: "/", options: {} },
        pathOrOptions,
      );
    } else {
      throw new Error("Injectable decorator is not a function");
    }
  } else {
    if (mayBeOptions) {
      return createControllerDecorator("api")(pathOrOptions, mayBeOptions);
    }
    return createControllerDecorator("api")(pathOrOptions);
  }
}
