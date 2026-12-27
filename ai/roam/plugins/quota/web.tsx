/**
 * Page facet of the quota plugin: a ring in the foot of the coding app's rail showing how much of
 * the OpenAI Codex allowance is used, with a popover comparing usage against the time elapsed in
 * each window. Shown to the Pi's owner.
 *
 * Roam has no place registry for the rail's foot, and replacing `RailFootView` would mean drawing
 * the whole foot again from private pieces. So the plugin contributes an empty rail section and
 * portals its button into the built-in foot, found by its `data-coding-rail-foot` attribute; if
 * that is not found, the button draws in the section itself.
 */
import { IconButton, Tooltip } from "@earendil-works/elanor-react";
import {
  BACKGROUND_CONTEXT,
  defineFacet,
  Translations,
  withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import {
  Popover,
  RefreshIcon,
  useHeld,
  useMe,
  useMessages,
  usePopup,
} from "@earendil-works/pi-roam/v1/web";
import { CodingRailSections } from "@earendil-works/pi-roam/v1/web/coding";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { Quota, type QuotaReading } from "./contract.ts";
import { messages } from "./messages.ts";
import { quotaPlugin } from "./plugin.ts";
import {
  elapsedPercent,
  formatDuration,
  isExhausted,
  leftPercent,
  type QuotaWindow,
  summaryWindow,
  windowName,
} from "./windows.ts";

import styles from "./quota.module.css";

type Semantic = "neutral" | "negative";

const NOTHING = [] as const;
/** After Places (50): the last group of the rail. */
const RAIL_ORDER = 90;
const POLL_INTERVAL_MS = 60_000;
const CLOCK_INTERVAL_MS = 30_000;
const LOAD_TIMEOUT_MS = 20_000;
const MS_PER_SECOND = 1000;
const FULL = 100;
const RAIL_FOOT = "[data-coding-rail-foot]";
/** The ring: its box, its radius and its stroke, in the icon's own units. */
const RING_BOX = 20;
const RING_RADIUS = 7.5;
const RING_LENGTH = 2 * Math.PI * RING_RADIUS;

export default defineFacet((_host, self) => {
  self.contribute(Translations, messages.translations);
  self.contribute(CodingRailSections, [
    { component: QuotaFigure, order: RAIL_ORDER, part: quotaPlugin.id("figure"), slot: "body" },
  ]);
});

interface QuotaState {
  readonly reading: QuotaReading | undefined;
  readonly pending: boolean;
  readonly now: number;
  readonly refresh: () => void;
}

/** The owner's reading, checked again every minute while the page shows. */
function useQuota(enabled: boolean): QuotaState {
  const hold = useHeld(Quota, enabled ? {} : undefined, NOTHING);
  const client = hold.kind === "ready" ? hold.held.plain : undefined;
  const [reading, setReading] = useState<QuotaReading>();
  const [pending, setPending] = useState(false);
  const [now, setNow] = useState(Date.now);
  const inflight = useRef<AbortController | null>(null);

  const load = useCallback(
    (refresh: boolean) => {
      if (client === undefined || inflight.current !== null) {
        return;
      }
      const controller = new AbortController();
      const timeout = setTimeout(() => {
        controller.abort();
      }, LOAD_TIMEOUT_MS);
      inflight.current = controller;
      setPending(true);
      client
        .read(
          refresh ? { refresh: true } : {},
          withAbortSignal(controller.signal, BACKGROUND_CONTEXT),
        )
        .then(
          (next) => {
            if (!controller.signal.aborted) {
              setReading(next);
              setNow(Date.now());
            }
          },
          () => {
            // The last reading stays; the next tick asks again.
          },
        )
        .finally(() => {
          clearTimeout(timeout);
          if (inflight.current === controller) {
            inflight.current = null;
            setPending(false);
          }
        });
    },
    [client],
  );

  useEffect(() => {
    if (client === undefined) {
      return undefined;
    }
    const { document } = globalThis;
    const visible = (): boolean => document.visibilityState !== "hidden";
    load(false);
    const poll = setInterval(() => {
      if (visible()) {
        load(false);
      }
    }, POLL_INTERVAL_MS);
    const clock = setInterval(() => {
      if (visible()) {
        setNow(Date.now());
      }
    }, CLOCK_INTERVAL_MS);
    const onVisible = (): void => {
      if (visible()) {
        setNow(Date.now());
        load(false);
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return (): void => {
      clearInterval(poll);
      clearInterval(clock);
      document.removeEventListener("visibilitychange", onVisible);
      inflight.current?.abort();
      inflight.current = null;
    };
  }, [client, load]);

  const refresh = useCallback(() => {
    load(true);
  }, [load]);
  return { now, pending, reading, refresh };
}

/** The rail foot nearest to `node`: the one of the rail it is in (the sidebar's or the drawer's). */
function footNear(node: Element): Element | null {
  for (let parent = node.parentElement; parent !== null; parent = parent.parentElement) {
    const foot = parent.querySelector(RAIL_FOOT);
    if (foot !== null) {
      return foot;
    }
  }
  return null;
}

/** Draws `children` at the end of the rail's foot; in place while no foot is found. */
function InRailFoot({ children }: { readonly children: ReactNode }): ReactNode {
  const anchor = useRef<HTMLSpanElement>(null);
  // Undefined: not looked for yet. Null: looked for, not there.
  const [foot, setFoot] = useState<Element | null>();
  useEffect(() => {
    if (anchor.current !== null && foot?.isConnected !== true) {
      const found = footNear(anchor.current);
      if (found !== (foot ?? null) || foot === undefined) {
        setFoot(found);
      }
    }
  });
  let placed: ReactNode = null;
  if (foot === null) {
    placed = children;
  } else if (foot !== undefined) {
    placed = createPortal(children, foot);
  }
  return (
    <>
      <span hidden ref={anchor} />
      {placed}
    </>
  );
}

/** The share used as a ring, the way a meter fills: empty at none, closed at all of it. */
function Ring({ used }: { readonly used: number }): ReactNode {
  const share = Math.max(0, Math.min(FULL, used)) / FULL;
  return (
    <svg aria-hidden="true" className={styles.ring} viewBox={`0 0 ${RING_BOX} ${RING_BOX}`}>
      <circle className={styles.ringTrack} cx={RING_BOX / 2} cy={RING_BOX / 2} r={RING_RADIUS} />
      {share > 0 ? (
        <circle
          className={styles.ringUsed}
          cx={RING_BOX / 2}
          cy={RING_BOX / 2}
          r={RING_RADIUS}
          strokeDasharray={`${share * RING_LENGTH} ${RING_LENGTH}`}
        />
      ) : null}
    </svg>
  );
}

/** The rail's quota figure; nothing for anyone but the owner, or without a Codex sign-in. */
function QuotaFigure(): ReactNode {
  const { t } = useMessages(messages);
  const me = useMe();
  const owner = me?.kind === "person" && me.owner;
  const { now, pending, reading, refresh } = useQuota(owner);
  const popup = usePopup();

  if (!owner || reading === undefined || reading.state === "signed-out") {
    return null;
  }

  const window = summaryWindow(reading.windows, now);
  const semantic: Semantic =
    reading.limitReached || (window !== undefined && isExhausted(window, now))
      ? "negative"
      : "neutral";
  const label =
    window === undefined
      ? t("figureUnknownName")
      : t("figureName", windowName(window.durationSeconds), leftPercent(window));
  return (
    <InRailFoot>
      <Popover.Root popup={popup}>
        {/* One button is both triggers: the tip on hover and focus, the popover on a press. */}
        <Tooltip.Root>
          <Popover.Trigger
            data-quota-figure={semantic}
            data-stale={reading.state === "ok" ? undefined : ""}
            render={
              <Tooltip.Trigger
                render={
                  <IconButton aria-label={label} className={styles.figure} density="compact" />
                }
              />
            }
          >
            <Ring used={window?.usedPercent ?? 0} />
          </Popover.Trigger>
          <Tooltip.Portal>
            <Tooltip.Positioner side="top">
              <Tooltip.Popup data-coding-tip="">{label}</Tooltip.Popup>
            </Tooltip.Positioner>
          </Tooltip.Portal>
        </Tooltip.Root>
        <Popover.Portal>
          <Popover.Positioner align="end" side="top" sideOffset={4}>
            <Popover.Popup data-quota-detail="">
              <QuotaDetail now={now} pending={pending} reading={reading} refresh={refresh} />
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
    </InRailFoot>
  );
}

/**
 * The reading in detail, laid out as the built-in figures' popovers (the transcript plugin's
 * figures.tsx): a section per window, the first one carrying the popover's title, then the
 * account, the plan, the reading's age and a refresh.
 */
function QuotaDetail({
  reading,
  now,
  pending,
  refresh,
}: {
  readonly reading: QuotaReading;
  readonly now: number;
  readonly pending: boolean;
  readonly refresh: () => void;
}): ReactNode {
  const { t } = useMessages(messages);
  const age =
    reading.checkedAt === null
      ? undefined
      : formatDuration((now - reading.checkedAt) / MS_PER_SECOND);
  const exhausted = reading.windows.some((window) => isExhausted(window, now));
  let note: string | undefined;
  if (reading.state === "stale") {
    note = t("stale");
  } else if (reading.state === "unavailable") {
    note = reading.error ?? t("noWindows");
  } else if (reading.windows.length === 0) {
    note = t("noWindows");
  } else if (reading.limitReached && !exhausted) {
    note = t("limitReached");
  }
  return (
    <>
      {reading.windows.length === 0 ? (
        <section className={styles.section}>
          <Popover.Title>{t("title")}</Popover.Title>
        </section>
      ) : null}
      {reading.windows.map((window, index) => (
        <WindowSection
          key={`${window.durationSeconds ?? 0}:${window.resetsAt ?? 0}`}
          now={now}
          titled={index === 0}
          window={window}
        />
      ))}
      <div className={styles.foot}>
        <span>
          {[
            note,
            reading.email ?? undefined,
            reading.plan === null ? undefined : t("plan", reading.plan),
            age === undefined ? undefined : t("checked", age),
          ]
            .filter((part) => part !== undefined)
            .join(" · ")}
        </span>
        <IconButton
          aria-label={t("refresh")}
          disabled={pending}
          hierarchy="tertiary"
          onClick={refresh}
        >
          <RefreshIcon />
        </IconButton>
      </div>
    </>
  );
}

/**
 * One window: what is left as the headline, a bar of the share used with a tick at the time
 * elapsed, then a row each for the share used, the time elapsed and the reset. `titled`: its
 * heading is the popover's title (a popover names itself by one title only).
 */
function WindowSection({
  window,
  titled,
  now,
}: {
  readonly window: QuotaWindow;
  readonly titled: boolean;
  readonly now: number;
}): ReactNode {
  const { t } = useMessages(messages);
  const elapsed = elapsedPercent(window, now);
  const title = t("windowTitle", windowName(window.durationSeconds));
  let resets = t("unknown");
  if (window.resetsAt !== null) {
    resets =
      window.resetsAt > now
        ? t("resetsIn", formatDuration((window.resetsAt - now) / MS_PER_SECOND))
        : t("resetsSoon");
  }
  return (
    <section
      className={styles.section}
      data-semantic={isExhausted(window, now) ? "negative" : "neutral"}
    >
      <header className={styles.head}>
        {titled ? (
          <Popover.Title>{title}</Popover.Title>
        ) : (
          <h3 className={styles.heading}>{title}</h3>
        )}
        <span className={styles.headline}>{t("left", leftPercent(window))}</span>
      </header>
      <span aria-hidden className={styles.gauge}>
        <span className={styles.bar}>
          {window.usedPercent > 0 ? (
            <span data-part="used" style={{ flexGrow: window.usedPercent / FULL }} />
          ) : null}
        </span>
        {elapsed === undefined ? null : (
          <span className={styles.tick} style={{ insetInlineStart: `${elapsed}%` }} />
        )}
      </span>
      <dl className={styles.rows}>
        <Row label={t("used")} part="used">
          {t("percent", Math.round(window.usedPercent))}
        </Row>
        <Row label={t("elapsed")}>
          {elapsed === undefined ? t("unknown") : t("percent", Math.round(elapsed))}
        </Row>
        <Row label={t("resets")}>{resets}</Row>
      </dl>
    </section>
  );
}

/** A row: with `part`, its dot in the colour of that part of the bar. */
function Row({
  label,
  part,
  children,
}: {
  readonly label: string;
  readonly part?: "used";
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div data-part={part}>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}
