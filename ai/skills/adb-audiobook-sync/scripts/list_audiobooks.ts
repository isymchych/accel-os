import { Console, Effect } from "effect";
import { Argument, Command, Flag } from "effect/cli";

import { runMain } from "../../lib/cli.ts";
import { discoverAudiobookEntries } from "./audiobooks.ts";

const command = Command.make(
  "list_audiobooks.ts",
  {
    dir: Argument.String("dir").pipe(Argument.withDefault(process.cwd())),
    json: Flag.Boolean("json").pipe(
      Flag.withDescription("Print discovery results as JSON"),
      Flag.withDefault(false),
    ),
  },
  ({ dir, json }) =>
    Effect.gen(function* () {
      const entries = yield* discoverAudiobookEntries(dir);
      if (json) {
        const folders = entries.filter(({ kind }) => kind === "dir").map(({ name }) => name);
        const files = entries.filter(({ kind }) => kind === "file").map(({ name }) => name);
        yield* Console.log(JSON.stringify({ dir, folders, files }, null, 2));
      } else {
        for (const { name } of entries) yield* Console.log(name);
      }
    }),
).pipe(Command.withDescription("List direct child audiobook folders and audio files"));

if (import.meta.main) runMain(Command.run(command, { version: "unversioned" }));
