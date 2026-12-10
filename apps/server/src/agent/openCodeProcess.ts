import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { createOpencodeClient, type Config } from "@opencode-ai/sdk/v2";
import { agentEnv } from "../processEnv.js";
import { AgentRuntimeRequestError, safeRequestTarget } from "./agentRunFailure.js";

export const OPEN_CODE_PROVIDER_ID = "simplercp-deepseek";
export const openCodeProviderId = (provider: "minimax" | "deepseek" = "deepseek") => `simplercp-${provider}`;
const OPEN_CODE_VERSION = "1.18.31";

interface OpenCodeProcessOptions {
  provider?: "minimax" | "deepseek";
  port: number;
  apiKey?: string;
  baseUrl: string;
  model: string;
  guardMode?: "full" | "human-only" | "native" | "off";
  mcp?: { url: string | (() => string); token: string };
  editPermission?: "allow" | "ask";
}

interface RunningOpenCodeProcess {
  url: string;
  version: string;
}

export function createOpenCodeProcess(options: OpenCodeProcessOptions) {
  let child: ReturnType<typeof spawn> | undefined;
  let running: RunningOpenCodeProcess | undefined;
  let startup: Promise<RunningOpenCodeProcess> | undefined;

  async function start() {
    if (running) return running;
    startup ??= launch();
    return startup;
  }

  async function launch(): Promise<RunningOpenCodeProcess> {
    const executable = resolveOpenCodeExecutable();
    const nextChild = spawn(
      executable,
      ["serve", "--hostname=127.0.0.1", `--port=${options.port}`],
      {
        env: {
          ...agentEnv(process.env, options.provider),
          [options.provider === "minimax" ? "MINIMAX_API_KEY" : "DEEPSEEK_API_KEY"]: options.apiKey ?? "",
          OPENCODE_ENABLE_QUESTION_TOOL: "true",
          OPENCODE_CONFIG_CONTENT: JSON.stringify(openCodeConfig(options))
        },
        stdio: ["ignore", "pipe", "pipe"]
      }
    );
    child = nextChild;

    try {
      const url = await waitForServerUrl(nextChild, 15_000);
      const client = createOpencodeClient({ baseUrl: url, fetch: async (request) => {
        try { return await fetch(request); }
        catch (error) {
          throw new AgentRuntimeRequestError({ source: "local-runtime", phase: "creating-session", target: safeRequestTarget(request instanceof Request ? request.url : String(request)), message: error instanceof Error ? error.message : String(error) }, error);
        }
      } });
      const health = await client.global.health({ throwOnError: true }).catch((error: unknown) => {
        if (error instanceof AgentRuntimeRequestError) throw error;
        throw new AgentRuntimeRequestError({ source: "local-runtime", phase: "creating-session", target: new URL("/global/health", url).toString(), message: error instanceof Error ? error.message : String(error) }, error);
      });
      if (!health.data.healthy) {
        throw new Error("OpenCode health check failed");
      }
      if (health.data.version !== OPEN_CODE_VERSION) {
        throw new Error(
          `OpenCode version ${OPEN_CODE_VERSION} is required, received ${health.data.version}`
        );
      }

      running = { url, version: health.data.version };
      nextChild.once("exit", () => {
        if (child !== nextChild) return;
        child = undefined;
        running = undefined;
        startup = undefined;
      });
      return running;
    } catch (error) {
      await stopChild(nextChild);
      if (child === nextChild) child = undefined;
      running = undefined;
      startup = undefined;
      throw error;
    }
  }

  return {
    start,
    async dispose() {
      const current = child;
      child = undefined;
      running = undefined;
      startup = undefined;
      if (current) await stopChild(current);
    }
  };
}

function resolveOpenCodeExecutable() {
  const require = createRequire(import.meta.url);
  const packagePath = require.resolve("opencode-ai/package.json");
  return path.join(path.dirname(packagePath), "bin", "opencode.exe");
}

export function openCodeConfig(options: OpenCodeProcessOptions): Config {
  const guardMode = options.guardMode ?? process.env.SIMPLERCP_GUARD_MODE ?? "off";
  const guarded = guardMode !== "off";
  // Native mode keeps OpenCode's own default rules; its asks go to the Agent's initiator only.
  const permission: Exclude<NonNullable<Config["permission"]>, string> = guardMode === "native" ? {
    task: "deny"
  } : {
    ...(guardMode === "full" ? { read: "ask", grep: "ask", glob: "ask", list: "ask" } : {}),
    edit: guarded ? "ask" : "allow",
    bash: guarded ? "ask" : "allow",
    webfetch: guarded ? "ask" : "allow",
    websearch: guarded ? "ask" : "allow",
    task: guarded ? "deny" : "allow",
    doom_loop: "allow",
    external_directory: "deny"
  };
  const providerId = openCodeProviderId(options.provider);
  const minimax = options.provider === "minimax";
  return {
    autoupdate: false,
    share: "disabled",
    enabled_providers: [providerId],
    model: `${providerId}/${options.model}`,
    small_model: `${providerId}/${options.model}`,
    ...(options.mcp ? { mcp: { knowledge: { type: "remote", url: typeof options.mcp.url === "function" ? options.mcp.url() : options.mcp.url, headers: { Authorization: `Bearer ${options.mcp.token}` }, oauth: false, enabled: true } } } : {}),
    provider: {
      [providerId]: {
        npm: "@ai-sdk/openai-compatible",
        name: minimax ? "MiniMax" : "DeepSeek",
        options: {
          apiKey: minimax ? "{env:MINIMAX_API_KEY}" : "{env:DEEPSEEK_API_KEY}",
          baseURL: options.baseUrl
        },
        models: {
          [options.model]: {
            name: options.model,
            tool_call: true,
            ...(options.provider === "minimax" ? {
              reasoning: true,
              interleaved: { field: "reasoning_content" },
              options: { reasoning_split: true }
            } : {})
          }
        }
      }
    },
    permission: {
      ...permission,
      ...(options.editPermission === "ask" ? { edit: "ask" } : {}),
      ...(options.mcp ? { knowledge_knowledge_search: "allow", knowledge_knowledge_get: "allow", knowledge_knowledge_propose: "allow" } : {})
    }
  };
}

function waitForServerUrl(
  child: ReturnType<typeof spawn>,
  timeoutMs: number
): Promise<string> {
  return new Promise((resolve, reject) => {
    let output = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      void stopChild(child);
      reject(new Error("OpenCode did not start within 15 seconds"));
    }, timeoutMs);

    child.stdout?.on("data", (chunk: Buffer) => {
      if (settled) return;
      output += chunk.toString();
      for (const line of output.split("\n")) {
        if (!line.startsWith("opencode server listening")) continue;
        const match = line.match(/on\s+(https?:\/\/[^\s]+)/);
        if (!match?.[1]) continue;
        settled = true;
        clearTimeout(timer);
        resolve(match[1]);
        return;
      }
    });
    child.once("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`OpenCode could not start: ${error.message}`));
    });
    child.once("exit", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`OpenCode exited during startup with code ${code}`));
    });
  });
}

async function stopChild(child: ReturnType<typeof spawn>) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill("SIGTERM");
  const exited = await waitForExit(child, 3_000);
  if (exited) return;
  child.kill("SIGKILL");
  await waitForExit(child, 3_000);
}

function waitForExit(child: ReturnType<typeof spawn>, timeoutMs: number) {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve(true);
  }
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      child.off("exit", onExit);
      resolve(false);
    }, timeoutMs);
    function onExit() {
      clearTimeout(timer);
      resolve(true);
    }
    child.once("exit", onExit);
  });
}
