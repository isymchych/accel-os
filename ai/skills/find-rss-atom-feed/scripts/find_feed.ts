type CandidateSource = "input" | "alternate-link" | "html-link" | "common-endpoint";

type Candidate = {
  url: string;
  source: CandidateSource;
  discoveredFrom: string;
};

type Validation = {
  url: string;
  source: CandidateSource;
  discoveredFrom: string;
  status: number;
  format: "rss" | "atom";
  marker: string;
  canonicalUrl: string;
};

const COMMON_ENDPOINTS = [
  "/feed",
  "/feed.xml",
  "/rss",
  "/rss.xml",
  "/atom.xml",
  "/index.xml",
  "/blog.xml",
  "/blog/feed",
  "/blog/feed.xml",
  "/blog/index.xml",
];

const FEED_HINT_RE = /(rss|atom|feed|\.xml($|[?#]))/iu;
const MAX_CONCURRENT_VALIDATIONS = 8;

function normalizeInput(raw: string): URL {
  const maybeWithScheme = /^[a-z][a-z0-9+.-]*:\/\//iu.test(raw) ? raw : `https://${raw}`;
  return new URL(maybeWithScheme);
}

function pageCandidates(input: URL): string[] {
  const out = new Set<string>();
  out.add(input.toString());
  out.add(new URL("/", input).toString());

  const segments = input.pathname.split("/").filter(Boolean);
  if (segments.length > 0) {
    out.add(new URL(`/${segments[0]}/`, input).toString());
  }
  if (segments.includes("blog")) {
    out.add(new URL("/blog/", input).toString());
  }
  return [...out];
}

function parseAttributes(tag: string): Map<string, string> {
  const attrs = new Map<string, string>();
  const attrRe = /([a-zA-Z_:][a-zA-Z0-9_:.:-]*)\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/gu;

  for (const match of tag.matchAll(attrRe)) {
    const key = (match[1] ?? "").toLowerCase();
    const value = (match[3] ?? match[4] ?? match[5] ?? "").trim();
    attrs.set(key, value);
  }
  return attrs;
}

function resolveHref(baseUrl: string, href: string): string | null {
  if (!href) return null;
  try {
    const absolute = new URL(href, baseUrl);
    if (!(absolute.protocol === "http:" || absolute.protocol === "https:")) return null;
    return absolute.toString();
  } catch {
    return null;
  }
}

function hasTargetHost(url: string, targetHost: string): boolean {
  try {
    return new URL(url).hostname.toLowerCase() === targetHost.toLowerCase();
  } catch {
    return false;
  }
}

function isAlternateFeedLink(attrs: Map<string, string>): boolean {
  const rel = (attrs.get("rel") ?? "").toLowerCase();
  const type = (attrs.get("type") ?? "").toLowerCase();
  if (!rel.split(/\s+/u).includes("alternate")) return false;
  return (
    type.includes("application/rss+xml") ||
    type.includes("application/atom+xml") ||
    type.includes("application/xml") ||
    type.includes("text/xml")
  );
}

function collectCandidatesFromHtml(html: string, pageUrl: string, targetHost: string): Candidate[] {
  const candidates: Candidate[] = [];

  for (const match of html.matchAll(/<link\b[^>]*>/giu)) {
    const tag = match[0];
    const attrs = parseAttributes(tag);
    const href = resolveHref(pageUrl, attrs.get("href") ?? "");
    if (!href) continue;
    if (!hasTargetHost(href, targetHost)) continue;

    if (isAlternateFeedLink(attrs)) {
      candidates.push({ url: href, source: "alternate-link", discoveredFrom: pageUrl });
      continue;
    }

    if (FEED_HINT_RE.test(href)) {
      candidates.push({ url: href, source: "html-link", discoveredFrom: pageUrl });
    }
  }

  for (const match of html.matchAll(/<a\b[^>]*>/giu)) {
    const tag = match[0];
    const attrs = parseAttributes(tag);
    const href = resolveHref(pageUrl, attrs.get("href") ?? "");
    if (!href) continue;
    if (!hasTargetHost(href, targetHost)) continue;
    if (!FEED_HINT_RE.test(href)) continue;
    candidates.push({ url: href, source: "html-link", discoveredFrom: pageUrl });
  }

  return candidates;
}

function detectFeed(raw: string): { format: "rss" | "atom"; marker: string } | null {
  const data = raw.slice(0, 100_000).toLowerCase();
  if (data.includes("<rss")) return { format: "rss", marker: "<rss" };
  if (data.includes('xmlns="http://www.w3.org/2005/atom"')) {
    return { format: "atom", marker: "atom-namespace" };
  }
  if (/<(?:[a-z0-9_]+:)?feed(?:\s|>)/iu.test(data)) {
    return { format: "atom", marker: "<feed-tag" };
  }
  if (data.includes("rdf:rdf") && data.includes("rss")) {
    return { format: "rss", marker: "rdf+rss" };
  }
  return null;
}

function parseSelfLink(raw: string, baseUrl: string): string | null {
  const firstChunk = raw.slice(0, 120_000);
  const xmlSelfRe = /<link\b[^>]*rel=(["'])self\1[^>]*>/iu;
  const match = firstChunk.match(xmlSelfRe);
  if (!match) return null;
  const attrs = parseAttributes(match[0]);
  return resolveHref(baseUrl, attrs.get("href") ?? "");
}

const fetchText = Effect.fnUntraced(
  function* (url: string) {
    const response = yield* HttpClient.get(url);
    const text = yield* response.text;
    return {
      status: response.status,
      text,
      contentType: response.headers["content-type"]?.toLowerCase() ?? "",
    };
  },
  Effect.orElseSucceed(() => null),
);

const validateCandidate = Effect.fnUntraced(function* (candidate: Candidate) {
  const response = yield* fetchText(candidate.url);
  if (response?.status !== 200) return null;
  const { status, text, contentType } = response;
  const detection = detectFeed(text);
  if (!detection || (detection.marker === "<feed-tag" && contentType.includes("html"))) {
    return null;
  }

  return {
    ...candidate,
    status,
    ...detection,
    canonicalUrl: parseSelfLink(text, candidate.url) ?? candidate.url,
  } satisfies Validation;
});

function sourceWeight(source: CandidateSource): number {
  if (source === "alternate-link") return 0;
  if (source === "input") return 1;
  if (source === "html-link") return 2;
  return 3;
}

const command = Command.make(
  "find_feed.ts",
  { rawInput: Argument.String("website-or-page-url") },
  Effect.fnUntraced(function* ({ rawInput }) {
    const inputUrl = yield* Effect.try({
      try: () => normalizeInput(rawInput),
      catch: (cause) => new CliFailure(2, `ERROR: invalid URL: ${rawInput}`, { cause }),
    });
    const input = inputUrl.toString();
    const initialCandidates: Candidate[] = [{ url: input, source: "input", discoveredFrom: input }];
    for (const pageUrl of pageCandidates(inputUrl)) {
      const page = yield* fetchText(pageUrl);
      if (page?.status === 200 && page.contentType.includes("html")) {
        initialCandidates.push(...collectCandidatesFromHtml(page.text, pageUrl, inputUrl.hostname));
      }
    }

    const root = new URL("/", inputUrl).toString();
    for (const endpoint of COMMON_ENDPOINTS) {
      initialCandidates.push({
        url: new URL(endpoint, inputUrl).toString(),
        source: "common-endpoint",
        discoveredFrom: root,
      });
    }

    const candidateByUrl = new Map(initialCandidates.map((item) => [item.url, item]));
    const validations = (yield* Effect.forEach(candidateByUrl.values(), validateCandidate, {
      concurrency: MAX_CONCURRENT_VALIDATIONS,
    })).filter((item) => item !== null);
    validations.sort((a, b) => sourceWeight(a.source) - sourceWeight(b.source));

    const recommended =
      validations[0] ??
      (yield* Effect.fail(new CliFailure(3, "ERROR: no valid RSS/Atom feed discovered")));

    const result = {
      input,
      recommended: {
        url: recommended.canonicalUrl,
        format: recommended.format,
        source: recommended.source,
        status: recommended.status,
        marker: recommended.marker,
      },
      feeds: validations.map((item) => ({
        url: item.canonicalUrl,
        discovered_url: item.url,
        format: item.format,
        source: item.source,
        discovered_from: item.discoveredFrom,
        status: item.status,
        marker: item.marker,
      })),
    };
    yield* Console.log(JSON.stringify(result, null, 2));
  }),
).pipe(Command.withDescription("Discover and validate RSS/Atom feeds for a website or page"));

if (import.meta.main) {
  runMain(
    Command.run(command, { version: "unversioned" }).pipe(Effect.provide(FetchHttpClient.layer)),
    2,
  );
}
import { Console, Effect } from "effect";
import { Argument, Command } from "effect/cli";
import { FetchHttpClient, HttpClient } from "effect/http";

import { CliFailure, runMain } from "../../lib/cli.ts";
