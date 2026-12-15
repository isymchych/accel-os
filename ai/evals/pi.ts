import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { join, basename } from "node:path";
import { createInterface } from "node:readline";
import { Duplex } from "node:stream";

import {
  cleanupSessionResources,
  type AssistantMessageEvent,
  type Context,
  type Usage,
} from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { Effect, Schema } from "effect";

import { readActiveProfileName } from "../pi/runtime/account-profiles.ts";
import { config, model, piArgs, thinking, transport } from "./sandbox.ts";

export type Respond = (
  context: Context,
  signal: AbortSignal,
  sessionId: string,
) => AsyncIterable<AssistantMessageEvent>;
interface Trace {
  answer: string;
  toolOutput: string[];
  tools: { toolName: string; args: unknown; toolCallId: string; isError?: boolean }[];
}

interface TrialEvidence {
  output: string;
  requests: number;
  tokens?: number;
  tokenUsage?: Pick<Usage, "input" | "output" | "cacheRead" | "cacheWrite">;
}

export const makeInference = Effect.gen(function* () {
  const name = yield* Effect.tryPromise(() => readActiveProfileName(config));
  if (!name || basename(name) !== name) {
    return yield* Effect.fail(new Error("Select an active Pi account first"));
  }
  const runtime = yield* Effect.acquireRelease(
    Effect.tryPromise(() =>
      ModelRuntime.create({
        authPath: join(config, "profiles", name, "auth.json"),
        modelsPath: null,
        refreshOnCreate: false,
      }),
    ),
    (resource) => Effect.promise(() => resource.settleCredentialWrites()),
  );
  const selected = runtime.getModel("openai-codex", model);
  if (!selected) return yield* Effect.fail(new Error("Configured Codex model is unavailable"));
  const respond: Respond = (context, signal, sessionId) =>
    runtime.streamSimple(selected, context, {
      signal,
      sessionId,
      maxRetries: 0,
      transport: parseTransport(transport),
      ...(thinking === "off" ? {} : { reasoning: parseReasoning(thinking) }),
    });
  return respond;
});

const parseReasoning = Schema.decodeUnknownSync(
  Schema.Literals(["minimal", "low", "medium", "high", "xhigh", "max"]),
);
const parseTransport = Schema.decodeUnknownSync(
  Schema.Literals(["auto", "sse", "websocket", "websocket-cached"]),
);
const decodeRequest = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      messages: Schema.Array(
        Schema.Struct({
          role: Schema.Literals(["system", "user", "assistant", "toolResult"]),
        }),
      ),
    }),
  ),
  { onExcessProperty: "ignore" },
);

// Only the host can make requests. The sandbox supplies transcript data, not model options.
const executeTrial = Effect.fnUntraced(function* (
  work: string,
  temp: string,
  prompt: string,
  respond: Respond,
  evidence: TrialEvidence,
) {
  const args = yield* Effect.tryPromise(() => piArgs(work, temp, prompt));
  const sessionId = yield* Effect.sync(randomUUID);
  const { child, closed } = yield* Effect.acquireRelease(
    Effect.try(() => {
      // FD 3 is a native bidirectional socket shared with Pi's provider adapter.
      const process = spawn("/usr/bin/bwrap", args, {
        env: {},
        stdio: ["ignore", "pipe", "pipe", "pipe"],
      });
      const done = once(process, "close").then(
        (): Error | undefined => undefined,
        (error: unknown) => new Error(String(error), { cause: error }),
      );
      return { child: process, closed: done };
    }),
    (resource) =>
      Effect.promise(async () => {
        resource.child.kill("SIGKILL");
        await resource.closed;
        cleanupSessionResources(sessionId);
      }),
  );
  return yield* Effect.tryPromise(async (interrupted) => {
    const channel = child.stdio[3];
    if (!child.stdout || !child.stderr || !(channel instanceof Duplex)) {
      await closed;
      throw new Error("Missing Pi channel");
    }
    const exited = new AbortController();
    child.once("exit", () => {
      exited.abort();
    });
    const signal = AbortSignal.any([interrupted, exited.signal]);
    let errors = "";
    child.stdout.setEncoding("utf8").on("data", (data: string) => {
      evidence.output += data;
      if (evidence.output.length > 16_000_000) child.kill("SIGKILL");
    });
    child.stderr.setEncoding("utf8").on("data", (data: string) => {
      errors = (errors + data).slice(-2000);
    });
    for await (const line of createInterface({ input: channel })) {
      if (evidence.requests >= 8) return { failure: "Trial exceeded eight inference requests" };
      if (line.length > 4_000_000) throw new Error("Trial transcript exceeded size limit");
      decodeRequest(line);
      // The pinned Pi SDK owns detailed transcript validation. Read only messages,
      // so sandbox-supplied options cannot reach the credentialed runtime.
      const request: unknown = JSON.parse(line);
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const { messages } = request as Context;
      let completed = false;
      evidence.requests += 1;
      for await (const event of respond({ messages }, signal, sessionId)) {
        if (event.type === "done") {
          const usage = event.message.usage;
          evidence.tokens = (evidence.tokens ?? 0) + usage.totalTokens;
          const totals = (evidence.tokenUsage ??= {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
          });
          totals.input += usage.input;
          totals.output += usage.output;
          totals.cacheRead += usage.cacheRead;
          totals.cacheWrite += usage.cacheWrite;
        }
        if (!channel.write(`${JSON.stringify(event)}\n`)) {
          await once(channel, "drain", { signal });
        }
        if (event.type === "done" || event.type === "error") {
          completed = true;
          break;
        }
      }
      if (!completed) throw new Error("Inference stream ended without a result");
    }
    const spawnError = await closed;
    if (spawnError) throw spawnError;
    const { exitCode: code, signalCode } = child;
    if (code !== 0 || errors)
      throw new Error(`Pi ${signalCode ?? code}: ${errors || "trial interrupted"}`);
    return parseTrace(evidence.output);
  });
}, Effect.scoped);

export const executePi = Effect.fnUntraced(function* (
  work: string,
  temp: string,
  prompt: string,
  respond: Respond,
) {
  const evidence: TrialEvidence = { output: "", requests: 0 };
  const result = yield* executeTrial(work, temp, prompt, respond, evidence).pipe(
    Effect.timeoutOrElse({
      duration: "2 minutes",
      orElse: () => Effect.succeed({ failure: "Trial exceeded two minutes" }),
    }),
  );
  const { output, ...metrics } = evidence;
  if (!("failure" in result)) return { ...result, ...metrics };

  // The child may have been killed in the middle of a JSONL record.
  const completeLines = output.slice(0, output.lastIndexOf("\n") + 1);
  return {
    ...result,
    ...metrics,
    tools: parseTrace(completeLines, true).tools,
  };
});

const event = Schema.Struct({ type: Schema.String });
const decode = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const assistant = Schema.Struct({
  model: Schema.Literal(model),
  thinkingLevel: Schema.Literal(thinking),
  content: Schema.Array(
    Schema.Struct({ type: Schema.String, text: Schema.optionalKey(Schema.String) }),
  ),
  stopReason: Schema.String,
  errorMessage: Schema.optionalKey(Schema.String),
});

function readAssistant(value: unknown): typeof assistant.Type | undefined {
  const { message } = Schema.decodeUnknownSync(Schema.Struct({ message: Schema.Unknown }))(value);
  if (
    Schema.decodeUnknownSync(Schema.Struct({ role: Schema.String }))(message).role !== "assistant"
  )
    return undefined;
  const response = Schema.decodeUnknownSync(assistant)(message);
  if (!["stop", "toolUse"].includes(response.stopReason))
    throw new Error(response.errorMessage ?? response.stopReason);
  return response;
}

export function parseTrace(output: string, partial = false): Trace {
  let answer = "";
  let settled = false;
  const tools: Trace["tools"] = [];
  const toolOutput: string[] = [];
  for (const line of output.split("\n")) {
    if (!line) continue;
    const value = decode(line);
    switch (Schema.decodeUnknownSync(event)(value).type) {
      case "tool_execution_start": {
        const call = Schema.decodeUnknownSync(
          Schema.Struct({
            toolName: Schema.String,
            args: Schema.Unknown,
            toolCallId: Schema.String,
          }),
        )(value);
        tools.push({ ...call });
        break;
      }
      case "tool_execution_end": {
        const end = Schema.decodeUnknownSync(
          Schema.Struct({
            toolCallId: Schema.String,
            isError: Schema.Boolean,
            result: Schema.optionalKey(
              Schema.Struct({
                content: Schema.Array(Schema.Struct({ text: Schema.optionalKey(Schema.String) })),
              }),
            ),
          }),
        )(value);
        const call = tools.find((t) => t.toolCallId === end.toolCallId);
        if (call) call.isError = end.isError;
        if (!partial && !end.isError && end.result) {
          toolOutput.push(end.result.content.map((part) => part.text).join("\n"));
        }
        break;
      }
      case "message_end": {
        if (partial) break;
        const m = readAssistant(value);
        if (!m) break;
        answer =
          m.stopReason === "stop"
            ? m.content
                .filter((c) => c.type === "text")
                .map((c) => c.text)
                .join("\n")
            : "";
        break;
      }
      case "agent_settled":
        settled = !Schema.decodeUnknownSync(Schema.Struct({ aborted: Schema.Boolean }))(value)
          .aborted;
        break;
      default:
        break;
    }
  }
  if (!partial && (!settled || !answer.trim())) throw new Error("Missing completed Pi response");
  return { answer, tools, toolOutput };
}
