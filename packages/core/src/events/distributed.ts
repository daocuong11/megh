/**
 * Events that cross process boundaries, and listeners that are classes.
 *
 * ```ts
 * @DistributedEvent("order.placed")
 * class OrderPlaced extends MeghEvent<{ orderId: number }> {}
 *
 * @Listener(OrderPlaced, { group: "billing" })
 * class ChargeCustomer extends MeghEventListener<OrderPlaced> {
 *   constructor(private readonly payments: Payments) { super(); }
 *   async handler(event: OrderPlaced) { ... }
 * }
 * ```
 *
 * `dispatch(new OrderPlaced(...))` publishes the event on the configured
 * transport. Every listener group receives it once, on whichever replica
 * picks it up; replicas in one group share the work.
 */
import { Container, Injectable } from "../di";
import { Messaging, type ListenOptions } from "../messaging/bus";
import type {
  DedupeOptions,
  RetryPolicy,
  Subscription,
} from "../messaging/types";
import { internalLogger } from "../observability/internal-logger";
import {
  EventRegistry,
  type MeghEvent,
  type MeghEventListenerInterface,
} from "./event-registry";

const logger = internalLogger("events");

type EventClass = abstract new (...args: any[]) => MeghEvent;

const EVENT_TYPE = Symbol.for("megh:event:type");

/**
 * Mark an event class as distributed: dispatching it publishes it on the
 * messaging transport instead of only calling listeners in this process.
 *
 * `type` is the name on the wire (the CloudEvents `type`); it defaults to the
 * class name. Give it explicitly when other services consume the event, so
 * renaming the class doesn't break them.
 */
export function DistributedEvent(type?: string): ClassDecorator {
  return function (target: any) {
    Object.defineProperty(target, EVENT_TYPE, {
      value: type ?? target.name,
      enumerable: false,
      configurable: true,
    });
    return target;
  } as ClassDecorator;
}

/** The wire type of a distributed event class, or undefined for local ones. */
export function distributedEventType(
  eventOrClass: MeghEvent | EventClass,
): string | undefined {
  const cls =
    typeof eventOrClass === "function"
      ? eventOrClass
      : eventOrClass.constructor;
  return (cls as any)[EVENT_TYPE];
}

export interface ListenerOptions {
  /**
   * Consumer group for a distributed event. Replicas sharing a group split
   * the work; different groups each get every event. Defaults to the
   * listener class name.
   */
  group?: string;
  /** Retries before the event is dead-lettered. */
  retry?: RetryPolicy;
  /** Skip redelivered copies; `false` for naturally idempotent handlers. */
  dedupe?: false | DedupeOptions;
  /** Events handled at once. Default 1. */
  concurrency?: number;
}

type ListenerRecord = {
  listener: Function;
  event: EventClass;
  options: ListenerOptions;
};

const listenerRecords: ListenerRecord[] = [];

/**
 * Register a listener class for an event. The class is resolved through
 * the DI container, so it can inject services. It starts when the app runs
 * (or on `startListeners()`).
 */
export function Listener(
  event: EventClass,
  options: ListenerOptions = {},
): ClassDecorator {
  return function (target: any) {
    if (!event) {
      throw new Error(
        `[Megh Events] @Listener on ${target?.name} needs an event class, e.g. @Listener(OrderPlaced).`,
      );
    }
    Injectable()(target);
    listenerRecords.push({ listener: target, event, options });
    return target;
  } as ClassDecorator;
}

/** Every `@Listener` class, in declaration order. */
export function getRegisteredListeners(): ReadonlyArray<ListenerRecord> {
  return listenerRecords;
}

/** Rebuild an event instance from its wire form, without running its constructor. */
function rebuildEvent(event: EventClass, data: any): MeghEvent {
  const instance = Object.create(event.prototype);
  Object.assign(instance, {
    name: data?.name ?? event.name,
    timestamp: data?.timestamp ?? Date.now(),
    payload: data?.payload,
  });
  return instance;
}

/** What a distributed event carries on the wire. */
export function eventWireData(event: MeghEvent) {
  return {
    name: event.name,
    timestamp: event.timestamp,
    payload: event.payload,
  };
}

let started:
  | {
      subscriptions: Subscription[];
      local: Array<[EventClass, MeghEventListenerInterface]>;
    }
  | undefined;

/**
 * Start every `@Listener`. Local events register with the in-process
 * registry; distributed ones subscribe on the transport. Called by the app
 * at boot. Calling it twice is a no-op.
 */
export async function startListeners(): Promise<void> {
  if (started) return;
  const state = {
    subscriptions: [] as Subscription[],
    local: [] as Array<[EventClass, MeghEventListenerInterface]>,
  };
  started = state;

  try {
    for (const record of listenerRecords) {
      const instance = Container.get(
        record.listener as any,
      ) as MeghEventListenerInterface;
      if (typeof instance?.handler !== "function") {
        throw new Error(
          `[Megh Events] ${record.listener.name} is a @Listener but has no handler(event) method.`,
        );
      }
      const type = distributedEventType(record.event);

      if (!type) {
        EventRegistry.getInstance().register(record.event, instance);
        state.local.push([record.event, instance]);
        continue;
      }

      Messaging.assertDistributed(
        `@Listener ${record.listener.name} for distributed event "${type}"`,
      );
      const options: ListenOptions = {
        group: record.options.group ?? record.listener.name,
        retry: record.options.retry,
        dedupe: record.options.dedupe,
        concurrency: record.options.concurrency,
      };
      const subscription = await Messaging.listen(
        type,
        (data) => instance.handler(rebuildEvent(record.event, data)),
        options,
      );
      state.subscriptions.push(subscription);
      logger.debug(
        { type, group: options.group },
        "Distributed listener started",
      );
    }
  } catch (err) {
    await stopListeners();
    throw err;
  }
}

/** Stop the listeners `startListeners()` started. */
export async function stopListeners(): Promise<void> {
  const state = started;
  started = undefined;
  if (!state) return;
  for (const [event, listener] of state.local) {
    EventRegistry.getInstance().unregister(event, listener);
  }
  await Promise.all(
    state.subscriptions.map((s) => s.close().catch(() => undefined)),
  );
}
