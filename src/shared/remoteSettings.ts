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
export interface AiMessage { role: 'user' | 'assistant'; content: string }
export interface ConnectionMeasurement { latencyMs: number }
