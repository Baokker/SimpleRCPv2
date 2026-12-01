import { describe, expect, it } from "vitest";
import { describeDeepCall } from "../../scripts/deep-recorder.ts";

const body = {
  model: "MiniMax-M3",
  temperature: 0,
  max_tokens: 4096,
  thinking: { type: "adaptive" },
  response_format: { type: "json_object" },
  messages: [
    { role: "system", content: "系统提示" },
    { role: "user", content: JSON.stringify({ promptVersion: "pair-v1", secret: "sk-should-not-appear", symbols: ["a#b"] }) }
  ]
};

describe("deep call recorder", () => {
  it("只记录推理长度，不保存推理全文", () => {
    const record = describeDeepCall({
      at: 1, status: 200, latencyMs: 10, body,
      raw: { choices: [{ finish_reason: "length", message: { content: '{"decision":"lock"}', reasoning_content: "很长的推理文本" } }], usage: { prompt_tokens: 100, completion_tokens: 4096, reasoning_tokens: 3800 } },
      secrets: []
    });
    expect(record.response.reasoningLength).toBe("很长的推理文本".length);
    expect(JSON.stringify(record)).not.toContain("很长的推理文本");
    expect(record.response.finishReason).toBe("length");
    expect(record.response.completionTokens).toBe(4096);
    expect(record.response.reasoningTokens).toBe(3800);
  });

  it("脱敏后才保存请求内容", () => {
    const record = describeDeepCall({
      at: 1, status: 200, latencyMs: 10, body,
      raw: { choices: [{ finish_reason: "stop", message: { content: "{}" } }], usage: {} },
      secrets: ["sk-should-not-appear"]
    });
    expect(JSON.stringify(record)).not.toContain("sk-should-not-appear");
    expect(JSON.stringify(record)).toContain("[redacted]");
  });

  it("记录输入字节数、检查点无关字段与解析结果", () => {
    const record = describeDeepCall({
      at: 1, status: 200, latencyMs: 10, body,
      raw: { choices: [{ finish_reason: "stop", message: { content: '{"decision":"allow"}' } }], usage: { prompt_tokens: 12, completion_tokens: 3 } },
      secrets: []
    });
    expect(record.request.maxTokens).toBe(4096);
    expect(record.request.thinking).toBe("adaptive");
    expect(record.request.jsonMode).toBe(true);
    expect(record.request.inputBytes).toBeGreaterThan(0);
    expect(record.response.contentParses).toBe(true);
    expect(record.response.promptTokens).toBe(12);
  });
});
