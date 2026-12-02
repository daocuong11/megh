import {
  MemoryTransport,
  type MemoryTransportOptions,
} from "./transports/memory";
import { RedisTransport, type RedisTransportOptions } from "./transports/redis";
import {
  RabbitMqTransport,
  type RabbitMqTransportOptions,
} from "./transports/rabbitmq";
import type {
  DedupeOptions,
  OutboxOptions,
  RetryPolicy,
  Transport,
  TransportName,
} from "./types";
import { DEFAULT_MAX_PAYLOAD_BYTES } from "./envelope";

export interface MessagingConfig {
  /**
   * Which transport to use, or a custom `Transport`. Defaults to
   * `MEGH_MESSAGING_TRANSPORT`, then `"memory"`.
   */
  transport?: TransportName | Transport;
  /** Broker URL. Defaults to `MEGH_MESSAGING_URL`. */
  url?: string;
  /** Extra options for the redis transport. */
  redis?: Omit<RedisTransportOptions, "maxPayloadBytes">;
  /** Extra options for the rabbitmq transport. */
  rabbitmq?: Partial<Omit<RabbitMqTransportOptions, "maxPayloadBytes">>;
  /** Extra options for the memory transport. */
  memory?: MemoryTransportOptions;
  /**
   * CloudEvents `source` for messages this app publishes. Defaults to
   * `MEGH_MESSAGING_SOURCE`, then `megh://<package name>`.
   */
  source?: string;
  /** Default retry policy for every listener. */
  retry?: RetryPolicy;
  /** Default dedupe for every listener, or `false` to turn it off. */
  dedupe?: false | DedupeOptions;
  /** Largest encoded message, in bytes. Default 256 KiB. */
  maxPayloadBytes?: number;
  /**
   * Allow a non-TLS broker URL to a remote host in production. Off by
   * default: credentials and payloads would cross the network in clear text.
   */
  allowInsecure?: boolean;
  /**
   * Turn on the transactional outbox: a distributed event dispatched inside
   * a database transaction is stored in `megh_outbox` with your data and
   * published once the transaction commits. Needs Megh ORM and the messaging
   * tables (`megh make:messaging`).
   */
  outbox?: boolean | OutboxOptions;
}

export interface ResolvedMessagingConfig {
  transport: Transport;
  source: string;
  retry: Required<RetryPolicy>;
  dedupe: false | Required<DedupeOptions>;
  outbox: false | Required<OutboxOptions>;
  maxPayloadBytes: number;
}

const TRANSPORTS: TransportName[] = ["memory", "redis", "rabbitmq"];

export const DEFAULT_RETRY: Required<RetryPolicy> = {
  retries: 3,
  backoff: 1000,
  maxBackoff: 60_000,
};

export const DEFAULT_DEDUPE_WINDOW = 24 * 60 * 60 * 1000;

export function isProduction(): boolean {
  return process.env.NODE_ENV === "production";
}

/** Build the transport and fill in defaults from config, then env. */
export function resolveMessagingConfig(
  config: MessagingConfig = {},
): ResolvedMessagingConfig {
  const env = process.env;
  const maxPayloadBytes = config.maxPayloadBytes ?? DEFAULT_MAX_PAYLOAD_BYTES;
  const chosen =
    config.transport ??
    ((env.MEGH_MESSAGING_TRANSPORT || undefined) as
      TransportName | undefined) ??
    "memory";
  const url = config.url ?? (env.MEGH_MESSAGING_URL || undefined);

  let transport: Transport;
  if (typeof chosen === "object") {
    transport = chosen;
  } else {
    if (!TRANSPORTS.includes(chosen)) {
      throw new Error(
        `[Megh Messaging] Unknown transport "${chosen}". Use one of: ${TRANSPORTS.join(", ")}.`,
      );
    }

    switch (chosen) {
      case "memory":
        transport = new MemoryTransport(config.memory);
        break;
      case "redis":
        {
          const redisUrl = config.redis?.url ?? url;
          if (redisUrl) assertSecureUrl(redisUrl, config.allowInsecure);
          else if (config.redis?.host) {
            assertSecureHost(
              config.redis.host,
              !!config.redis.tls,
              config.allowInsecure,
            );
          }
          transport = new RedisTransport({
            ...config.redis,
            url: redisUrl,
            maxPayloadBytes,
          });
        }
        break;
      case "rabbitmq": {
        const rabbitUrl = config.rabbitmq?.url ?? url;
        if (rabbitUrl) assertSecureUrl(rabbitUrl, config.allowInsecure);
        if (!rabbitUrl) {
          throw new Error(
            "[Megh Messaging] The rabbitmq transport needs a URL. Set MEGH_MESSAGING_URL=amqp://user:pass@host or messaging.url.",
          );
        }
        transport = new RabbitMqTransport({
          ...config.rabbitmq,
          url: rabbitUrl,
          maxPayloadBytes,
        });
        break;
      }
    }
  }

  return {
    transport: transport!,
    source:
      config.source ??
      (env.MEGH_MESSAGING_SOURCE || undefined) ??
      `megh://${env.npm_package_name ?? "app"}`,
    retry: { ...DEFAULT_RETRY, ...config.retry },
    dedupe:
      config.dedupe === false
        ? false
        : {
            window: config.dedupe?.window ?? DEFAULT_DEDUPE_WINDOW,
            store: config.dedupe?.store ?? "auto",
          },
    outbox: config.outbox
      ? {
          pollInterval:
            (typeof config.outbox === "object" && config.outbox.pollInterval) ||
            1000,
          batchSize:
            (typeof config.outbox === "object" && config.outbox.batchSize) ||
            100,
        }
      : false,
    maxPayloadBytes,
  };
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/**
 * In production, refuse a clear-text connection to a remote host given as
 * host/port options. `MEGH_ALLOW_INSECURE_BROKER=true` (or `allowInsecure`)
 * accepts it for a trusted private network.
 */
export function assertSecureHost(
  host: string,
  tls: boolean,
  allowInsecure?: boolean,
) {
  if (!isProduction() || tls || insecureAllowed(allowInsecure)) return;
  if (!LOCAL_HOSTS.has(host)) {
    throw new Error(
      `[Megh Messaging] Refusing a non-TLS connection to ${host} in production. ` +
        "Set tls: true, or allowInsecure (MEGH_ALLOW_INSECURE_BROKER=true) for a trusted private network.",
    );
  }
}

function insecureAllowed(allowInsecure?: boolean) {
  return allowInsecure ?? process.env.MEGH_ALLOW_INSECURE_BROKER === "true";
}

/** In production, refuse clear-text connections to remote brokers. */
export function assertSecureUrl(url: string, allowInsecure?: boolean) {
  if (!isProduction() || insecureAllowed(allowInsecure)) return;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("[Megh Messaging] The broker URL is not a valid URL.");
  }
  const secure = parsed.protocol === "rediss:" || parsed.protocol === "amqps:";
  if (!secure && !LOCAL_HOSTS.has(parsed.hostname)) {
    throw new Error(
      `[Megh Messaging] Refusing a non-TLS broker connection (${parsed.protocol}//${parsed.hostname}) in production. ` +
        "Use rediss:// or amqps://, or set messaging.allowInsecure = true for a trusted private network.",
    );
  }
}
