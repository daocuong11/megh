import { createContextKey } from "../observability/request-context";
import type { Vite } from "./vite";

/** @internal The app's `Vite`, set per request by `app.useVite()` for `@vite`. */
export const VITE_CONTEXT_KEY = createContextKey<Vite>("megh:vite");
