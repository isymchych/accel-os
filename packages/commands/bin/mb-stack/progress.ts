import { Effect, Stdio, Stream } from "effect";

export function withProgress<A, E, R>(
  effect: Effect.Effect<A, E, R>,
  label: string,
  delayMs = 0,
): Effect.Effect<A, E, R | Stdio.Stdio> {
  return Effect.gen(function* () {
    const stdio = yield* Stdio.Stdio;
    const encoder = new TextEncoder();
    const write = (text: string): Effect.Effect<void> =>
      Stream.run(Stream.make(encoder.encode(text)), stdio.stderr({ endOnDone: false })).pipe(
        Effect.ignore,
      );
    const frames = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
    const clear = "\r\x1b[2K";
    let frame = 0;
    let drawn = false;
    yield* Effect.addFinalizer(() => (drawn ? write(clear) : Effect.void));
    const animate = Effect.sync(() => {
      const marker = frames[frame];
      frame = (frame + 1) % frames.length;
      drawn = true;
      return `${clear}${marker} ${label}`;
    }).pipe(Effect.flatMap(write), Effect.andThen(Effect.sleep("100 millis")), Effect.forever);
    yield* (delayMs > 0 ? Effect.sleep(delayMs).pipe(Effect.andThen(animate)) : animate).pipe(
      Effect.forkScoped,
    );
    return yield* effect;
  }).pipe(Effect.scoped);
}
