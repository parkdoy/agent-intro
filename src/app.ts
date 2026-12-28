import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { z, ZodError } from "zod";
import { HttpError } from "./errors.js";
import { Service, type ServiceOptions } from "./service.js";
import { visitorOf } from "./usage.js";

export interface AppOptions extends ServiceOptions {
  logger?: boolean;
  /** The header in which the platform passes on a visitor's address. */
  addressHeader?: string;
}

const PURGE_EVERY_MS = 60 * 60 * 1000;
const SampleQuery = z.strictObject({ locale: z.enum(["ko", "en"]).default("ko") });

type Params = { id: string; item: string };

export function buildApp(options: AppOptions): FastifyInstance {
  const app = Fastify({ logger: options.logger ?? false, bodyLimit: 64 * 1024 });
  const service = new Service(options);

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof HttpError) {
      if (error.status === 429) reply.header("retry-after", service.usage.secondsToReset());
      return reply.code(error.status).send({ error: { code: error.code, message: error.message } });
    }
    if (error instanceof ZodError) {
      const fields = error.issues.map((issue) => ({ field: issue.path.join("."), problem: issue.message }));
      return reply.code(400).send({ error: { code: "invalid_input", message: "Some values are not valid.", fields } });
    }
    const status = (error as { statusCode?: number }).statusCode;
    if (status && status >= 400 && status < 500) {
      return reply.code(status).send({ error: { code: "bad_request", message: "The request could not be read." } });
    }
    request.log.error(error);
    return reply.code(500).send({ error: { code: "internal_error", message: "Something went wrong." } });
  });
  app.setNotFoundHandler((_request, reply) => reply.code(404).send({ error: { code: "not_found", message: "No such address." } }));
  app.addHook("onSend", async (_request, reply) => void reply.header("cache-control", "no-store"));

  const open = (request: FastifyRequest) => service.access((request.params as Params).id, request.headers.authorization);

  app.get("/health", async () => ({ status: "ok" }));
  app.get("/v1/samples", async (request) => service.samples(SampleQuery.parse(request.query).locale));

  app.post("/v1/profiles", async (request, reply) => reply.code(201).send(service.createProfile(request.body, visitorOf(request.headers, options.addressHeader))));
  app.get("/v1/profiles/:id", async (request) => service.describe(open(request).row));
  app.delete("/v1/profiles/:id", async (request, reply) => {
    service.deleteProfile(open(request).row.id);
    return reply.code(204).send();
  });
  app.post("/v1/profiles/:id/lines", async (request) => service.suggestLines(open(request).row, request.body));
  app.post("/v1/profiles/:id/confirm", async (request) => {
    const { row, scope } = open(request);
    return service.confirm(row, scope, request.body);
  });

  app.post("/v1/profiles/:id/invites", async (request, reply) => reply.code(201).send(service.createInvite(open(request).row)));
  app.post("/v1/profiles/:id/invites/accept", async (request, reply) => reply.code(201).send(service.acceptInvite(open(request).row, request.body)));
  app.post("/v1/profiles/:id/introductions", async (request, reply) => reply.code(201).send(service.meetSample(open(request).row, request.body)));
  app.get("/v1/profiles/:id/introductions/:item", async (request) => service.getIntroduction(open(request).row, (request.params as Params).item));

  app.post("/v1/profiles/:id/introductions/:item/restart", async (request, reply) => reply.code(202).send(service.restart(open(request).row, (request.params as Params).item)));

  let purge: NodeJS.Timeout | undefined;
  app.addHook("onReady", async () => {
    service.start();
    purge = setInterval(() => {
      try {
        service.purgeExpired();
      } catch (error) {
        app.log.error(error);
      }
    }, PURGE_EVERY_MS);
    purge.unref();
  });
  app.addHook("onClose", async () => {
    clearInterval(purge);
    service.stop();
  });
  return app;
}
