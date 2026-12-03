import { dispatch } from "@meghjs/core";
import { OrderPlaced } from "./events";

export async function place() {
  await dispatch(new OrderPlaced(), { broadcast: { type: "kafka", topic: "orders" } });
  await dispatch(new OrderPlaced(), { broadcast: { type: "socketio" } });
}
