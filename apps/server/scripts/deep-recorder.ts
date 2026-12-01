// C3b-diag：把一次深判请求与响应整理成可保存的记录。只读，不改变请求或响应。
export interface DeepCallRecord {
  at: number;
  status: number;
  latencyMs: number;
  request: {
    model: string;
    maxTokens: number | null;
    thinking: string | null;
    temperature: number | null;
    jsonMode: boolean;
    systemLength: number;
    inputBytes: number;
    input: unknown;
    messages: unknown;
  };
  response: {
    finishReason: string | null;
    promptTokens: number | null;
    completionTokens: number | null;
    reasoningTokens: number | null;
    reasoningLength: number;
    contentLength: number;
    contentParses: boolean;
    content: string | null;
    error: string | null;
  };
}

const redact = (value: unknown, secrets: string[]): unknown => {
  if (typeof value === "string") return secrets.reduce((text, secret) => (secret ? text.split(secret).join("[redacted]") : text), value);
  if (Array.isArray(value)) return value.map((item) => redact(item, secrets));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, redact(item, secrets)]));
  return value;
};

export function describeDeepCall(options: { at: number; status: number; latencyMs: number; body: unknown; raw: unknown; secrets: string[] }): DeepCallRecord {
  const body = (options.body && typeof options.body === "object" ? options.body : {}) as Record<string, unknown>;
  const messages = Array.isArray(body.messages) ? body.messages as Array<Record<string, unknown>> : [];
  const system = typeof messages[0]?.content === "string" ? messages[0].content as string : "";
  const user = typeof messages[1]?.content === "string" ? messages[1].content as string : "";
  let input: unknown = null;
  try { input = user ? JSON.parse(user) : null; } catch { input = null; }
  const raw = (options.raw && typeof options.raw === "object" ? options.raw : {}) as Record<string, unknown>;
  const choices = Array.isArray(raw.choices) ? raw.choices as Array<Record<string, unknown>> : [];
  const choice = choices[0] ?? {};
  const message = (choice.message && typeof choice.message === "object" ? choice.message : {}) as Record<string, unknown>;
  const usage = (raw.usage && typeof raw.usage === "object" ? raw.usage : {}) as Record<string, unknown>;
  const content = typeof message.content === "string" ? message.content : null;
  const reasoning = typeof message.reasoning_content === "string" ? message.reasoning_content : "";
  const thinkBlocks = content ? [...content.matchAll(/<think[\s\S]*?<\/think>/g)].map((match) => match[0]).join("") : "";
  let contentParses = false;
  if (content) {
    try { JSON.parse(content); contentParses = true; } catch { contentParses = false; }
  }
  const number = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : null;
  return {
    at: options.at,
    status: options.status,
    latencyMs: options.latencyMs,
    request: {
      model: typeof body.model === "string" ? body.model : "",
      maxTokens: number(body.max_tokens),
      thinking: body.thinking && typeof body.thinking === "object" ? String((body.thinking as Record<string, unknown>).type ?? "") : null,
      temperature: number(body.temperature),
      jsonMode: Boolean(body.response_format),
      systemLength: system.length,
      inputBytes: Buffer.byteLength(user),
      input: redact(input, options.secrets),
      messages: redact(messages, options.secrets)
    },
    response: {
      finishReason: typeof choice.finish_reason === "string" ? choice.finish_reason : null,
      promptTokens: number(usage.prompt_tokens),
      completionTokens: number(usage.completion_tokens),
      reasoningTokens: number(usage.reasoning_tokens ?? (usage.completion_tokens_details as Record<string, unknown> | undefined)?.reasoning_tokens),
      reasoningLength: reasoning.length + thinkBlocks.length,
      contentLength: content ? content.length : 0,
      contentParses,
      // 推理文本只保留长度；正文只保留前 2000 字符，便于核对决定。
      content: content ? content.slice(0, 2000) : null,
      error: typeof raw.error === "string" ? raw.error : null
    }
  };
}
