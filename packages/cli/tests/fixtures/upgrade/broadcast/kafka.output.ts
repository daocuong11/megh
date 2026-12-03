import { dispatch } from "@meghjs/core";
import { OrderPlaced } from "./events";

export async function place() {
  // TODO(megh-upgrade): broadcast type 'kafka' isn't supported: use @DistributedEvent with the rabbitmq or redis messaging transport. See https://meghjs.github.io/next/getting-started/upgrading-next#events-kafka-and-rabbitmq-broadcast
  await dispatch(new OrderPlaced(), { broadcast: { type: "kafka", topic: "orders" } });
  await dispatch(new OrderPlaced(), { broadcast: { type: "socketio" } });
}
