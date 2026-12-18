import type {
  AccountLoginProviderView,
  AccountLoginResult,
  DeviceGrantView,
  DirectAccessSettingsUpdate,
  DirectAccessStatusView,
  HubAccessSettingsUpdate,
  HubAccessStatusView,
  GatewayStatus,
  PairingTicketView,
  RequestContext,
} from '@hi-harness/contracts';
import type { ConversationService } from '@hi-harness/conversations';
import type { PluginHost } from '@hi-harness/plugin-sdk';
import type { AgentDirectory, AccountAuthentication } from '@hi-harness/identity';

export interface GatewayOptions {
  host: string;
  publicUrl?: string;
  tls?: { certFile: string; keyFile: string };
  /** Public issuer of the automatic Direct certificate, only on its own HTTPS listener. */
  directRoot?: import('node:crypto').X509Certificate;
  port: number;
  allowedOrigins?: readonly string[];
  syncIntervalMs?: number;
  heartbeatMs?: number;
  /**
   * `'direct_access'` runs an isolated TLS Gateway for remote paired devices:
   * allowlisted client routes only, independent HTTP/WS connection caps, and no host management.
   */
  surface?: 'default' | 'direct_access';
  /** Allowed Host values (host[:port] or hostname) for `surface: 'direct_access'`. */
  allowedHosts?: readonly string[];
  /** Optional HTTP concurrent connection cap (default 128 on `direct_access`). */
  maxConnections?: number;
  /** Optional max concurrent WebSocket sync connections (default 100). */
  maxSyncConnections?: number;
}

export interface DirectAccessGatewayPort {
  runtimeId: string;
  status(): Promise<DirectAccessStatusView>;
  updateSettings(input: DirectAccessSettingsUpdate): Promise<DirectAccessStatusView>;
  buildPairingTicket(
    issued: { pairingCode: string; expiresAt: string },
    extraEndpoint?: string,
  ): Promise<PairingTicketView>;
}

export interface GatewayDependencies {
  outputs?: import('@hi-harness/contracts').OutputService;
  attentionReads?: Pick<
    ReturnType<typeof import('@hi-harness/notifications').createAttentionReadReceipts>,
    'annotate' | 'subscribe' | 'mark'
  >;
  conversations: ConversationService;
  readAttention?(
    context: RequestContext,
  ): Promise<import('@hi-harness/contracts').AttentionSnapshot>;
  authenticate(token: string, agentId?: string): Promise<RequestContext>;
  agents?: AgentDirectory;
  accounts?: AccountAuthentication;
  localGuestForToken?(token: string): Promise<{ tenantId: string; accountId: string } | undefined>;
  externalLogin?: ExternalAccountLogin;
  onAccountSession?(context: RequestContext): void;
  verifyAccountSession?(
    context: RequestContext,
    providerId: string,
  ): Promise<boolean | 'unavailable'>;
  onAccountReopen?(context: RequestContext, providerId: string): Promise<void>;
  status: GatewayStatus;
  debug?: boolean;
  plugins?: PluginHost;
  canManageInstallations?(context: RequestContext, bearer: string): Promise<boolean>;
  /** Verifies a host-management credential independently of any account session. */
  canManageHost?(credential: string): Promise<boolean>;
  /** Resolves the bound device grant (if any) for an authenticated bearer token. */
  sessionDevice?(token: string): Promise<DeviceGrantView | null>;
  /** Direct-access lifecycle, status, settings, and pairing ticket builder. */
  directAccess?: DirectAccessGatewayPort;
  encryptedRoutes?(): Promise<readonly import('@hi-harness/contracts').EncryptedRoute[]>;
  encryptedDirect?: {
    rpc(frame: unknown, ip: string): Promise<{ status: number; body: unknown }>;
    stream(callbacks: { send(frame: unknown): void; close(): void; clientIp: string }): {
      onFrame(frame: unknown): Promise<void>;
      close(): void;
    };
  };
  encryptedDevices?: {
    hubEnabled: boolean;
    hubStatus?(): HubAccessStatusView;
    updateHub?(input: HubAccessSettingsUpdate): Promise<void>;
    invite(
      owner: RequestContext,
      transport: 'direct-e2ee' | 'hub',
      endpoint?: string,
    ): Promise<Pick<PairingTicketView, 'pairingUri' | 'expiresAt'>>;
    profiles(
      owner: RequestContext,
    ): Promise<
      ReadonlyMap<
        string,
        { deviceName: string; online: boolean; alias?: string; deviceModel?: string }
      >
    >;
    rename(
      owner: RequestContext,
      id: string,
      alias: string,
    ): Promise<
      false | Pick<DeviceGrantView, 'deviceId' | 'deviceName' | 'alias' | 'deviceModel' | 'online'>
    >;
  };
  updateDeviceProfile?(
    token: string,
    profile: { deviceName: string; deviceModel?: string },
  ): Promise<{ ok: true }>;
  runPluginCommandFromChat?(
    context: RequestContext,
    input: { conversationId: string; clientMessageId: string; text: string },
    action: 'install' | 'update' | 'uninstall',
  ): Promise<void>;
  themes?: import('@hi-harness/plugin-sdk').ThemeCatalogPort;
  pets?: import('@hi-harness/plugin-sdk').PetCatalogPort;
  resolvePetArchive?(
    context: RequestContext,
    reference: import('@hi-harness/contracts').PetReleaseReference,
  ): Promise<{ bytes: Uint8Array; pluginId: string; version: string }>;
  /** Explicit admin decision; ordinary authenticated callers do not inherit management access. */
  authorizePluginManagement?(context: RequestContext): Promise<void>;
  onError?(error: unknown): void;
  /** 已认证请求的服务端失败通知；不包含正文、查询串或原始路径。 */
  onHttpError?(
    context: RequestContext,
    failure: { method: string; route: string; status: number; error: unknown },
  ): void;
  /** Release feature routes mounted inside this Nest application, using the same identity. */
  services?: Omit<import('./ports.js').GatewayServices, 'token' | 'context' | 'authenticate'>;
  /** Optional loopback-only host storage control plane endpoint. */
  hostStorage?: import('./host-storage.js').HostStorageControl;
}

/** Login providers are composed by the application; Gateway does not own provider protocols. */
export interface ExternalAccountLogin {
  providers: readonly AccountLoginProviderView[];
  begin(
    providerId: string,
  ): Promise<{ flowId: string; secret: string; authorizationUrl: string; expiresAt: string }>;
  complete(
    flowId: string,
    secret: string,
  ): Promise<{ status: 'pending' } | { status: 'ready'; login: Omit<AccountLoginResult, 'agent'> }>;
}

export interface GatewayHandle {
  url: string;
  nativeUrl: string;
  /** In-process only. Refresh the running Direct listener without dropping sync sockets. */
  refreshDirectAccess?(
    allowedHosts: readonly string[],
    allowedOrigins: readonly string[],
    root?: GatewayOptions['directRoot'],
  ): Promise<void>;
  close(): Promise<void>;
}

/** 当前只代表进程存活，不代表业务、存储、渠道或 Agent Runtime 可用。 */
export interface HealthSnapshot {
  service: 'hi-harness';
  status: 'ok';
  stage: 'scaffold' | 'mvp';
  agentExecution: 'not_configured' | 'debug_echo' | 'external';
}
