import { z } from 'zod';
import { ApplicationError } from './errors.js';
import type { JsonValue, RequestContext } from './common.js';
import type { RunOwner } from './domain.js';

export type PluginCapability =
  | 'hooks:listen'
  | 'tools:register'
  | 'events:read'
  | 'channels:deliver'
  | 'channels:invoke'
  | 'channels:manage'
  | 'ideas:register'
  | 'http:register'
  | 'conversation:push'
  | 'prompt:transform'
  | 'storage:read'
  | 'storage:write'
  | 'storage:intercept'
  | 'secrets:manage';

export const pluginLocaleTagSchema = z
  .string()
  .max(64)
  .regex(/^[a-z]{2,8}(?:-[a-zA-Z0-9]{1,8})*$/);
export const pluginDisplayLocalizationSchema = z.strictObject({
  defaultLocale: pluginLocaleTagSchema,
  translations: z
    .record(
      pluginLocaleTagSchema,
      z.strictObject({
        name: z.string().max(100).optional(),
        description: z.string().max(1000).optional(),
      }),
    )
    .optional(),
});
export interface PluginDisplayLocalization {
  /** Language of the base name and description. */
  defaultLocale: string;
  translations?: Readonly<Record<string, { name?: string; description?: string }>>;
}

export type PluginManifest =
  | ExecutablePluginManifest
  | import('./pet.js').PetPluginManifest
  | (import('./theme.js').ThemePluginManifest & {
      implementation: 'implemented';
      description?: never;
      ui?: never;
      capabilities?: never;
    });
export interface ExecutablePluginManifest {
  id: string;
  kind: 'channel' | 'runtime' | 'decision' | 'extension' | 'agent-definition' | 'storage';
  version: string;
  contractVersion: number;
  implementation: 'scaffold' | 'experimental' | 'implemented';
  capabilities?: readonly PluginCapability[];
  name?: string;
  description?: string;
  localization?: PluginDisplayLocalization;
  ui?: PluginUiDefinition;
}

export type PluginPlatform = 'desktop' | 'ios' | 'android';
/** Safe, serializable settings metadata. Never includes code or credentials. */
export interface DesktopDecisionContribution {
  providerId: string;
  label: string;
  description: string;
  labels?: Readonly<Record<string, string>>;
  authentication: 'token' | 'account' | 'none';
  loginProviderId?: string;
  /** Older installations saved this preset using a different provider and model. */
  previousPreset?: { providerId: string; model: string; keepEmptyForModel: string };
  defaultModel: string;
  defaultEndpoint?: string;
  modelOptional?: boolean;
}
export interface PluginUiContribution {
  id: string;
  label: string;
  labels?: Readonly<Record<string, string>>;
  kind: 'page' | 'slot';
  target: string;
  mode: 'append' | 'replace';
  replaces?: string;
  order?: number;
  layout?: 'document' | 'workspace';
  /** Built-in symbol or an allowlisted local plugin asset. */
  icon?: string;
}
export interface PluginUiDefinition {
  contractVersion: 1;
  /** Language of the default contribution labels, when declared. */
  defaultLocale?: string;
  /** Separate browser bundles per supported client; absence means unsupported. */
  entries: Readonly<Partial<Record<PluginPlatform, string>>>;
  /** Complete resource allowlist; hashes bind every asset to this installed version. */
  files: readonly { path: string; sha256: string }[];
  contributions: readonly PluginUiContribution[];
}
export interface PluginCatalogEntry {
  manifest: PluginManifest;
  enabledByConfiguration: boolean;
  configurationSource: 'file' | 'host';
  removable?: boolean;
  packageName?: string;
  installation?: {
    state: 'unloaded' | 'loaded' | 'error';
    error?: string;
  };
}
export interface PluginUiView {
  pluginId: string;
  version: string;
  activationId: string;
  definition: Omit<PluginUiDefinition, 'entries'> & { entry: string };
}
export interface PluginUiSnapshot {
  ideas?: readonly import('./ideas.js').IdeaView[];
  revision: string;
  items: readonly PluginUiView[];
}

export interface PluginDiagnosticsEvent {
  at: string;
  event: 'activate' | 'disable' | 'update' | 'rollback' | 'revoke' | 'error';
  code?:
    | PluginInstallFailure['error']
    | 'hook_failed'
    | 'resource_failed'
    | 'cleanup_failed'
    | 'check_failed'
    | 'http_failed'
    | 'tool_failed';
}
export interface PluginDetails {
  author?: string;
  runtimeApi?: string;
  history: readonly string[];
  permissions: readonly string[];
  revoked: readonly string[];
  addedPermissions: readonly string[];
  removedPermissions: readonly string[];
  activationMs?: number;
  diagnostics: readonly PluginDiagnosticsEvent[];
}

export type PluginTrialInput =
  | { archive: string }
  | { files: readonly { path: string; data: string }[] };
export interface PluginTrialReview {
  name: string;
  version: string;
  kind: 'extension' | 'channel';
  permissions: readonly string[];
  runtimeApi?: string;
  pluginId?: string;
}

export interface PluginView {
  /** Opaque confirmation target for a managed instance in the current Runtime. */
  installationId?: string;
  details?: PluginDetails;
  /** Present only for an explicit, nonpersistent development trial. */
  developmentTrial?: { sourceFingerprint: string; removable?: boolean };
  manifest: PluginManifest;
  state: 'registered' | 'enabling' | 'enabled' | 'disabling' | 'error';
  desiredEnabled: boolean;
  configurationSource: 'runtime' | 'file';
  removable?: boolean;
  packageName?: string;
  config: Readonly<Record<string, JsonValue>>;
  grants: readonly PluginCapability[];
  storageCollections: readonly string[];
  routes: readonly { method: 'GET' | 'POST'; path: string }[];
  error?: string;
}

export interface PluginPrompt {
  /** Host-selected input for recall in an outer conversation, including event material. */
  recallInput?: { messageId: string; text: string };
  id: string;
  version: string;
  text: string;
  owner: RunOwner;
}
/** Retrieved data kept separate from user text until the host applies one injection budget. */
export interface PromptMemoryRecall {
  source: string;
  items: readonly {
    content: string;
    title?: string | undefined;
    readPath?: string | undefined;
    memoryId?: string | undefined;
    confidence?: number | undefined;
    /** Local date (YYYY-MM-DD) when the remembered matter happened or was mentioned. */
    occurredAt?: string | undefined;
  }[];
  partial: boolean;
  reason?: string | undefined;
}
export interface PluginPromptTransformResult {
  text: string;
  memoryRecall?: PromptMemoryRecall;
}
export interface PluginPromptResult extends PluginPrompt {
  memoryRecalls?: readonly PromptMemoryRecall[];
  applied: readonly { pluginId: string; version: string }[];
}
export interface PluginHttpRequest {
  context: RequestContext;
  query: Readonly<Record<string, string>>;
  body: JsonValue;
}
export interface PluginHttpResponse {
  status?: number;
  body: JsonValue;
}
/** Reserved contracts only. No registration or execution path exists in MVP. */
export interface FuturePluginHookMap {
  'goal.beforeExecute': { goalId: string; goalSessionId: string; generation: number };
  'run.beforeDispatch': { requestKey: string; owner: RunOwner; runtimeProfileId: string };
}

/** A registry package, optionally pinned to one exact version. No npm aliases, URLs or paths. */
export function pluginPackageSpec(value: string) {
  if (value.length > 300) return;
  const match =
    /^((?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*)(?:@((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?))?$/.exec(
      value,
    );
  if (!match || match[1]!.length > 214 || ['node_modules', 'favicon.ico'].includes(match[1]!))
    return;
  return { name: match[1]!, version: match[2] };
}

/** Match only a whole, directly submitted command. Never extract commands from quoted material. */
export function pluginInstallCommand(text: string) {
  const match =
    /^(?:hh install |(?:请)?(?:帮我)?安装[ \t]*(?:npm[ \t]*)?插件[ \t]*|(?:please )?install (?:the )?(?:npm )?plugin )([^\s]+)$/iu.exec(
      text.trim(),
    );
  return match && pluginPackageSpec(match[1]!) ? match[1] : undefined;
}

export type PluginVersionSwitch = Omit<PluginInstallation, 'state'> & {
  state: 'enabled' | 'disabled';
};

export interface PluginInstallation {
  name: string;
  version: string;
  pluginId: string;
  state: 'enabled';
}

/** The desktop can review a grant before retrying this exact package version. */
export interface PluginInstallApproval {
  state: 'approval_required';
  version: string;
  requiredPermissions: string[];
}

export type PluginInstallReason =
  | 'download_failed'
  | 'activation_failed'
  | 'invalid_package'
  | 'conflict';
export interface PluginInstallFailure {
  state: 'failed';
  error: PluginInstallReason | 'incompatible_runtime' | 'restore_failed';
  requiredRuntimeApi?: string;
  runtimeApiVersion?: string;
}

/** Safe to return through a review request. Do not expose npm output or plugin exceptions. */
export class PluginInstallError extends ApplicationError {
  constructor(
    code: ApplicationError['code'],
    message: string,
    readonly failure: Omit<PluginInstallFailure, 'state'>,
  ) {
    super(code, message);
  }
}

// Installation grants are scoped to one package. Collection access is never a wildcard.
export class PluginInstallationChangedError extends ApplicationError {
  constructor() {
    super('conflict', 'The reviewed plugin installation has changed');
  }
}
export class PluginPermissionError extends ApplicationError {
  constructor(
    readonly permissions: string[],
    readonly version?: string,
  ) {
    super(
      'forbidden',
      'Required permissions: ' +
        permissions.join(',') +
        '. Review before granting with --allow=' +
        permissions.join(','),
    );
  }
}
const basicGrants = [
  'http:register',
  'tools:register',
  'storage:read',
  'storage:write',
  'prompt:transform',
] as const;
export function isBasicPluginPermission(permission: string) {
  return basicGrants.some((basic) => basic === permission);
}
export const pluginPermissionSchema = z.union([
  z.enum([
    ...basicGrants,
    'hooks:listen',
    'channel:register',
    'channels:invoke',
    'channels:deliver',
    'channels:manage',
    'events:read',
    'secrets:manage',
  ]),
  z
    .string()
    .regex(/^storage:intercept:[a-z][a-z0-9_-]{0,79}$/)
    .refine((value) => value !== 'storage:intercept:plugin_registry_v1'),
]);
const maxDeclaredPermissions = 32;
const permissionList = z
  .array(pluginPermissionSchema)
  .min(1)
  .refine((items) => new Set(items).size === items.length);
export const pluginPermissionsSchema = permissionList.max(maxDeclaredPermissions);
// Legacy manifests may also grant basic capabilities absent from hhPlugin.permissions.
export const pluginGrantsSchema = permissionList
  .max(maxDeclaredPermissions + basicGrants.length)
  .refine(
    (items) =>
      items.filter((item) => !isBasicPluginPermission(item)).length <= maxDeclaredPermissions,
  );
// Installation IDs are scoped to a Runtime instance. CLI commands without a prior review
// target the current installation. Desktop confirmations always carry their original target.
const installationId = z.uuid();
export const pluginCommandSchemas = {
  configure: z.strictObject({
    config: z.record(z.string(), z.json()),
    installationId: installationId.optional(),
  }),
  toggle: z.strictObject({ installationId: installationId.optional() }),
  install: z.strictObject({
    spec: z.string(),
    allow: pluginGrantsSchema.optional(),
    reviewPermissions: z.literal(true).optional(),
    rollback: z.literal(true).optional(),
    installationId: installationId.nullable().optional(),
  }),
  update: z.strictObject({
    name: z.string().optional(),
    checkOnly: z.boolean().optional(),
    allow: pluginGrantsSchema.optional(),
    version: z.string().optional(),
    installationId: installationId.optional(),
  }),
  revoke: z.strictObject({
    revoke: z.string(),
    permissions: pluginGrantsSchema,
    installationId: installationId.optional(),
  }),
  reapprove: z.strictObject({
    reapprove: z.string(),
    permissions: pluginGrantsSchema,
    installationId,
  }),
  uninstall: z.strictObject({
    target: z.string(),
    by: z.enum(['id', 'package']).optional(),
    purge: z.boolean().optional(),
    installationId: installationId.optional(),
  }),
  stopTrial: z.strictObject({ trialId: z.string(), installationId: installationId.optional() }),
};
function permissions(arg: string) {
  if (!arg.startsWith('--allow=')) return;
  return pluginGrantsSchema.safeParse(arg.slice(8).split(',')).data;
}
export function pluginInstallOptions(text: string) {
  const spec = pluginInstallCommand(text);
  if (spec) return { spec };
  const [cli, command, target, flag, ...extra] = text.trim().split(/[ \t]+/);
  if (
    cli !== 'hh' ||
    command !== 'install' ||
    !target ||
    !pluginPackageSpec(target) ||
    !flag ||
    extra.length
  )
    return;
  const allow = permissions(flag);
  if (allow) return { spec: target, allow };
}

export interface PluginUpdateOptions {
  installationId?: string;
  allow?: string[];
  name?: string;
  checkOnly?: boolean;
  /** Apply a named grant only to the version the user reviewed. */
  version?: string;
}

/** The installed version is the version observed before this command. */
export interface PluginUpdateResult {
  name: string;
  pluginId: string;
  currentVersion: string;
  latestVersion?: string;
  status: 'current' | 'available' | 'updated' | 'failed';
  reason?: PluginInstallReason;
  error?:
    | 'check_failed'
    | 'update_failed'
    | 'approval_required'
    | 'restore_failed'
    | 'incompatible_runtime';
  requiredRuntimeApi?: string;
  runtimeApiVersion?: string;
  requiredPermissions?: string[];
}

export interface PluginUninstallOptions {
  installationId?: string;
  by?: 'id' | 'package';
  purge?: boolean;
}

export interface PluginUninstallResult {
  name: string;
  pluginId: string;
  version: string;
  status: 'uninstalled';
  data: 'retained' | 'purged';
}

export function pluginUpdateOptions(args: readonly string[]): PluginUpdateOptions | undefined {
  const options: PluginUpdateOptions = {};
  for (const arg of args) {
    if (arg === '--check' && !options.checkOnly) options.checkOnly = true;
    else if (!options.name && pluginPackageSpec(arg)?.name === arg) options.name = arg;
    else if (!options.allow && arg.startsWith('--allow=')) {
      const allow = permissions(arg);
      if (!allow) return;
      options.allow = allow;
    } else return;
  }
  if (options.allow && (!options.name || options.checkOnly)) return;
  return options;
}

export function pluginUpdateCommand(text: string) {
  const [cli, command, ...args] = text.trim().split(/[ \t]+/);
  if (cli === 'hh' && command === 'update') return pluginUpdateOptions(args);
}

export function pluginUninstallOptions(args: readonly string[]) {
  const target = args[0];
  if (!target || target.length > 214 || /\s/.test(target)) return;
  const options: PluginUninstallOptions = {};
  for (const flag of args.slice(1)) {
    if (flag === '--purge' && !options.purge) options.purge = true;
    else if (flag === '--id' && !options.by) options.by = 'id';
    else if (flag === '--package' && !options.by) options.by = 'package';
    else return;
  }
  if (
    (options.by !== 'id' && pluginPackageSpec(target)?.name === target) ||
    (options.by !== 'package' && /^[a-z][a-z0-9-]{0,63}$/.test(target))
  )
    return { target, ...options };
}

export function pluginUninstallCommand(text: string) {
  const [cli, command, ...args] = text.trim().split(/[ \t]+/);
  if (cli === 'hh' && command === 'uninstall') return pluginUninstallOptions(args);
}
