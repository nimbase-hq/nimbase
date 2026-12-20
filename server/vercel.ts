import { waitUntil } from "@vercel/functions";
import { createApp } from "./app.js";
import { connect } from "./db/client.js";

export const app = createApp(
  connect(),
  undefined,
  undefined,
  undefined,
  waitUntil,
);
