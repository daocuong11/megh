import { MeghSession, Results, validateDto } from "@meghjs/core";

/** Field name → first error message, as the views read it from `errors`. */
export type FormErrors = Record<string, string>;

/**
 * Validate a submitted form against a DTO class (the same decorators an
 * API's `@Body()` uses), without throwing.
 *
 * A JSON API would take `@Body() body: LoginDto` and let Megh answer 400.
 * A browser form wants the page back with the messages next to the fields
 * instead, so controllers take the raw body and call this.
 */
export function validateForm<T extends object>(
  dto: new () => T,
  body: Record<string, unknown>,
): { value: T; errors: FormErrors | null } {
  // An empty text input arrives as "", which `@IsOptional()` would still
  // check. Treat blank fields as not filled in.
  const filled: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(body ?? {})) {
    const trimmed = typeof v === "string" && !key.includes("password") ? v.trim() : v;
    if (trimmed !== "") filled[key] = trimmed;
  }
  const { value, errors } = validateDto(dto, filled);
  if (!errors) return { value, errors: null };
  const byField: FormErrors = {};
  for (const issue of errors) {
    // One message per field. Decorators register bottom-up, so the last
    // message is the top-most decorator's: put the rule to report first
    // (e.g. @IsNotEmpty) on top.
    byField[issue.path] ??= Object.values(issue.constraints).at(-1);
  }
  return { value, errors: byField };
}

/**
 * Redirect back to the form with its errors and what was typed, flashed for
 * the next request. Passwords are never flashed.
 */
export function backWithErrors(
  session: MeghSession,
  url: string,
  errors: FormErrors,
  body: Record<string, unknown> = {},
) {
  const old = { ...body };
  for (const key of Object.keys(old)) if (key.includes("password")) delete old[key];
  session.flash("errors", errors);
  session.flash("old", old);
  return Results.Redirect(url, 303);
}

/** A checkbox list (`roles=1&roles=3`) as numbers: none, one or many. */
export function idList(value: unknown): number[] {
  const list = value === undefined ? [] : Array.isArray(value) ? value : [value];
  return list.map(Number).filter((n) => Number.isInteger(n) && n > 0);
}

/** A single checkbox: present when ticked, absent when not. */
export function checked(value: unknown): boolean {
  return value === "on" || value === "1" || value === "true" || value === true;
}
