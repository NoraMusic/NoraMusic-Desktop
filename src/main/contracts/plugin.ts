import type {
  BootstrapSnapshot, MusicSourceDTO, PluginDTO, PluginImportPreflight, PluginKind,
  PluginsSnapshot, SourcesSnapshot, TopicName, TopicPayloadMap,
} from '../../shared';

export type HostPluginKind = PluginKind | 'source';
export type HostPluginDTO = Omit<PluginDTO, 'kind'> & { kind: HostPluginKind };
export type HostPluginsSnapshot = Omit<PluginsSnapshot, 'plugins' | 'store'> & { plugins: HostPluginDTO[]; store?: HostPluginDTO[] };
export type HostPluginImportPreflight = Omit<PluginImportPreflight, 'plugin'> & { plugin?: HostPluginDTO };

export type HostMusicSourceDTO = Omit<MusicSourceDTO, 'originType'> & {
  originType: MusicSourceDTO['originType'] | 'plugin';
  pluginId?: string;
  pluginState?: HostPluginDTO['state'];
};

export interface SourceInstallHint {
  action: 'openPlugins';
  kind: 'source';
  repoId: string;
  pluginIds: string[];
  message: string;
}

export type HostSourcesSnapshot = Omit<SourcesSnapshot, 'sources' | 'protocolMatrix'> & {
  sources: HostMusicSourceDTO[];
  protocolMatrix: { lxV2: 'supported'; ceruV3: 'resolveOnly' };
  installHint?: SourceInstallHint;
};

export type HostBootstrapSnapshot = Omit<BootstrapSnapshot, 'plugins' | 'sources'> & {
  plugins: HostPluginsSnapshot;
  sources: HostSourcesSnapshot;
};

export type HostTopicPayloadMap = Omit<TopicPayloadMap, 'plugins.changed' | 'sources.changed'> & {
  'plugins.changed': HostPluginsSnapshot;
  'sources.changed': HostSourcesSnapshot;
};

export type HostTopicListener<K extends TopicName> = (payload: HostTopicPayloadMap[K]) => void;
