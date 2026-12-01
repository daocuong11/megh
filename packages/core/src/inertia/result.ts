/**
 * A prop value: the value itself, or a function Megh calls only when the
 * prop is sent. On a partial reload a function prop the client did not ask
 * for is never called, so it can run a query without wasting it.
 */
export type InertiaProp<T = unknown> = T | (() => T | Promise<T>);

export type InertiaProps = Record<string, InertiaProp>;

/**
 * An Inertia page as a route result. A normal browser request gets the root
 * view (see `app.useInertia()`) as HTML; a request from the Inertia client
 * (`X-Inertia: true`) gets the page object as JSON.
 *
 *   return Results.Inertia("Users/Show", { user });
 *   return inertia("Users/Index", { users: () => db.users.all() });
 */
export class InertiaResult {
  readonly headers: Record<string, string> = {};

  constructor(
    public readonly component: string,
    public readonly props: InertiaProps = {},
  ) {
    if (typeof component !== "string" || component.trim() === "") {
      throw new TypeError(
        `[Megh] Results.Inertia expects a component name, got ${JSON.stringify(component)}.`,
      );
    }
    if (props === null || typeof props !== "object" || Array.isArray(props)) {
      throw new TypeError(
        "[Megh] Results.Inertia expects props to be an object.",
      );
    }
  }

  /** Add a response header. Returns `this` for chaining. */
  header(name: string, value: string) {
    this.headers[name] = value;
    return this;
  }
}

/** Shorthand for `Results.Inertia(component, props)`. */
export function inertia(
  component: string,
  props?: InertiaProps,
): InertiaResult {
  return new InertiaResult(component, props);
}
