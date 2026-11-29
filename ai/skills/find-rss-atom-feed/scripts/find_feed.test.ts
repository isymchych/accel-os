import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";

const script = new URL("./find_feed.ts", import.meta.url);

test("feed discovery follows redirects, ranks advertised feeds, and rejects HTML feed tags", async (t) => {
  const server = createServer((request, response) => {
    switch (request.url ?? "") {
      case "/":
        response.setHeader("Content-Type", "TEXT/HTML; charset=utf-8");
        response.end('<link rel="alternate" type="application/atom+xml" href="/advertised">');
        break;
      case "/advertised":
        response.writeHead(302, { Location: "/actual" }).end();
        break;
      case "/actual":
        response.setHeader("Content-Type", "application/atom+xml");
        response.end(
          '<feed xmlns="http://www.w3.org/2005/Atom"><link rel="self" href="/canonical"/></feed>',
        );
        break;
      case "/rss":
        response.setHeader("Content-Type", "application/rss+xml");
        response.end("<rss><channel/></rss>");
        break;
      case "/feed":
        response.setHeader("Content-Type", "text/html");
        response.end("<html><feed>Not an Atom feed</feed></html>");
        break;
      default:
        response.writeHead(404).end("<rss><channel/></rss>");
    }
  });
  t.after(() => {
    server.close();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address !== null && typeof address !== "string");
  const root = `http://127.0.0.1:${address.port}`;

  const stdout = await new Promise<string>((resolve, reject) => {
    execFile(
      process.execPath,
      [script.pathname, root],
      { timeout: 10_000 },
      (error, out, stderr) => {
        if (error) reject(new Error(stderr, { cause: error }));
        else resolve(out);
      },
    );
  });
  assert.deepEqual(JSON.parse(stdout), {
    input: `${root}/`,
    recommended: {
      url: `${root}/canonical`,
      format: "atom",
      source: "alternate-link",
      status: 200,
      marker: "atom-namespace",
    },
    feeds: [
      {
        url: `${root}/canonical`,
        discovered_url: `${root}/advertised`,
        format: "atom",
        source: "alternate-link",
        discovered_from: `${root}/`,
        status: 200,
        marker: "atom-namespace",
      },
      {
        url: `${root}/rss`,
        discovered_url: `${root}/rss`,
        format: "rss",
        source: "common-endpoint",
        discovered_from: `${root}/`,
        status: 200,
        marker: "<rss",
      },
    ],
  });
});
