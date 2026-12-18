import { createServer } from 'node:http';
import { Server as HttpsServer } from 'node:https';
import { readLocalConfigText } from '@hi-harness/fs';
import { validateGatewayAddress } from './address.js';
import 'reflect-metadata';
import { randomUUID, X509Certificate } from 'node:crypto';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { WsAdapter } from '@nestjs/platform-ws';
import { WebSocketGateway, type OnGatewayConnection } from '@nestjs/websockets';
import type { WebSocket } from 'ws';
import { isChatInlineImagePath } from '@hi-harness/contracts/chat-attachment';
import { ApplicationError } from '@hi-harness/contracts';
import { createLogger } from '@hi-harness/observability';
import type { GatewayDependencies, GatewayHandle, GatewayOptions } from './api.js';
import {
  ApiErrorFilter,
  AccountController,
  EncryptedDirectController,
  AuthGuard,
  ConversationController,
  DeviceManagementController,
  DeviceOnboardingController,
  DrainInterceptor,
  HealthController,
  PluginController,
  PetController,
  ThemeController,
  publicError,
  respond,
  observeHttp,
} from './http.js';
import { GATEWAY, type GatewayContext, type GatewayRequest } from './nest-context.js';
import { createHostStorageHandler, hostStoragePath } from './host-storage.js';
import { createSyncHandler } from './sync.js';
import { createApplicationHandler } from './routes.js';
import type { GatewayServices } from './ports.js';

export const directRootPath = '/v1/direct-access/root-ca.cer';

export function isDirectAccessRouteAllowed(method: string, pathname: string): boolean {
  if (method === 'GET') {
    if (isChatInlineImagePath(pathname)) return true;
    return /^\/v1\/(?:status|me(?:\/reply-style)?|agents|auth\/session|notifications|schedules|goal-updates|goals-tasks\/version|sync\/(?:snapshot|changes)|conversations(?:\/main|\/[^/]+(?:\/(?:messages|artifacts(?:\/[^/]+\/preview)?))?)?|runs\/[^/]+|outputs\/(?:channels|review-models|settings|[^/]+)|goals(?:\/[^/]+(?:\/(?:tasks(?:\/counts)?|progress|conversation|edit-draft))?)?|tasks(?:\/(?:counts|[^/]+))?|events(?:\/(?:batches\/[^/]+|[^/]+(?:\/request)?))?|chat\/(?:sidechats|attachments\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/content|references(?:\/[^/]+)?|conversations(?:\/[^/]+(?:\/runs\/[^/]+)?)?)|runtime-profiles(?:\/[^/]+\/(?:models|sidechat-permission))?)$/i.test(
      pathname,
    );
  }
  if (method === 'POST') {
    return /^\/v1\/(?:devices\/(?:pair|login)|auth\/(?:logout|session\/reopen|profile)|me\/reply-style|agents(?:\/[^/]+\/name)?|notifications\/read|conversations(?:\/[^/]+(?:\/(?:messages|artifacts|turns\/[^/]+\/(?:cancel|reconcile))))?|runs\/[^/]+\/cancel|outputs\/(?:settings|presence|[^/]+\/(?:claim|receipt))|goals(?:\/[^/]+\/(?:state|rules|tasks|attention|conversation))?|tasks(?:\/[^/]+\/(?:complete|confirm|state))?|chat\/(?:sidechats|history-sessions\/create|attachments|references\/(?:list|projects|prepare)|conversations(?:\/(?:main|[^/]+\/(?:messages|steer|card-response|interrupt|reconcile|runtime|approvals|user-input)))?))$/.test(
      pathname,
    );
  }
  return false;
}

function parseRequestHost(hostHeader: string): { host: string; hostname: string } | null {
  if (!hostHeader || /[\s/@\\]/.test(hostHeader)) return null;
  const parsed = URL.parse(`https://${hostHeader}`);
  if (!parsed || parsed.host.toLowerCase() !== hostHeader.toLowerCase()) return null;
  return {
    host: parsed.host.toLowerCase(),
    hostname: parsed.hostname.toLowerCase(),
  };
}

export async function startGateway(
  options: GatewayOptions,
  input?: GatewayDependencies | GatewayServices,
): Promise<GatewayHandle> {
  return startListener(options, input);
}

/** Internal Hub bridge. Its address and restricted surface cannot be overridden by configuration. */
export function startHubLoopbackGateway(
  dependencies: GatewayDependencies,
  syncIntervalMs?: number,
): Promise<GatewayHandle> {
  return startListener(
    { host: '127.0.0.1', port: 0, ...(syncIntervalMs ? { syncIntervalMs } : {}) },
    dependencies,
    true,
  );
}
async function startListener(
  options: GatewayOptions,
  input?: GatewayDependencies | GatewayServices,
  encryptedTransport = false,
): Promise<GatewayHandle> {
  const surface = encryptedTransport ? 'direct_access' : (options.surface ?? 'default');
  const isDirectAccess = surface === 'direct_access';
  const dependencies = input && 'status' in input ? (input as GatewayDependencies) : undefined;
  const services = dependencies
    ? dependencies.services && { ...dependencies.services, authenticate: dependencies.authenticate }
    : (input as GatewayServices | undefined);
  const hostStorageControl = isDirectAccess
    ? undefined
    : (dependencies?.hostStorage ?? services?.hostStorage);
  const hostStorage = hostStorageControl ? createHostStorageHandler(hostStorageControl) : undefined;
  let serviceOrigin = options.publicUrl ?? '';
  const nativeHandler =
    !isDirectAccess && services
      ? createApplicationHandler(services, () => serviceOrigin)
      : undefined;
  const publicServices = services && { ...services };
  if (publicServices) {
    delete publicServices.authenticateNative;
    if (isDirectAccess) {
      delete publicServices.hostStorage;
      delete publicServices.browserPairing;
      delete publicServices.diagnostics;
      delete publicServices.debugTraces;
      delete publicServices.harnessInstallations;
      delete publicServices.models;
      delete publicServices.channels;
      delete publicServices.decisions;
      delete publicServices.backgroundBudget;
      delete publicServices.modelUsage;
      delete publicServices.modelObservation;
      delete publicServices.memory;
      delete publicServices.memoryStore;
      delete publicServices.skills;
    }
  }
  const featureHandler =
    (options.publicUrl || isDirectAccess) && publicServices
      ? createApplicationHandler(publicServices, () => serviceOrigin, {
          directAccess: isDirectAccess,
        })
      : nativeHandler;
  validateGatewayAddress(options);
  if (
    (options.publicUrl || isDirectAccess) &&
    !dependencies?.authenticate &&
    !services?.authenticate
  )
    throw new Error('Public Gateway requires service authentication');
  let directRoot =
    options.surface === 'direct_access' && !encryptedTransport ? options.directRoot : undefined;
  async function readTls(root?: X509Certificate) {
    if (!options.tls) return undefined;
    const cert = await readLocalConfigText(options.tls.certFile);
    const key = await readLocalConfigText(options.tls.keyFile);
    if (!cert || !key) throw new Error('Missing Gateway certificate or key');
    if (root && (!root.ca || !new X509Certificate(cert).verify(root.publicKey))) {
      throw new Error('Direct root does not sign the active TLS certificate');
    }
    return { cert, key, minVersion: 'TLSv1.2' as const };
  }
  const httpsOptions = await readTls(directRoot);
  if (!Number.isInteger(options.port) || options.port < 0 || options.port > 65535)
    throw new Error('Gateway port must be an integer between 0 and 65535');
  let localOrigin = '';
  const normalizeHosts = (hosts: readonly string[]) =>
    new Set(hosts.map((entry) => entry.trim().toLowerCase()).filter(Boolean));
  let allowedHostSet = normalizeHosts(options.allowedHosts ?? []);
  const isLoopbackAddress = (address: string | undefined) =>
    address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
  const isLocalHost = (request: IncomingMessage) =>
    !isDirectAccess &&
    localOrigin !== '' &&
    request.headers.host === new URL(localOrigin).host &&
    isLoopbackAddress(request.socket.localAddress);
  const isLocalManagementRequest = (request: IncomingMessage) =>
    isLocalHost(request) ||
    (!isDirectAccess &&
      serviceOrigin !== '' &&
      request.headers.host === new URL(serviceOrigin).host &&
      isLoopbackAddress(request.socket.localAddress) &&
      isLoopbackAddress(request.socket.remoteAddress));
  const hostAllowed = (request: IncomingMessage) => {
    const host = request.headers.host;
    if (!host) return false;
    if (isDirectAccess) {
      const parsed = parseRequestHost(host);
      if (!parsed) return false;
      if (allowedHostSet.size > 0) {
        return allowedHostSet.has(parsed.host) || allowedHostSet.has(parsed.hostname);
      }
      return serviceOrigin !== '' && parsed.host === new URL(serviceOrigin).host.toLowerCase();
    }
    if (serviceOrigin && host === new URL(serviceOrigin).host) return true;
    return isLocalHost(request);
  };
  const log = createLogger('gateway');
  let allowedOriginSet = new Set(options.allowedOrigins ?? []);
  const originAllowed = (origin: string | undefined) => {
    if (!origin) return true;
    if (serviceOrigin && origin === serviceOrigin) return true;
    if (allowedOriginSet.has(origin)) return true;
    if (isDirectAccess && localOrigin) {
      const parsed = URL.parse(origin);
      const localParsed = URL.parse(localOrigin);
      if (
        parsed &&
        localParsed &&
        parsed.protocol === 'https:' &&
        parsed.origin === origin &&
        parsed.port === localParsed.port &&
        (allowedHostSet.has(parsed.host.toLowerCase()) ||
          allowedHostSet.has(parsed.hostname.toLowerCase()))
      ) {
        return true;
      }
    }
    return false;
  };
  const context: GatewayContext = {
    dependencies,
    active: new Set(),
    draining: false,
    allowRegistration: !options.publicUrl && !isDirectAccess,
    surface,
    isLocalRequest: isLocalManagementRequest,
    health: {
      service: 'hi-harness',
      status: 'ok',
      stage: dependencies || services ? 'mvp' : 'scaffold',
      agentExecution:
        dependencies?.status.execution === 'debug_echo'
          ? 'debug_echo'
          : dependencies?.status.execution === 'external' || services?.conversations
            ? 'external'
            : 'not_configured',
    },
  };
  const sync = dependencies ? createSyncHandler(options, dependencies) : undefined;
  const encryptedDirect =
    !encryptedTransport && (isDirectAccess || options.publicUrl)
      ? dependencies?.encryptedDirect
      : undefined;
  const verifyClient = (info: { req: IncomingMessage }) => {
    const accepted =
      !context.draining && hostAllowed(info.req) && originAllowed(info.req.headers.origin);
    if (!accepted)
      log.warn('ws.upgrade_rejected', {
        reason: context.draining ? 'draining' : 'origin_not_allowed',
      });
    return accepted;
  };
  const encryptedSockets = new Set<WebSocket>();
  @WebSocketGateway({
    path: '/v1/e2ee/stream',
    maxPayload: 16_384,
    perMessageDeflate: false,
    verifyClient,
  })
  class EncryptedSyncGateway implements OnGatewayConnection {
    handleConnection(client: WebSocket, request: IncomingMessage) {
      if (!encryptedDirect || encryptedSockets.size >= (options.maxSyncConnections ?? 100))
        return client.close();
      encryptedSockets.add(client);
      client.once('close', () => encryptedSockets.delete(client));
      try {
        const stream = encryptedDirect.stream({
          clientIp: request.socket.remoteAddress ?? '',
          send: (frame) => client.send(JSON.stringify(frame)),
          close: () => client.close(),
        });
        client.on('message', (raw) => {
          try {
            void stream.onFrame(JSON.parse(String(raw))).catch(stream.close);
          } catch {
            stream.close();
          }
        });
        client.once('error', stream.close);
        client.once('close', stream.close);
      } catch {
        client.close();
      }
    }
  }
  @WebSocketGateway({
    path: '/v1/sync',
    maxPayload: 16_384,
    perMessageDeflate: false,
    verifyClient,
  })
  class SyncGateway implements OnGatewayConnection {
    handleConnection(client: WebSocket) {
      sync?.connect(client);
    }
  }
  const controllers = isDirectAccess
    ? [
        ConversationController,
        AccountController,
        ...(encryptedTransport ? [] : [DeviceOnboardingController]),
      ]
    : [
        HealthController,
        AccountController,
        DeviceOnboardingController,
        DeviceManagementController,
        ConversationController,
        PluginController,
        PetController,
        ThemeController,
      ];
  @Module({
    controllers: encryptedDirect ? [...controllers, EncryptedDirectController] : controllers,
    providers: [
      { provide: GATEWAY, useValue: context },
      AuthGuard,
      ...(sync ? [SyncGateway] : []),
      ...(encryptedDirect ? [EncryptedSyncGateway] : []),
    ],
  })
  class GatewayModule {}
  const app = await NestFactory.create(GatewayModule, {
    ...(httpsOptions ? { httpsOptions } : {}),
    logger: false,
    abortOnError: false,
    bodyParser: false,
  });
  app.useWebSocketAdapter(new WsAdapter(app));
  app.useGlobalFilters(new ApiErrorFilter(context));
  app.useGlobalInterceptors(new DrainInterceptor(context));
  app.getHttpAdapter().getInstance().disable('x-powered-by');
  app.use((request: GatewayRequest, response: ServerResponse, next: () => void) => {
    request.requestId = randomUUID();
    observeHttp(request, response, dependencies?.onHttpError ?? services?.onHttpError);
    response.setHeader('X-Request-Id', request.requestId);
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    if (request.url?.split('?', 1)[0] === hostStoragePath) {
      if (!hostStorage || !isLocalHost(request) || context.draining) {
        respond(response, 404, { error: 'not_found' });
        return;
      }
      request.routeTemplate = hostStoragePath;
      const pending = hostStorage(request, response).catch(() => {
        if (!response.headersSent && !response.destroyed)
          respond(response, 503, { error: 'unavailable' });
      });
      context.active.add(pending);
      void pending.finally(() => context.active.delete(pending));
      return;
    }
    if (!hostAllowed(request)) {
      respond(response, 400, { error: 'invalid_host' });
      return;
    }
    if (!originAllowed(request.headers.origin)) {
      respond(response, services && !dependencies ? 401 : 403, {
        error: publicError(
          new ApplicationError('forbidden', 'Origin not allowed'),
          request.requestId,
        ),
      });
      return;
    }
    if (request.headers.origin) {
      response.setHeader('Access-Control-Allow-Origin', request.headers.origin);
      response.setHeader('Vary', 'Origin');
    }
    if (request.method === 'OPTIONS') {
      response.writeHead(204, {
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': isDirectAccess
          ? 'Authorization, Content-Type, X-Agent-Id, X-Attachment-Name'
          : 'Authorization, Content-Type, X-Agent-Id, X-Attachment-Name, X-HH-Host-Credential',
        'Access-Control-Max-Age': '600',
      });
      response.end();
      return;
    }
    const pathname = new URL(request.url ?? '/', 'http://localhost').pathname;
    // Safari needs the public certificate before pairing. Keep it off the shared
    // business allowlist so neither Hub nor the management listener can serve it.
    if (
      directRoot &&
      request.method === 'GET' &&
      request.url === directRootPath &&
      !context.draining
    ) {
      request.routeTemplate = directRootPath;
      const der = directRoot.raw;
      response.writeHead(200, {
        'Content-Type': 'application/x-x509-ca-cert',
        'Content-Disposition': 'inline; filename="hi-harness-direct-root.cer"',
        'Content-Length': der.byteLength,
      });
      response.end(der);
      return;
    }
    const deviceProfile =
      encryptedTransport && request.method === 'POST' && pathname === '/v1/client/device-profile';
    if (
      isDirectAccess &&
      !deviceProfile &&
      !(encryptedDirect && request.method === 'POST' && pathname === '/v1/e2ee/rpc') &&
      !isDirectAccessRouteAllowed(request.method ?? '', pathname)
    ) {
      respond(response, 404, { error: 'not_found' });
      return;
    }
    if ((options.publicUrl || isDirectAccess) && nativeCallbackPath(pathname)) {
      respond(response, 404, { error: 'not_found' });
      return;
    }
    const continueRequest = () => {
      if (
        featureHandler &&
        pathname.startsWith('/v1/') &&
        (!dependencies ||
          pathname === '/v1/debug/traces' ||
          pathname === '/v1/sidechat-title/settings' ||
          (!dependencies.outputs &&
            services?.outputReviewModels &&
            pathname === '/v1/outputs/review-models') ||
          /^\/v1\/(browser|memories|memory-store|diagnostics|goals-tasks\/version|goal-updates|chat|memory(?:-documents)?|decision-settings|model-usage|background-budget|model-configurations|model-providers|harness-installations|runtime-profiles|runtime-hook|runtime-extension|runtime-tools|computer-use|goals|tasks|schedules|events|channel-applications|connections|authorization|delivery)(\/|$)/.test(
            pathname,
          ))
      ) {
        if (context.draining) {
          response.writeHead(503);
          response.end();
          return;
        }
        const pending = featureHandler(request, response).catch((error: unknown) => {
          request.httpError = error;
          if (!response.headersSent) response.writeHead(503);
          response.end();
        });
        context.active.add(pending);
        void pending.finally(() => context.active.delete(pending));
        return;
      }
      next();
    };
    const authHeader = request.headers.authorization;
    if (isDirectAccess) {
      request.deviceSession = true;
      continueRequest();
      return;
    }
    if (
      pathname.startsWith('/v1/') &&
      dependencies?.sessionDevice &&
      typeof authHeader === 'string' &&
      authHeader.startsWith('Bearer ')
    ) {
      const check = dependencies
        .sessionDevice(authHeader.slice(7))
        .then((device) => {
          if (device) {
            request.deviceSession = true;
            if (!isDirectAccessRouteAllowed(request.method ?? '', pathname)) {
              request.httpErrorCode = 'forbidden';
              respond(response, 403, {
                error: publicError(
                  new ApplicationError('forbidden', 'Device sessions cannot access this route'),
                  request.requestId,
                ),
              });
              return;
            }
          }
          continueRequest();
        })
        .catch(() => {
          if (!response.headersSent) {
            respond(response, 503, {
              error: publicError(
                new ApplicationError('unavailable', 'Unable to verify device session scope'),
                request.requestId,
              ),
            });
          }
        });
      context.active.add(check);
      void check.finally(() => context.active.delete(check));
      return;
    }
    continueRequest();
  });
  const server = app.getHttpServer() as Server;
  server.requestTimeout = 10_000;
  server.headersTimeout = 10_000;
  if (isDirectAccess) {
    server.maxConnections = options.maxConnections ?? 128;
  } else if (options.maxConnections !== undefined) {
    server.maxConnections = options.maxConnections;
  }
  try {
    await app.listen(options.port, options.host);
  } catch (error) {
    await sync?.close();
    await app.close().catch(() => undefined);
    throw error;
  }
  const address = server.address();
  if (!address || typeof address === 'string') {
    await app.close();
    throw new Error('Gateway did not expose a TCP address');
  }
  const scheme = httpsOptions ? 'https://' : 'http://';
  localOrigin =
    scheme +
    (options.host.includes(':') ? '[' + options.host + ']' : options.host) +
    ':' +
    address.port;
  serviceOrigin = options.publicUrl ?? localOrigin;
  // Native Harness extensions use private, loopback-only bearer grants.
  // Keep their existing HTTP protocol off the public listener.
  let nativeUrl = localOrigin;
  let nativeServer: Server | undefined;
  if (!isDirectAccess && options.publicUrl && nativeHandler) {
    nativeServer = createServer((request, response) => {
      const route = request.url?.split('?')[0] ?? '';
      if (route === hostStoragePath) {
        if (context.draining || !hostStorage || request.headers.host !== new URL(nativeUrl).host) {
          respond(response, 404, { error: 'not_found' });
          return;
        }
        const req = request as GatewayRequest;
        req.requestId = randomUUID();
        req.routeTemplate = hostStoragePath;
        const task = hostStorage(req, response).catch(() => {
          if (!response.headersSent && !response.destroyed)
            respond(response, 503, { error: 'unavailable' });
        });
        context.active.add(task);
        void task.finally(() => context.active.delete(task));
        return;
      }
      if (
        context.draining ||
        request.headers.origin ||
        !nativeCallbackPath(route) ||
        request.headers.host !== new URL(nativeUrl).host
      ) {
        response.writeHead(404);
        response.end();
        return;
      }
      const req = request as GatewayRequest;
      req.requestId = randomUUID();
      const task = nativeHandler(req, response).catch(() => {
        if (!response.headersSent) response.writeHead(503);
        response.end();
      });
      context.active.add(task);
      void task.finally(() => context.active.delete(task));
    });
    nativeServer.requestTimeout = 10_000;
    nativeServer.headersTimeout = 10_000;
    try {
      await new Promise<void>((done, reject) =>
        nativeServer!.once('error', reject).listen(0, '127.0.0.1', done),
      );
      const nativeAddress = nativeServer.address();
      if (!nativeAddress || typeof nativeAddress === 'string')
        throw new Error('Native Gateway has no address');
      nativeUrl = 'http://127.0.0.1:' + nativeAddress.port;
    } catch (error) {
      nativeServer.close();
      await app.close();
      throw error;
    }
  }
  log.info('gateway.listening', { url: serviceOrigin });
  let closing: Promise<void> | undefined;
  return {
    url: serviceOrigin,
    nativeUrl,
    async refreshDirectAccess(hosts, origins, nextRoot = directRoot) {
      if (!isDirectAccess || !(server instanceof HttpsServer)) {
        throw new Error('Only a Direct TLS listener can refresh addresses');
      }
      const nextHosts = normalizeHosts(hosts);
      const nextOrigins = new Set(origins);
      const tls = await readTls(nextRoot);
      if (!tls || context.draining) throw new Error('Direct TLS listener unavailable');
      // HTTP requests and WebSocket upgrades switch together, after TLS validation succeeds.
      server.setSecureContext(tls);
      directRoot = nextRoot;
      allowedHostSet = nextHosts;
      allowedOriginSet = nextOrigins;
    },
    close() {
      closing ??= (async () => {
        context.draining = true;
        log.info('gateway.draining');
        const nativeClosed =
          nativeServer && new Promise<void>((done) => nativeServer!.close(() => done()));
        const force = setTimeout(() => {
          server.closeAllConnections();
          nativeServer?.closeAllConnections();
        }, 10_000);
        force.unref();
        try {
          for (const socket of encryptedSockets) socket.terminate();
          await sync?.close();
          await Promise.allSettled([...context.active]);
          await app.close();
          await nativeClosed;
          log.info('gateway.closed');
        } finally {
          clearTimeout(force);
        }
      })();
      return closing;
    },
  };
}

function nativeCallbackPath(path: string) {
  return /^\/v1\/(runtime-extension|runtime-tools\/invoke|runtime-hook)$/.test(path);
}
