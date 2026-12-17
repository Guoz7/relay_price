/**
 * Unified 6-client configuration template builder (single source of truth).
 * Shared by ClientConfigModal, SetupCenterPage, VerifyVaultPage, and MiniBrowserModal.
 */

export interface ClientConfigInput {
  origin: string;
  v1Url: string;
  apiKey: string;
  model: string;
  providerName: string;
  clineProvider?: "openai" | "anthropic";
}

export interface UnifiedClientConfigs {
  claudeJson: string;
  claudeBash: string;
  claudePs: string;
  cherryJson: string;
  cursorSummary: string;
  clineBaseUrl: string;
  clineJson: string;
  codexToml: string;
  codexBash: string;
  codexPs: string;
  codexProbeCurl: string;
  dotEnv: string;
  pySdk: string;
}

export function normalizeRelayOrigin(raw: string, fallback = "https://agentied.top"): string {
  const s = (raw || "").trim();
  if (!s) return fallback;
  const withProto = /^https?:\/\//i.test(s) ? s : `https://${s}`;
  return withProto.replace(/\/+$/, "").replace(/\/v1$/i, "");
}

function escBashSingle(s: string): string {
  return s.replace(/'/g, "'\\''");
}

function escPowerShellSingle(s: string): string {
  return s.replace(/'/g, "''");
}

export function buildClaudeCodeQuickEnv(baseUrl: string, apiKey: string, model?: string): string {
  const origin = normalizeRelayOrigin(baseUrl);
  const lines = [
    `export ANTHROPIC_BASE_URL='${escBashSingle(origin)}'`,
    `export ANTHROPIC_AUTH_TOKEN='${escBashSingle(apiKey)}'`,
  ];
  if (model && model.trim()) {
    lines.push(`export ANTHROPIC_MODEL='${escBashSingle(model.trim())}'`);
  }
  return lines.join("\n");
}

export function buildOpenAiQuickEnv(baseUrl: string, apiKey: string, model?: string): string {
  const origin = normalizeRelayOrigin(baseUrl);
  const lines = [
    `OPENAI_BASE_URL=${origin}/v1`,
    `OPENAI_API_KEY=${apiKey}`,
  ];
  if (model && model.trim()) {
    lines.push(`OPENAI_MODEL=${model.trim()}`);
  }
  return lines.join("\n");
}

export function buildAllClientConfigs(input: ClientConfigInput): UnifiedClientConfigs {
  const origin = normalizeRelayOrigin(input.origin);
  const v1Url = (input.v1Url || `${origin}/v1`).replace(/\/+$/, "");
  const key = input.apiKey.trim() || "sk-你的API密钥";
  const m = input.model.trim() || "claude-sonnet-5-5";
  const pName = input.providerName.trim() || "Relay API";
  const clineProvider = input.clineProvider ?? "openai";

  // 1. Claude Code
  const claudeJson = JSON.stringify(
    {
      env: {
        ANTHROPIC_BASE_URL: origin,
        ANTHROPIC_AUTH_TOKEN: key,
        ANTHROPIC_MODEL: m,
        ANTHROPIC_DEFAULT_SONNET_MODEL: m,
        ANTHROPIC_DEFAULT_HAIKU_MODEL: m,
      },
    },
    null,
    2,
  );
  const claudeBash = `export ANTHROPIC_BASE_URL='${escBashSingle(origin)}' ANTHROPIC_AUTH_TOKEN='${escBashSingle(key)}' && claude --model '${escBashSingle(m)}'`;
  const claudePs = `$env:ANTHROPIC_BASE_URL='${escPowerShellSingle(origin)}'; $env:ANTHROPIC_AUTH_TOKEN='${escPowerShellSingle(key)}'; claude --model '${escPowerShellSingle(m)}'`;

  // 2. Cherry Studio
  const cherryJson = JSON.stringify(
    {
      id: `relay-${pName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "custom"}`,
      name: pName,
      type: "openai",
      apiHost: origin,
      apiKey: key,
      models: [
        {
          id: m,
          name: m,
          group: "default",
        },
      ],
    },
    null,
    2,
  );

  // 3. Cursor
  const cursorSummary = [
    `# Cursor 自定义模型配置（${pName}）`,
    `1. 打开 Cursor Settings → Models → OpenAI API Key`,
    `2. OpenAI API Key: ${key}`,
    `3. 开启 "Override OpenAI Base URL (when using key)" 填入:`,
    `   ${v1Url}`,
    `4. 关闭不需要/同名的内置模型开关，点击 "+ Add Model" 添加精确模型 ID:`,
    `   ${m}`,
    `5. 点击 Verify 确认出现绿色对勾，在聊天窗口切换至该模型即可。`,
  ].join("\n");

  // 4. Cline / Roo Code
  const clineBaseUrl = clineProvider === "anthropic" ? origin : v1Url;
  const clineJson = JSON.stringify(
    clineProvider === "anthropic"
      ? {
          apiProvider: "anthropic",
          anthropicBaseUrl: origin,
          apiKey: key,
          apiModelId: m,
          enablePromptCaching: true,
        }
      : {
          apiProvider: "openai",
          openAiBaseUrl: v1Url,
          openAiApiKey: key,
          openAiModelId: m,
          openAiModelInfo: {
            supportsPromptCache: true,
            supportsImages: false,
            contextWindow: 128000,
            maxTokens: 8192,
          },
        },
    null,
    2,
  );

  // 5. Codex CLI
  const codexToml = [
    `model_provider = "relay"`,
    `model = ${JSON.stringify(m)}`,
    `model_reasoning_effort = "high"`,
    ``,
    `[model_providers.relay]`,
    `name = ${JSON.stringify(pName)}`,
    `base_url = ${JSON.stringify(v1Url)}`,
    `wire_api = "responses"`,
    `env_key = "RELAY_API_KEY"`,
  ].join("\n");
  const codexBash = `export RELAY_API_KEY='${escBashSingle(key)}' && codex`;
  const codexPs = `$env:RELAY_API_KEY='${escPowerShellSingle(key)}'; codex`;
  const codexProbeCurl = `curl -sS '${escBashSingle(v1Url)}/responses' \\\n  -H 'Authorization: Bearer ${escBashSingle(key)}' \\\n  -H 'Content-Type: application/json' \\\n  -d '${escBashSingle(JSON.stringify({ model: m, input: "Reply OK" }))}'`;

  // 6. OpenClaw / OpenAI SDK
  const dotEnv = [
    `# OpenClaw / OpenAI Compatible 通用环境变量`,
    `OPENAI_BASE_URL=${v1Url}`,
    `OPENAI_API_KEY=${key}`,
    `OPENAI_MODEL=${m}`,
  ].join("\n");

  const pySdk = [
    `import time`,
    `from openai import OpenAI`,
    ``,
    `client = OpenAI(base_url=${JSON.stringify(v1Url)}, api_key=${JSON.stringify(key)})`,
    `t0 = time.perf_counter()`,
    `resp = client.chat.completions.create(`,
    `    model=${JSON.stringify(m)},`,
    `    messages=[{"role": "user", "content": "Reply OK"}],`,
    `)`,
    `print(f"{(time.perf_counter() - t0):.2f}s:", resp.choices[0].message.content)`,
  ].join("\n");

  return {
    claudeJson,
    claudeBash,
    claudePs,
    cherryJson,
    cursorSummary,
    clineBaseUrl,
    clineJson,
    codexToml,
    codexBash,
    codexPs,
    codexProbeCurl,
    dotEnv,
    pySdk,
  };
}
