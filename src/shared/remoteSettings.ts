import type { TrackKey } from './dto';

export const AI_PROVIDERS = [
  { id: 'deepseek', name: 'DeepSeek', defaultModel: 'deepseek-chat', baseUrl: 'https://api.deepseek.com/v1' },
  { id: 'openai', name: 'OpenAI', defaultModel: 'gpt-4o-mini', baseUrl: 'https://api.openai.com/v1' },
  { id: 'siliconflow', name: '硅基流动', defaultModel: 'deepseek-ai/DeepSeek-V3', baseUrl: 'https://api.siliconflow.cn/v1' },
  { id: 'custom', name: '自定义', defaultModel: '', baseUrl: '' },
] as const;

export interface NetworkSettings {
  proxyMode: 'none' | 'system' | 'http' | 'socks5';
  proxyHost: string;
  proxyPort: string;
  proxyUser: string;
  trustSystemCert: boolean;
}

export interface AiSettings {
  aiProvider: (typeof AI_PROVIDERS)[number]['id'];
  aiBaseUrl: string;
  aiModel: string;
  aiShowOrb: boolean;
}

export const DEFAULT_NETWORK_SETTINGS: NetworkSettings = {
  proxyMode: 'none', proxyHost: '', proxyPort: '', proxyUser: '', trustSystemCert: true,
};

export const DEFAULT_AI_SETTINGS: AiSettings = {
  aiProvider: 'deepseek', aiBaseUrl: '', aiModel: '', aiShowOrb: true,
};

export type ProxyDraft = NetworkSettings & { password?: string | null };
export type AiDraft = Pick<AiSettings, 'aiProvider' | 'aiBaseUrl' | 'aiModel'> & { apiKey?: string | null };
export interface ProxyState { hasProxyPass: boolean; persistent: boolean }
export interface AiState { configured: boolean; hasApiKey: boolean; persistent: boolean }

export interface AiTrackCard {
  ref: string;
  key: TrackKey;
  title: string;
  artistText: string;
  album?: string;
  durationMs?: number;
  artworkUrl?: string;
  sourceLabel?: string;
}

export interface AiPlaylistCard {
  ref: string;
  id: string;
  name: string;
  trackCount: number;
  artworkUrl?: string;
  sourceLabel?: string;
  isLocal: boolean;
}

export interface AiToolExecution {
  id: string;
  name: string;
  label: string;
  status: 'running' | 'done' | 'error';
  summary?: string;
  tracks?: AiTrackCard[];
  playlists?: AiPlaylistCard[];
  lyricsText?: string;
}

export interface AiMessage {
  role: 'user' | 'assistant';
  content: string;
  tools?: AiToolExecution[];
}

export type AiStreamEvent =
  | { turnId: string; type: 'delta'; text: string }
  | { turnId: string; type: 'tool_start'; tool: AiToolExecution }
  | { turnId: string; type: 'tool_end'; tool: AiToolExecution }
  | { turnId: string; type: 'speech'; action: 'speak' | 'stop'; text?: string }
  | { turnId: string; type: 'done'; message: AiMessage }
  | { turnId: string; type: 'error'; message: string };

export interface ConnectionMeasurement { latencyMs: number }
