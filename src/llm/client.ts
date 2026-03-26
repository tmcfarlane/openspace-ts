/**
 * client.ts — LLM client using Cloudflare AI Gateway.
 *
 * TypeScript port of openspace/llm/client.py
 * Replaces LiteLLM with the OpenAI SDK pointed at Cloudflare AI Gateway.
 *
 * Cloudflare AI Gateway base URL pattern:
 *   https://gateway.ai.cloudflare.com/v1/{account_id}/{gateway_id}/{provider}
 *
 * For OpenAI-compatible models (GPT-4o, etc.):
 *   baseURL = https://gateway.ai.cloudflare.com/v1/{account_id}/{gateway_id}/openai
 *
 * For Anthropic models:
 *   baseURL = https://gateway.ai.cloudflare.com/v1/{account_id}/{gateway_id}/anthropic
 *
 * Environment variables:
 *   CF_ACCOUNT_ID       — Cloudflare account ID
 *   CF_GATEWAY_ID       — AI Gateway ID
 *   OPENAI_API_KEY      — OpenAI API key (for OpenAI-compatible models)
 *   ANTHROPIC_API_KEY   — Anthropic API key (for Claude models)
 *   OPENSPACE_MODEL     — Default model (e.g. "gpt-4o" or "claude-sonnet-4-6")
 */

import OpenAI from "openai";
import type { ChatCompletionMessageParam, ChatCompletionTool } from "openai/resources/chat/completions";

// ---------------------------------------------------------------------------
// Cloudflare AI Gateway URL builder
// ---------------------------------------------------------------------------

export interface CFGatewayConfig {
  accountId: string;
  gatewayId: string;
  provider?: "openai" | "anthropic" | "workers-ai";
}

export function buildCFGatewayBaseURL(config: CFGatewayConfig): string {
  const provider = config.provider ?? "openai";
  return `https://gateway.ai.cloudflare.com/v1/${config.accountId}/${config.gatewayId}/${provider}`;
}

// ---------------------------------------------------------------------------
// Config from environment
// ---------------------------------------------------------------------------

export interface LLMConfig {
  model: string;
  baseURL?: string;
  apiKey?: string;
  maxRetries?: number;
  timeout?: number;
}

export function getLLMConfigFromEnv(): LLMConfig {
  const accountId = process.env["CF_ACCOUNT_ID"] ?? "";
  const gatewayId = process.env["CF_GATEWAY_ID"] ?? "";
  const model = process.env["OPENSPACE_MODEL"] ?? "gpt-4o";

  let baseURL: string | undefined;
  if (accountId && gatewayId) {
    // Route through Cloudflare AI Gateway
    const provider = model.startsWith("claude") ? "anthropic" : "openai";
    baseURL = buildCFGatewayBaseURL({ accountId, gatewayId, provider });
  }

  const apiKey = model.startsWith("claude")
    ? (process.env["ANTHROPIC_API_KEY"] ?? "")
    : (process.env["OPENAI_API_KEY"] ?? "");

  return { model, baseURL, apiKey };
}

// ---------------------------------------------------------------------------
// Message types
// ---------------------------------------------------------------------------

export type Message = ChatCompletionMessageParam;

export interface LLMResponse {
  message: {
    role: string;
    content: string;
    tool_calls?: Array<{
      id: string;
      type: "function";
      function: { name: string; arguments: string };
    }>;
  };
  messages: Message[];
  has_tool_calls: boolean;
}

// ---------------------------------------------------------------------------
// LLMClient — single-round completions with retry
// ---------------------------------------------------------------------------

export class LLMClient {
  private client: OpenAI;
  readonly model: string;
  private maxRetries: number;
  private timeout: number;
  private lastCallTime = 0;

  constructor(config?: LLMConfig) {
    const resolved = config ?? getLLMConfigFromEnv();
    this.model = resolved.model;
    this.maxRetries = resolved.maxRetries ?? 3;
    this.timeout = (resolved.timeout ?? 120) * 1000; // ms

    this.client = new OpenAI({
      apiKey: resolved.apiKey || "BLOCKED_NO_KEY",
      baseURL: resolved.baseURL,
      maxRetries: 0, // We handle retries ourselves
      timeout: this.timeout,
    });
  }

  /** Single-round LLM call, no tool execution. */
  async complete(
    messages: string | Message[],
    options: {
      model?: string;
      tools?: ChatCompletionTool[];
      temperature?: number;
    } = {}
  ): Promise<LLMResponse> {
    const msgs: Message[] =
      typeof messages === "string"
        ? [{ role: "user", content: messages }]
        : [...messages];

    const model = options.model ?? this.model;

    const params: Parameters<typeof this.client.chat.completions.create>[0] = {
      model,
      messages: msgs,
      temperature: options.temperature,
    };
    if (options.tools && options.tools.length > 0) {
      params.tools = options.tools;
      params.tool_choice = "auto";
    }

    const response = await this._callWithRetry(params);
    const choice = response.choices[0];
    if (!choice) throw new Error("LLM response has no choices");

    const responseMessage = choice.message;
    const assistantMsg: Message = {
      role: "assistant",
      content: responseMessage.content ?? "",
    };
    if (responseMessage.tool_calls) {
      (assistantMsg as Record<string, unknown>)["tool_calls"] = responseMessage.tool_calls.map((tc) => ({
        id: tc.id,
        type: "function",
        function: {
          name: tc.function.name,
          arguments: tc.function.arguments,
        },
      }));
    }

    const allMessages: Message[] = [...msgs, assistantMsg];

    return {
      message: {
        role: "assistant",
        content: responseMessage.content ?? "",
        tool_calls: responseMessage.tool_calls?.map((tc) => ({
          id: tc.id,
          type: "function" as const,
          function: { name: tc.function.name, arguments: tc.function.arguments },
        })),
      },
      messages: allMessages,
      has_tool_calls: !!responseMessage.tool_calls?.length,
    };
  }

  // -------------------------------------------------------------------------
  // Retry with exponential backoff
  // -------------------------------------------------------------------------

  private async _callWithRetry(
    params: Parameters<typeof this.client.chat.completions.create>[0]
  ): Promise<Awaited<ReturnType<typeof this.client.chat.completions.create>>> {
    let lastError: Error | undefined;

    for (let attempt = 0; attempt < this.maxRetries; attempt++) {
      try {
        return await this.client.chat.completions.create(params);
      } catch (e) {
        lastError = e as Error;
        const msg = String(e).toLowerCase();

        const isRateLimit = msg.includes("rate limit") || msg.includes("429");
        const isOverloaded =
          msg.includes("overloaded") ||
          msg.includes("500") ||
          msg.includes("503") ||
          msg.includes("service unavailable");
        const isConnection =
          msg.includes("connection") ||
          msg.includes("network") ||
          msg.includes("timeout");

        if (attempt < this.maxRetries - 1 && (isRateLimit || isOverloaded || isConnection)) {
          const delay = isRateLimit
            ? 60_000 + attempt * 30_000
            : isConnection
            ? Math.min(10_000 * 2 ** attempt, 60_000)
            : Math.min(5_000 * 2 ** attempt, 60_000);
          await sleep(delay);
          continue;
        }
        throw e;
      }
    }
    throw lastError ?? new Error("LLM call failed after retries");
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ---------------------------------------------------------------------------
// Multi-turn agent loop helper
// ---------------------------------------------------------------------------

export interface AgentLoopOptions {
  systemPrompt?: string;
  maxIterations?: number;
  stopSignal?: string;
  onMessage?: (msg: Message) => void;
}

/**
 * Run an agentic loop: LLM → parse output → check for stop signal.
 * No tool execution in this port (tools are handled by the MCP client).
 */
export async function runAgentLoop(
  llmClient: LLMClient,
  userMessage: string,
  options: AgentLoopOptions = {}
): Promise<{ finalContent: string; messages: Message[] }> {
  const {
    systemPrompt,
    maxIterations = 20,
    stopSignal,
    onMessage,
  } = options;

  const messages: Message[] = [];
  if (systemPrompt) {
    messages.push({ role: "system", content: systemPrompt });
  }
  messages.push({ role: "user", content: userMessage });

  let finalContent = "";

  for (let i = 0; i < maxIterations; i++) {
    const resp = await llmClient.complete(messages);
    const assistantMsg: Message = {
      role: "assistant",
      content: resp.message.content,
    };
    messages.push(assistantMsg);
    onMessage?.(assistantMsg);

    finalContent = resp.message.content;

    if (stopSignal && finalContent.includes(stopSignal)) {
      break;
    }
    if (i === maxIterations - 1) {
      break;
    }
  }

  return { finalContent, messages };
}
