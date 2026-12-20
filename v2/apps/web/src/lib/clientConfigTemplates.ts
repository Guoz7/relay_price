/**
 * Unified 6-client configuration template builder (single source of truth).
 * Shared by ClientConfigModal, SetupCenterPage, VerifyVaultPage, and MiniBrowserModal.
 */

export type PreferredClientId = "claude_code" | "codex" | "cursor" | "sdk";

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
  claudeApplyBash: string;
  claudeApplyPs: string;
  cherryJson: string;
  cursorSummary: string;
  clineBaseUrl: string;
  clineJson: string;
  codexToml: string;
  codexBash: string;
  codexPs: string;
  codexApplyBash: string;
  codexApplyPs: string;
  codexProbeCurl: string;
  dotEnv: string;
  dotEnvApplyBash: string;
  dotEnvApplyPs: string;
  pySdk: string;
}

const TRAILING_PATH_RE = /(?:\/v1)?(?:\/(?:chat\/completions|messages|responses|models))?\/?$/i;

function sanitizeSingleLine(raw: string): string {
  return (raw || "").replace(/[\r\n\0]+/g, "").trim();
}

export function normalizeRelayOrigin(raw: string, fallback = "https://agentied.top"): string {
  const s = sanitizeSingleLine(raw);
  if (!s) return fallback;
  const withProto = /^https?:\/\//i.test(s) ? s : `https://${s}`;
  try {
    const u = new URL(withProto);
    const cleanPath = u.pathname
      .replace(TRAILING_PATH_RE, "")
      .replace(/\/v1$/i, "")
      .replace(/\/+$/, "");
    return `${u.origin}${cleanPath}`;
  } catch {
    return withProto
      .replace(/#.*$/, "")
      .replace(/\?.*$/, "")
      .replace(TRAILING_PATH_RE, "")
      .replace(/\/v1$/i, "")
      .replace(/\/+$/, "");
  }
}

export function inferPreferredClient(opts: {
  model?: string | null;
  protocol?: "openai" | "anthropic" | null;
  preferred?: PreferredClientId | null;
}): PreferredClientId {
  const m = (opts.model || "").trim().toLowerCase();
  if (opts.protocol === "anthropic") return "claude_code";
  if (/\bcodex\b/.test(m)) return "codex";
  if (opts.preferred && ["claude_code", "codex", "cursor", "sdk"].includes(opts.preferred)) {
    return opts.preferred;
  }
  if (/^(?:gpt-[56]|o[134](?:-|$))/.test(m)) return "codex";
  if (m.includes("claude")) return "claude_code";
  return "claude_code";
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
  const v1Url = sanitizeSingleLine(input.v1Url || `${origin}/v1`).replace(/\/+$/, "");
  const key = sanitizeSingleLine(input.apiKey) || "sk-你的API密钥";
  const m = sanitizeSingleLine(input.model) || "claude-sonnet-5-5";
  const pName = sanitizeSingleLine(input.providerName) || "Relay API";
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
  const claudeApplyBash = `ANTHROPIC_BASE_URL='${escBashSingle(origin)}' ANTHROPIC_AUTH_TOKEN='${escBashSingle(key)}' ANTHROPIC_MODEL='${escBashSingle(m)}' node -e 'const fs=require("fs"),p=require("path"),f=p.join(require("os").homedir(),".claude","settings.json");fs.mkdirSync(p.dirname(f),{recursive:true});let d={};if(fs.existsSync(f)){fs.copyFileSync(f,f+".bak");try{d=JSON.parse(fs.readFileSync(f,"utf8"))}catch{}}d.env={...(d.env||{}),ANTHROPIC_BASE_URL:process.env.ANTHROPIC_BASE_URL,ANTHROPIC_AUTH_TOKEN:process.env.ANTHROPIC_AUTH_TOKEN,ANTHROPIC_MODEL:process.env.ANTHROPIC_MODEL,ANTHROPIC_DEFAULT_SONNET_MODEL:process.env.ANTHROPIC_MODEL,ANTHROPIC_DEFAULT_HAIKU_MODEL:process.env.ANTHROPIC_MODEL};fs.writeFileSync(f,JSON.stringify(d,null,2)+"\\n");console.log("OK:",f)'`;
  const claudeApplyPs = `$f=Join-Path $HOME '.claude\\settings.json'; New-Item -ItemType Directory -Force (Split-Path $f)|Out-Null; $d=if(Test-Path $f){Copy-Item $f "$f.bak" -Force; Get-Content $f -Raw -Encoding UTF8|ConvertFrom-Json}else{[pscustomobject]@{}}; if(-not $d.env){$d|Add-Member -NotePropertyName env -NotePropertyValue ([pscustomobject]@{}) -Force}; @{ANTHROPIC_BASE_URL='${escPowerShellSingle(origin)}';ANTHROPIC_AUTH_TOKEN='${escPowerShellSingle(key)}';ANTHROPIC_MODEL='${escPowerShellSingle(m)}';ANTHROPIC_DEFAULT_SONNET_MODEL='${escPowerShellSingle(m)}';ANTHROPIC_DEFAULT_HAIKU_MODEL='${escPowerShellSingle(m)}'}.GetEnumerator()|%{$d.env|Add-Member -NotePropertyName $_.Key -NotePropertyValue $_.Value -Force}; [System.IO.File]::WriteAllText($f, ($d|ConvertTo-Json -Depth 32)+"\`n", [System.Text.UTF8Encoding]::new($false)); Write-Host "OK: $f"`;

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
  const codexApplyBash = `mkdir -p ~/.codex && (if [ -f ~/.codex/config.toml ]; then cp ~/.codex/config.toml ~/.codex/config.toml.bak; fi) && printf '%s\\n' '${escBashSingle(codexToml)}' > ~/.codex/config.toml && export RELAY_API_KEY='${escBashSingle(key)}' && echo "OK: ~/.codex/config.toml"`;
  const codexApplyPs = `$f=Join-Path $HOME '.codex\\config.toml'; New-Item -ItemType Directory -Force (Split-Path $f)|Out-Null; if(Test-Path $f){Copy-Item $f "$f.bak" -Force}; $c=@'\n${codexToml}\n'@; [System.IO.File]::WriteAllText($f, $c+"\`n", [System.Text.UTF8Encoding]::new($false)); $env:RELAY_API_KEY='${escPowerShellSingle(key)}'; Write-Host "OK: $f"`;
  const codexProbeCurl = `curl -sS '${escBashSingle(v1Url)}/responses' \\\n  -H 'Authorization: Bearer ${escBashSingle(key)}' \\\n  -H 'Content-Type: application/json' \\\n  -d '${escBashSingle(JSON.stringify({ model: m, input: "Reply OK" }))}'`;

  // 6. OpenClaw / OpenAI SDK
  const dotEnv = [
    `# OpenClaw / OpenAI Compatible 通用环境变量`,
    `OPENAI_BASE_URL=${v1Url}`,
    `OPENAI_API_KEY=${key}`,
    `OPENAI_MODEL=${m}`,
  ].join("\n");
  const dotEnvApplyBash = `(if [ -f .env ]; then cp .env .env.bak; fi) && printf '\\n%s\\n' '${escBashSingle(dotEnv)}' >> .env && echo "OK: ./.env"`;
  const dotEnvApplyPs = `$f=Join-Path (Get-Location) '.env'; if(Test-Path $f){Copy-Item $f "$f.bak" -Force}; $c=@'\n${dotEnv}\n'@; [System.IO.File]::AppendAllText($f, "\`n"+$c+"\`n", [System.Text.UTF8Encoding]::new($false)); Write-Host "OK: $f"`;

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
    claudeApplyBash,
    claudeApplyPs,
    cherryJson,
    cursorSummary,
    clineBaseUrl,
    clineJson,
    codexToml,
    codexBash,
    codexPs,
    codexApplyBash,
    codexApplyPs,
    codexProbeCurl,
    dotEnv,
    dotEnvApplyBash,
    dotEnvApplyPs,
    pySdk,
  };
}
