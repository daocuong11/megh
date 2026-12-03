import { afterEach, describe, expect, it, vi } from "vitest";
import { Container } from "../di";
import { SocketIoServer } from "../realtime/websocket";
import { Mailable } from "../mail/mailable";
import { Mailer } from "../mail/mailer";
import {
  Notification,
  NotificationError,
  Notifier,
  type Notifiable,
} from "./index";

class WelcomeMail extends Mailable {
  envelope() {
    return { subject: "Welcome", from: "app@example.com" };
  }
  content() {
    return { text: "Hi" };
  }
}

class Welcome extends Notification {
  via() {
    return ["mail"] as const;
  }
  toMail() {
    return new WelcomeMail();
  }
}

class NoMail extends Notification {
  via() {
    return ["mail"] as const;
  }
}

const user: Notifiable = {
  routeNotificationFor: (c) => (c === "mail" ? "ada@example.com" : "user.1"),
};

describe("Notifier", () => {
  afterEach(() => {
    Notifier.restore();
    Mailer.restore();
  });

  it("records notifications when faked", async () => {
    const fake = Notifier.fake();
    await new Notifier().send([user, user], new Welcome());
    fake.assertSentTo(user, Welcome);
    expect(fake.sent).toHaveLength(2);
  });

  it("sends mail through Mailer", async () => {
    const mail = Mailer.fake();
    await new Notifier().send(user, new Welcome());
    mail.assertSentCount(1);
  });

  it("sends to each notifiable in an array, once per channel", async () => {
    const fake = Notifier.fake();
    const other: Notifiable = { routeNotificationFor: () => "bob@example.com" };
    await new Notifier().send([user, other], new Welcome());
    expect(fake.sentTo(user, Welcome)).toHaveLength(1);
    expect(fake.sentTo(other, Welcome)).toHaveLength(1);
    expect(() => fake.assertNothingSent()).toThrow(NotificationError);
  });

  it("throws when mail has no address", async () => {
    const nobody: Notifiable = { routeNotificationFor: () => null };
    await expect(new Notifier().send(nobody, new Welcome())).rejects.toThrow(
      /no address/,
    );
  });

  it("throws when a channel has no handler", async () => {
    await expect(new Notifier().send(user, new NoMail())).rejects.toThrow(
      NotificationError,
    );
  });
});

describe("Notifier broadcast", () => {
  class Pinged extends Notification {
    via() {
      return ["broadcast"] as const;
    }
    toBroadcast() {
      return { data: { n: 1 } };
    }
  }

  afterEach(() => vi.restoreAllMocks());

  it("emits to the notifiable's room", async () => {
    const emitted: unknown[] = [];
    const io = {
      to: (room: string) => ({
        emit: (event: string, payload: unknown) =>
          emitted.push({ room, event, payload }),
      }),
      emit: (event: string, payload: unknown) =>
        emitted.push({ room: null, event, payload }),
    };
    Container.set(SocketIoServer, io as any);

    await new Notifier().send(user, new Pinged());

    expect(emitted).toEqual([
      {
        room: "user.1",
        event: "notification",
        payload: { type: "Pinged", data: { n: 1 } },
      },
    ]);
  });

  it("throws without Socket.IO", async () => {
    vi.spyOn(Container, "has").mockReturnValue(false);
    await expect(new Notifier().send(user, new Pinged())).rejects.toThrow(
      /useSocketIo/,
    );
  });
});
