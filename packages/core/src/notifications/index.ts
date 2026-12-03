import { Container, Injectable } from "../di";
import type { Mailable } from "../mail/mailable";
import { Mailer } from "../mail/mailer";
import type { MailAddressLike } from "../mail/types";
import { SocketIoServer } from "../realtime/websocket";

type MaybePromise<T> = T | Promise<T>;

/** The channels a notification can go out on. */
export type NotificationChannel = "mail" | "broadcast";

/** A message for Socket.IO: sent on `event` to `room` (or everyone). */
export interface BroadcastMessage {
  /** Defaults to `"notification"`. */
  event?: string;
  /** Defaults to the notifiable's `routeNotificationFor("broadcast")`. */
  room?: string;
  data: unknown;
}

/**
 * Something that can be notified, usually a user. Return where each channel
 * delivers: an email address for `mail`, a Socket.IO room for `broadcast`.
 */
export interface Notifiable {
  routeNotificationFor(
    channel: NotificationChannel,
  ): MailAddressLike | string | undefined | null;
}

/**
 * A notification. `via()` picks the channels; implement `toMail()` and/or
 * `toBroadcast()` for the ones it returns.
 *
 * @example
 * class InvoicePaid extends Notification {
 *   constructor(private invoice: Invoice) { super(); }
 *   via() { return ['mail', 'broadcast'] as const; }
 *   toMail() { return new InvoicePaidMail(this.invoice); }
 *   toBroadcast() { return { data: { id: this.invoice.id } }; }
 * }
 *
 * await notifier.send(user, new InvoicePaid(invoice));
 */
export abstract class Notification {
  abstract via(
    notifiable: Notifiable,
  ): MaybePromise<readonly NotificationChannel[]>;

  toMail?(notifiable: Notifiable): MaybePromise<Mailable>;

  toBroadcast?(notifiable: Notifiable): MaybePromise<BroadcastMessage>;
}

export class NotificationError extends Error {
  override name = "NotificationError";
}

/** One delivery, recorded by `Notifier.fake()`. */
export interface SentNotification {
  notifiable: Notifiable;
  notification: Notification;
  channel: NotificationChannel;
}

/** Records notifications instead of sending them. */
export class NotificationFake {
  readonly sent: SentNotification[] = [];

  sentTo<T extends Notification>(
    notifiable: Notifiable,
    type: abstract new (...args: any[]) => T,
  ): SentNotification[] {
    return this.sent.filter(
      (s) => s.notifiable === notifiable && s.notification instanceof type,
    );
  }

  assertSentTo(
    notifiable: Notifiable,
    type: abstract new (...args: any[]) => Notification,
  ): void {
    if (this.sentTo(notifiable, type).length === 0) {
      throw new NotificationError(
        `Expected ${type.name} to be sent, but it was not.`,
      );
    }
  }

  assertNothingSent(): void {
    if (this.sent.length > 0) {
      throw new NotificationError(
        `Expected no notifications, but ${this.sent.length} were sent.`,
      );
    }
  }
}

let fake: NotificationFake | undefined;

/**
 * Sends notifications. Inject it, or use the `notifier` helper.
 * Mail goes through `Mailer` (so `app.useMail()` settings apply), broadcast
 * through Socket.IO (`app.useSocketIo()`).
 */
@Injectable()
export class Notifier {
  /** Record notifications instead of sending them. */
  static fake(): NotificationFake {
    fake = new NotificationFake();
    return fake;
  }

  static restore(): void {
    fake = undefined;
  }

  /** Send `notification` to one or more notifiables, on every channel `via()` returns. */
  async send(
    notifiables: Notifiable | readonly Notifiable[],
    notification: Notification,
  ): Promise<void> {
    const list = Array.isArray(notifiables)
      ? (notifiables as readonly Notifiable[])
      : [notifiables as Notifiable];
    for (const notifiable of list) {
      const channels = await notification.via(notifiable);
      for (const channel of channels) {
        if (fake) {
          fake.sent.push({ notifiable, notification, channel });
          continue;
        }
        await this.deliver(channel, notifiable, notification);
      }
    }
  }

  private async deliver(
    channel: NotificationChannel,
    notifiable: Notifiable,
    notification: Notification,
  ): Promise<void> {
    const name = notification.constructor.name;
    switch (channel) {
      case "mail": {
        if (!notification.toMail) {
          throw new NotificationError(
            `${name} is sent via "mail" but has no toMail().`,
          );
        }
        const to = notifiable.routeNotificationFor("mail");
        if (!to) {
          throw new NotificationError(
            `routeNotificationFor("mail") returned no address for ${name}.`,
          );
        }
        const mailable = await notification.toMail(notifiable);
        await new Mailer().to(to as MailAddressLike).send(mailable);
        return;
      }
      case "broadcast": {
        if (!notification.toBroadcast) {
          throw new NotificationError(
            `${name} is sent via "broadcast" but has no toBroadcast().`,
          );
        }
        if (!Container.has(SocketIoServer)) {
          throw new NotificationError(
            "Broadcast notifications need Socket.IO. Call app.useSocketIo() first.",
          );
        }
        const message = await notification.toBroadcast(notifiable);
        const room =
          message.room ??
          (notifiable.routeNotificationFor("broadcast") as string | undefined);
        const io = Container.get(SocketIoServer);
        const target = room ? io.to(room) : io;
        target.emit(message.event ?? "notification", {
          type: name,
          data: message.data,
        });
        return;
      }
      default:
        throw new NotificationError(
          `Unknown notification channel "${String(channel)}". Use mail or broadcast.`,
        );
    }
  }
}

/** The {@link Notifier}, for code outside a class. */
export const notifier = new Notifier();
