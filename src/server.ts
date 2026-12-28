import { buildApp } from "./app.js";

const port = Number(process.env.PORT ?? 8080);

const app = buildApp({
  logger: true,
  dataDir: process.env.DATA_DIR ?? "data",
  publicUrl: (process.env.PUBLIC_URL ?? `http://127.0.0.1:${port}`).replace(/\/$/, ""),
  ...(process.env.CLIENT_IP_HEADER ? { addressHeader: process.env.CLIENT_IP_HEADER } : {}),
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    void app.close().then(() => process.exit(0));
  });
}

try {
  await app.listen({ host: "0.0.0.0", port });
} catch (error) {
  app.log.error(error);
  process.exit(1);
}
