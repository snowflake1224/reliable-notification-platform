import { config } from "../config.js";
import { createPool } from "../db.js";
import { NotificationRepository } from "../notifications/repository.js";
import { createApp } from "./app.js";

const pool = createPool(config.databaseUrl);
const server = createApp(new NotificationRepository(pool)).listen(config.port, () => {
  console.log(`api listening on :${config.port}`);
});

process.on("SIGTERM", () => {
  server.close(() => void pool.end());
});
