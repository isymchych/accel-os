/** Evaluation-only Pi provider adapter. It exchanges model events with the host on FD 3. */
import { Socket } from "node:net";
import { createInterface } from "node:readline";

import {
  createAssistantMessageEventStream,
  type AssistantMessageEvent,
  type AssistantMessageEventStream,
} from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function inference(pi: ExtensionAPI): void {
  const channel = new Socket({ fd: 3 });
  const lines = createInterface({ input: channel })[Symbol.asyncIterator]();
  channel.unref();
  let active = false;
  pi.registerProvider("openai-codex", {
    api: "openai-codex-responses",
    apiKey: "eval-bridge",
    streamSimple(model, context): AssistantMessageEventStream {
      const stream = createAssistantMessageEventStream();
      if (active) throw new Error("Concurrent inference is disabled in evaluations");
      active = true;
      channel.ref();
      const receive = async (): Promise<void> => {
        try {
          channel.write(`${JSON.stringify(context)}\n`);
          for (;;) {
            const line = await lines.next();
            if (line.done) throw new Error("Inference bridge disconnected");
            // Only the host Pi runtime writes events to this end of the channel.
            const value: unknown = JSON.parse(line.value);
            // oxlint-disable-next-line typescript/no-unsafe-type-assertion
            const event = value as AssistantMessageEvent;
            stream.push(event);
            if (event.type === "done" || event.type === "error") break;
          }
        } catch (error) {
          stream.push({
            type: "error",
            reason: "error",
            error: {
              role: "assistant",
              model: model.id,
              provider: model.provider,
              api: model.api,
              content: [],
              usage: {
                input: 0,
                output: 0,
                cacheRead: 0,
                cacheWrite: 0,
                totalTokens: 0,
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
              },
              stopReason: "error",
              errorMessage: String(error),
              timestamp: Date.now(),
            },
          });
        } finally {
          active = false;
          channel.unref();
        }
      };
      void receive();
      return stream;
    },
  });
}
