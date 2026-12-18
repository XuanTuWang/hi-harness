export { defineChannel, defineExtension } from './author.js';
export type { ChannelAdapter, JsonValue, PluginManifest } from './author.js';
export type * from './api.js';
export { registerMediaModelSettings } from './media-model-settings.js';
export type * from './ports.js';
export type { PluginTrial } from './trial.js';
export { parsePluginTrialInput, inspectPluginTrial } from './local-trial.js';
export { createPluginHost } from './host.js';
export { createAgentDefineProvider } from './agent-definitions.js';
export type * from './authorization.js';
export * from './channel-deployment.js';
export { boundedDecisionRequest, createDecisionHttpClient } from './decision-http.js';
export { renderDecisionChoices } from '@hi-harness/prompts';
export { captureTokenUsage } from '@hi-harness/model-usage';
export { createChannelWorker, serveChannelWorker } from './channel-worker.js';
export type { ChannelWorker, ChannelWorkerContext } from './channel-worker.js';
export { createDecisionProviderCatalog, decisionHttpFields } from './decision-config.js';
export { createPluginRegistry } from './registry.js';
export type { PluginRegistry, PluginCatalogEntry } from './registry.js';
export { loadInstalledPlugins, prepareExtension } from './loader.js';
export {
  checkPluginRuntimeApi,
  pluginRuntimeApiVersion,
  PluginRuntimeCompatibilityError,
} from './runtime-compatibility.js';
export type { InstalledPlugins } from './loader.js';
export { assetContentDigest } from './asset-packages.js';
export { petContentDigest, validatePetAtlas } from './pets.js';
export type { PetCatalogPort } from './pets.js';

export { themeManifestArchive, createManagedThemes, type ThemeCatalogPort } from './themes.js';
export { createManagedPets } from './managed-pets.js';
export { resolveDecisionPreset } from './decision-preset.js';
export { readMediaResponse } from './media-response.js';

export { registerSpeechInput, registerSpeechOutput } from './speech-http.js';
export { synthesizeSpeech, transcribeFile, speechProvider } from './speech-protocol.js';

export { mediaServices } from './media-providers.js';
export type { MediaKind, MediaService } from './media-providers.js';
export type { MediaModelSettingsOptions } from './media-model-settings.js';
export type { SpeechInputAdapters, SpeechOutputAdapters } from './speech-http.js';
export { openTranscription } from './speech-protocol.js';
export type { SpeechConnection, TranscriptionStream } from './speech-protocol.js';
