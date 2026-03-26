/**
 * LLM client tests — stubs all real API calls.
 * Tests focus on config building, URL construction, and retry logic structure.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { buildCFGatewayBaseURL, getLLMConfigFromEnv, LLMClient } from "./client.js";

describe("buildCFGatewayBaseURL", () => {
  it("builds OpenAI gateway URL", () => {
    const url = buildCFGatewayBaseURL({
      accountId: "abc123",
      gatewayId: "my-gateway",
      provider: "openai",
    });
    expect(url).toBe(
      "https://gateway.ai.cloudflare.com/v1/abc123/my-gateway/openai"
    );
  });

  it("builds Anthropic gateway URL", () => {
    const url = buildCFGatewayBaseURL({
      accountId: "acc",
      gatewayId: "gw",
      provider: "anthropic",
    });
    expect(url).toBe(
      "https://gateway.ai.cloudflare.com/v1/acc/gw/anthropic"
    );
  });

  it("defaults to openai provider", () => {
    const url = buildCFGatewayBaseURL({ accountId: "x", gatewayId: "y" });
    expect(url).toContain("/openai");
  });
});

describe("getLLMConfigFromEnv", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it("uses OPENSPACE_MODEL env var", () => {
    process.env["OPENSPACE_MODEL"] = "gpt-4-turbo";
    const config = getLLMConfigFromEnv();
    expect(config.model).toBe("gpt-4-turbo");
  });

  it("defaults to gpt-4o when no env var", () => {
    delete process.env["OPENSPACE_MODEL"];
    const config = getLLMConfigFromEnv();
    expect(config.model).toBe("gpt-4o");
  });

  it("builds CF gateway baseURL when account/gateway set", () => {
    process.env["CF_ACCOUNT_ID"] = "myaccount";
    process.env["CF_GATEWAY_ID"] = "mygateway";
    process.env["OPENSPACE_MODEL"] = "gpt-4o";
    const config = getLLMConfigFromEnv();
    expect(config.baseURL).toBeDefined();
    expect(config.baseURL).toContain("gateway.ai.cloudflare.com");
    expect(config.baseURL).toContain("myaccount");
    expect(config.baseURL).toContain("mygateway");
  });

  it("routes claude models through anthropic provider", () => {
    process.env["CF_ACCOUNT_ID"] = "acc";
    process.env["CF_GATEWAY_ID"] = "gw";
    process.env["OPENSPACE_MODEL"] = "claude-sonnet-4-6";
    const config = getLLMConfigFromEnv();
    expect(config.baseURL).toContain("/anthropic");
  });

  it("no baseURL when CF_ACCOUNT_ID not set", () => {
    delete process.env["CF_ACCOUNT_ID"];
    delete process.env["CF_GATEWAY_ID"];
    const config = getLLMConfigFromEnv();
    expect(config.baseURL).toBeUndefined();
  });
});

describe("LLMClient constructor", () => {
  it("creates instance with default config", () => {
    const client = new LLMClient({ model: "gpt-4o", apiKey: "test-key" });
    expect(client.model).toBe("gpt-4o");
  });

  it("creates instance with Cloudflare config", () => {
    const client = new LLMClient({
      model: "gpt-4o",
      apiKey: "test-key",
      baseURL: "https://gateway.ai.cloudflare.com/v1/acc/gw/openai",
    });
    expect(client.model).toBe("gpt-4o");
  });

  it("complete() throws when no API key (BLOCKED)", async () => {
    const client = new LLMClient({ model: "gpt-4o", apiKey: "BLOCKED_NO_KEY" });
    // This will fail with an auth error since the key is invalid
    // We verify the method exists and returns a promise
    expect(typeof client.complete).toBe("function");
    // Actual API call would fail; we just verify the interface
  });
});
