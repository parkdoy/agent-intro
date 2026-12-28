import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { z, ZodError } from "zod";
import { HttpError } from "./errors.js";
import { registerGuide, registerMcp } from "./mcp.js";
import { Service, type ServiceOptions } from "./service.js";
import { visitorOf } from "./usage.js";
import { registerPages } from "./web.js";

export interface AppOptions extends ServiceOptions {
  logger?: boolean;
  /** The header in which the platform passes on a visitor's address. */
  addressHeader?: string;
}

const PURGE_EVERY_MS = 60 * 60 * 1000;
const SampleQuery = z.strictObject({ locale: z.enum(["ko", "en"]).default("ko") });

const MessagesQuery = z.strictObject({ after: z.coerce.number().int().min(0).default(0) });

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
  registerPages(app);
  registerMcp(app, service, options.publicUrl, options.addressHeader);
  registerGuide(app, options.publicUrl);

  const open = (request: FastifyRequest) => service.access((request.params as Params).id, request.headers.authorization);

  app.get("/health", async () => ({ status: "ok" }));
  app.get("/v1/samples", async (request) => service.samples(SampleQuery.parse(request.query).locale));

  app.post("/v1/profiles", async (request, reply) => reply.code(201).send(service.createProfile(request.body, visitorOf(request.headers, options.addressHeader))));
  app.get("/v1/profiles/:id", async (request) => {
    const { row, scope } = open(request);
    return service.describe(row, scope);
  });
  app.delete("/v1/profiles/:id", async (request, reply) => {
    service.deleteProfile(open(request).row.id);
    return reply.code(204).send();
  });
  app.post("/v1/profiles/:id/lines", async (request) => {
    const { row, scope } = open(request);
    return service.suggestLines(row, scope, request.body);
  });
  app.post("/v1/profiles/:id/confirm", async (request) => {
    const { row, scope } = open(request);
    return service.confirm(row, scope, request.body);
  });

  app.post("/v1/profiles/:id/invites", async (request, reply) => reply.code(201).send(service.createInvite(open(request).row)));
  app.post("/v1/profiles/:id/invites/accept", async (request, reply) => reply.code(201).send(service.acceptInvite(open(request).row, request.body)));
  app.post("/v1/profiles/:id/introductions", async (request, reply) => reply.code(201).send(service.meetSample(open(request).row, request.body)));
  app.get("/v1/profiles/:id/introductions/:item", async (request) => service.getIntroduction(open(request).row, (request.params as Params).item));

  app.post("/v1/profiles/:id/introductions/:item/restart", async (request, reply) => reply.code(202).send(service.restart(open(request).row, (request.params as Params).item)));

  // For the owner only, through their own link.
  const room = "/v1/profiles/:id/introductions/:item";
  const item = (request: FastifyRequest) => (request.params as Params).item;
  app.post(`${room}/answer`, async (request) => {
    const { row, scope } = open(request);
    return service.answer(row, scope, item(request), request.body);
  });
  app.get(`${room}/messages`, async (request) => {
    const { row, scope } = open(request);
    return service.messages(row, scope, item(request), MessagesQuery.parse(request.query).after);
  });
  app.post(`${room}/messages`, async (request, reply) => {
    const { row, scope } = open(request);
    return reply.code(201).send(service.sendMessage(row, scope, item(request), request.body));
  });
  app.post(`${room}/leave`, async (request) => {
    const { row, scope } = open(request);
    return service.leave(row, scope, item(request));
  });
  app.post(`${room}/block`, async (request, reply) => {
    const { row, scope } = open(request);
    service.block(row, scope, item(request));
    return reply.code(204).send();
  });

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
