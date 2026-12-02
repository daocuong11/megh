import { randomUUID } from "node:crypto";
import { getRequestId } from "../observability/request-context";
import type { MessageEnvelope } from "./types";

/** Default maximum encoded size of one message: 256 KiB. */
export const DEFAULT_MAX_PAYLOAD_BYTES = 256 * 1024;

export interface EnvelopeInit<T> {
  type: string;
  data: T;
  source: string;
  id?: string;
  traceparent?: string;
}

/** Build the CloudEvents envelope for a message published now. */
export function createEnvelope<T>(init: EnvelopeInit<T>): MessageEnvelope<T> {
  const envelope: MessageEnvelope<T> = {
    id: init.id ?? randomUUID(),
    type: init.type,
    source: init.source,
    time: new Date().toISOString(),
    specversion: "1.0",
    datacontenttype: "application/json",
    data: init.data,
  };
  const traceparent = init.traceparent ?? currentTraceparent();
  if (traceparent) envelope.traceparent = traceparent;
  const requestId = getRequestId();
  if (requestId) envelope.meghrequestid = requestId;
  return envelope;
}

/**
 * The W3C `traceparent` of the active OpenTelemetry span, when the app uses
 * `@opentelemetry/api`. Loaded lazily so Megh never requires it.
 */
function currentTraceparent(): string | undefined {
  try {
    const api = require("@opentelemetry/api");
    const span = api.trace.getActiveSpan?.();
    const ctx = span?.spanContext?.();
    if (!ctx?.traceId || !ctx?.spanId) return undefined;
    const flags = (ctx.traceFlags ?? 0).toString(16).padStart(2, "0");
    return `00-${ctx.traceId}-${ctx.spanId}-${flags}`;
  } catch {
    return undefined;
  }
}

/** Encode an envelope for the wire, refusing messages over `maxBytes`. */
export function encodeEnvelope(
  envelope: MessageEnvelope,
  maxBytes = DEFAULT_MAX_PAYLOAD_BYTES,
): string {
  const json = JSON.stringify(envelope);
  const size = Buffer.byteLength(json);
  if (size > maxBytes) {
    throw new Error(
      `[Megh Messaging] Message "${envelope.type}" is ${size} bytes, over the ${maxBytes}-byte limit. ` +
        "Store large data elsewhere and send a reference, or raise messaging.maxPayloadBytes.",
    );
  }
  return json;
}

/** Decode and check a message from the wire. Throws on anything malformed. */
export function decodeEnvelope(raw: string | Buffer): MessageEnvelope {
  const parsed = JSON.parse(
    typeof raw === "string" ? raw : raw.toString("utf8"),
  );
  if (
    !parsed ||
    typeof parsed !== "object" ||
    typeof parsed.id !== "string" ||
    typeof parsed.type !== "string" ||
    parsed.specversion !== "1.0"
  ) {
    throw new Error("[Megh Messaging] Not a CloudEvents 1.0 message.");
  }
  return parsed as MessageEnvelope;
}
