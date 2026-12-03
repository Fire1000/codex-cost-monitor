import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import { getCodexHome } from './utils';

export interface RuntimeInfo {
    model?: string;
    modelProvider?: string;
    reasoningEffort?: string;
    authMode?: string;
    apiKeyMasked: string;
    apiKeyFingerprint: string;
    apiKeySource: string;
}

export interface CodexConfigInfo {
    model?: string;
    modelProvider?: string;
    reasoningEffort?: string;
    authMode?: string;
    providerApiKey?: string;
    providerEnvKey?: string;
    providerSection?: string;
    providerApiKeyField?: string;
}

export const EMPTY_RUNTIME_INFO: RuntimeInfo = {
    apiKeyMasked: '未检测到',
    apiKeyFingerprint: '',
    apiKeySource: '',
};

export function maskApiKey(value: unknown): string {
    const key = typeof value === 'string' ? value.trim() : '';
    if (!key) return '未检测到';
    const prefixLength = key.toLowerCase().startsWith('sk-') ? 5 : 3;
    const suffixLength = 4;
    const hiddenLength = key.length - prefixLength - suffixLength;
    if (hiddenLength < 1) return '*'.repeat(key.length);
    return `${key.slice(0, prefixLength)}${'*'.repeat(hiddenLength)}${key.slice(-suffixLength)}`;
}

/**
 * Codex 配置只需要少量字段。这里不引入完整 TOML 解析器，只提取运行元数据，
 * 并兼容 provider 的直接 token、env_key 和 Authorization header 三种写法。
 */
export function parseCodexConfig(text: string): CodexConfigInfo {
    const info: CodexConfigInfo = {};
    const providerTokens = new Map<string, string>();
    const providerTokenFields = new Map<string, string>();
    const providerEnvKeys = new Map<string, string>();
    const providerHeaderTokens = new Map<string, string>();
    let section = '';

    for (const rawLine of text.split(/\r?\n/)) {
        const line = stripTomlComment(rawLine).trim();
        if (!line) continue;

        const sectionMatch = /^\[([^\]]+)\]$/.exec(line);
        if (sectionMatch) {
            section = sectionMatch[1].trim();
            continue;
        }

        const pair = /^([A-Za-z0-9_.-]+)\s*=\s*(.+)$/.exec(line);
        if (!pair) continue;
        const key = pair[1];
        const value = parseTomlString(pair[2]);
        if (!value) continue;

        if (!section) {
            if (key === 'model') info.model = value;
            else if (key === 'model_provider') info.modelProvider = value;
            else if (key === 'model_reasoning_effort') info.reasoningEffort = value;
            else if (key === 'preferred_auth_method') info.authMode = value;
            continue;
        }

        const providerMatch = /^model_providers\.([^.]+)$/.exec(section);
        if (providerMatch) {
            const providerId = providerMatch[1];
            if (key === 'experimental_bearer_token' || key === 'api_key') {
                providerTokens.set(providerId, value);
                providerTokenFields.set(providerId, key);
            } else if (key === 'env_key') {
                providerEnvKeys.set(providerId, value);
                providerTokenFields.set(providerId, key);
            }
            continue;
        }

        const headerMatch = /^model_providers\.([^.]+)\.http_headers$/.exec(section);
        if (headerMatch && key.toLowerCase() === 'authorization') {
            const providerId = headerMatch[1];
            providerHeaderTokens.set(providerId, value.replace(/^Bearer\s+/i, '').trim());
            providerTokenFields.set(providerId, 'http_headers.Authorization');
        }
    }

    if (info.modelProvider) {
        info.providerSection = `model_providers.${info.modelProvider}`;
        info.providerApiKey =
            providerTokens.get(info.modelProvider) ||
            providerHeaderTokens.get(info.modelProvider);
        info.providerEnvKey = providerEnvKeys.get(info.modelProvider);
        info.providerApiKeyField = providerTokenFields.get(info.modelProvider);
    }
    return info;
}

export async function getRuntimeInfo(): Promise<RuntimeInfo> {
    const home = getCodexHome();
    const configPath = path.join(home, 'config.toml');
    let configText = '';
    try {
        configText = await fs.promises.readFile(configPath, 'utf-8');
    } catch {
        // 没有 config.toml 时仍可尝试 auth.json / 环境变量。
    }
    const config = parseCodexConfig(configText);

    let apiKey = '';
    let apiKeySource = '';
    if (config.providerApiKey) {
        apiKey = config.providerApiKey;
        apiKeySource = config.providerSection
            ? `Codex 配置 · ${config.providerSection}${
                config.providerApiKeyField ? `.${config.providerApiKeyField}` : ''
            }`
            : 'Codex 配置';
    } else if (config.providerEnvKey && process.env[config.providerEnvKey]) {
        apiKey = process.env[config.providerEnvKey] || '';
        apiKeySource = `环境变量 · ${config.providerEnvKey}`;
    }

    if (!apiKey) {
        const authKey = await readAuthKey(path.join(home, 'auth.json'));
        if (authKey) {
            apiKey = authKey;
            apiKeySource = 'Codex auth.json';
        }
    }
    if (!apiKey && process.env.OPENAI_API_KEY) {
        apiKey = process.env.OPENAI_API_KEY;
        apiKeySource = '环境变量 · OPENAI_API_KEY';
    }

    return {
        model: config.model,
        modelProvider: config.modelProvider,
        reasoningEffort: config.reasoningEffort,
        authMode: config.authMode,
        apiKeyMasked: maskApiKey(apiKey),
        apiKeyFingerprint: apiKey
            ? `sha256:${createHash('sha256').update(apiKey).digest('hex')}`
            : '',
        apiKeySource,
    };
}

async function readAuthKey(authPath: string): Promise<string> {
    try {
        const raw = await fs.promises.readFile(authPath, 'utf-8');
        const auth = JSON.parse(raw);
        const key = auth?.OPENAI_API_KEY;
        return typeof key === 'string' ? key.trim() : '';
    } catch {
        return '';
    }
}

function stripTomlComment(line: string): string {
    let inBasicString = false;
    let inLiteralString = false;
    let escaped = false;
    for (let i = 0; i < line.length; i++) {
        const char = line[i];
        if (inBasicString) {
            if (escaped) escaped = false;
            else if (char === '\\') escaped = true;
            else if (char === '"') inBasicString = false;
        } else if (inLiteralString) {
            if (char === "'") inLiteralString = false;
        } else if (char === '"') {
            inBasicString = true;
        } else if (char === "'") {
            inLiteralString = true;
        } else if (char === '#') {
            return line.slice(0, i);
        }
    }
    return line;
}

function parseTomlString(rawValue: string): string | undefined {
    const value = rawValue.trim();
    if (value.startsWith('"')) {
        const match = /^"((?:\\.|[^"\\])*)"/.exec(value);
        if (!match) return undefined;
        try {
            return JSON.parse(`"${match[1]}"`);
        } catch {
            return match[1];
        }
    }
    if (value.startsWith("'")) {
        const match = /^'([^']*)'/.exec(value);
        return match ? match[1] : undefined;
    }
    return undefined;
}
