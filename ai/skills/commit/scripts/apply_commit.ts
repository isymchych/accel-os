import { Channel, Console, Effect, Option, Stdio, Stream } from "effect";
import { Argument, CliError, Command, Flag } from "effect/cli";

import { CliFailure, runMain, withUsageDiagnostic } from "../../lib/cli.ts";
import { runGit } from "../../lib/git_command.ts";
import { classifyGitFailure, formatGitError, renderGitError } from "../../lib/git_error.ts";

const BODY_LINE_MAX = 99;

type CommitMode = "create" | "amend";

type ApplyOptions = {
  mode: CommitMode;
  noVerify: boolean;
  allowSubjectOnly: boolean;
  verbatim: boolean;
  expectedHead: string | undefined;
  allowPublished: boolean;
};

function normalizeMessage(message: string): string {
  const lines = message.trim().split(/\r?\n/u);
  const subject = lines[0]?.trim() ?? "";

  const bodySource = lines[1]?.trim() === "" ? lines.slice(2) : lines.slice(1);
  const bodyLines: string[] = [];
  for (const line of bodySource) bodyLines.push(...wrapLine(line.trimEnd()));
  while (bodyLines.length > 0 && bodyLines[bodyLines.length - 1] === "") bodyLines.pop();

  if (bodyLines.length === 0) return `${subject}\n`;
  return `${[subject, "", ...bodyLines].join("\n")}\n`;
}

function wrapLine(line: string): string[] {
  if (line === "") return [""];
  if (line.startsWith("- ")) {
    const marker = "- ";
    const wrapped = wrapText(line.slice(marker.length).trim(), BODY_LINE_MAX - marker.length);
    if (wrapped.length === 0) return ["-"];
    return [`${marker}${wrapped[0]}`, ...wrapped.slice(1).map((part) => `  ${part}`)];
  }

  const leadingSpaces = line.length - line.trimStart().length;
  const indent = " ".repeat(leadingSpaces);
  const wrapped = wrapText(line.trim(), BODY_LINE_MAX - leadingSpaces);
  if (wrapped.length === 0) return [indent];
  return wrapped.map((part) => `${indent}${part}`);
}

function wrapText(text: string, width: number): string[] {
  if (text === "") return [];
  if (width < 1) return [text];

  const words = text.split(/\s+/u).filter(Boolean);
  const lines: string[] = [];
  let current = "";

  for (const word of words) {
    if (current === "") {
      if (word.length <= width) {
        current = word;
      } else {
        lines.push(...splitLongToken(word, width));
      }
      continue;
    }
    if (current.length + 1 + word.length <= width) {
      current = `${current} ${word}`;
      continue;
    }

    lines.push(current);
    if (word.length <= width) {
      current = word;
    } else {
      const pieces = splitLongToken(word, width);
      lines.push(...pieces.slice(0, -1));
      current = pieces.at(-1) ?? "";
    }
  }

  if (current !== "") lines.push(current);
  return lines;
}

function splitLongToken(token: string, width: number): string[] {
  const chunks: string[] = [];
  for (let index = 0; index < token.length; index += width) {
    chunks.push(token.slice(index, index + width));
  }
  return chunks;
}

function messageFailure(message: string): CliFailure {
  return new CliFailure(2, renderGitError(formatGitError("ERR_MESSAGE_INVALID", message, "")));
}

const requireGit = Effect.fnUntraced(function* (args: string[], context: string) {
  const result = yield* runGit(args);
  if (result.success) return result.stdout;
  return yield* Effect.fail(
    new CliFailure(
      4,
      `ERR_INTERNAL\n${context}: ${result.stderr || result.stdout || `git exited with status ${result.code}`}`,
    ),
  );
});

const verifyAmendSafety = Effect.fnUntraced(function* (options: ApplyOptions) {
  const head = (yield* requireGit(["rev-parse", "HEAD"], "cannot read HEAD")).trim();
  if (head !== options.expectedHead) {
    yield* Effect.fail(
      new CliFailure(
        67,
        renderGitError(
          formatGitError("ERR_HEAD_CHANGED", "HEAD changed since amend confirmation", ""),
        ),
      ),
    );
  }

  const refs = yield* requireGit(
    ["for-each-ref", "--format=%(refname:short)", `--contains=${head}`, "refs/remotes"],
    "cannot check HEAD publication",
  );
  if (refs.split(/\r?\n/u).some(Boolean) && !options.allowPublished) {
    yield* Effect.fail(
      new CliFailure(
        68,
        renderGitError(
          formatGitError(
            "ERR_PUBLISHED_COMMIT",
            "refusing to amend a published commit without --allow-published",
            refs,
          ),
        ),
      ),
    );
  }
});

function buildArgs(options: ApplyOptions): string[] {
  const args = ["commit"];
  if (options.mode === "amend") args.push("--amend", "--only");
  if (options.noVerify) args.push("--no-verify");
  args.push("--cleanup=verbatim", "-F", "-");
  return args;
}

const applyCommit = Effect.fnUntraced(function* (options: ApplyOptions) {
  const stdio = yield* Stdio.Stdio;
  const rawMessage = yield* stdio.stdin.pipe(
    Stream.pipeThroughChannel(Channel.decodeText("utf-8", { ignoreBOM: true })),
    Stream.mkString,
  );
  if (!rawMessage.trim()) yield* Effect.fail(messageFailure("empty commit message"));
  const message = options.verbatim ? rawMessage : normalizeMessage(rawMessage);
  const [subject = "", ...bodyLines] = message.split(/\r?\n/u);
  if (!subject.trim()) yield* Effect.fail(messageFailure("empty commit subject"));
  if (!options.allowSubjectOnly && !bodyLines.some((line) => line.trim())) {
    yield* Effect.fail(
      messageFailure("subject-only commit message requires explicit --allow-subject-only override"),
    );
  }

  if (options.mode === "amend") yield* verifyAmendSafety(options);

  const result = yield* runGit(buildArgs(options), { stdin: message });
  if (!result.success) {
    yield* Effect.fail(
      new CliFailure(3, renderGitError(classifyGitFailure(result.stdout, result.stderr))),
    );
  }

  const head = yield* requireGit(["rev-parse", "HEAD"], "cannot read resulting HEAD");
  yield* Console.log(`OK ${head.trim()}`);
});

const command = Command.make(
  "apply_commit.ts",
  {
    mode: Argument.Literals("mode", ["create", "amend"]),
    expectedHead: Flag.String("expected-head").pipe(Flag.optional),
    allowPublished: Flag.Boolean("allow-published").pipe(
      Flag.withoutNegation,
      Flag.withDefault(false),
    ),
    allowSubjectOnly: Flag.Boolean("allow-subject-only").pipe(
      Flag.withoutNegation,
      Flag.withDefault(false),
    ),
    noVerify: Flag.Boolean("no-verify").pipe(Flag.withoutNegation, Flag.withDefault(false)),
    verbatim: Flag.Boolean("verbatim").pipe(Flag.withoutNegation, Flag.withDefault(false)),
  },
  ({ expectedHead, ...flags }) =>
    applyCommit({ ...flags, expectedHead: Option.getOrUndefined(expectedHead) }).pipe(
      Effect.mapError((error) =>
        error instanceof CliFailure
          ? error
          : new CliFailure(4, `ERR_INTERNAL\n${error.message}`, { cause: error }),
      ),
    ),
).pipe(
  Command.withDescription("Create a commit or amend only its message using stdin"),
  Command.validate(({ mode, expectedHead, allowPublished }) => {
    let message: string;
    if (mode === "create" && allowPublished) message = "unknown argument: --allow-published";
    else if (mode === "create" && Option.isSome(expectedHead))
      message = "unknown argument: --expected-head";
    else if (mode === "amend" && Option.isNone(expectedHead))
      message = "amend requires --expected-head <sha>";
    else if (mode === "amend" && Option.contains(expectedHead, ""))
      message = "--expected-head requires a commit SHA";
    else return Effect.void;
    return Effect.fail(new CliError.ValidationError({ message }));
  }),
);

if (import.meta.main) {
  runMain(Command.run(command, { version: "unversioned" }).pipe(withUsageDiagnostic), 2);
}
