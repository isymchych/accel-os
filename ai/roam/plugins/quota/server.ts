/**
 * Server facet of the quota plugin: finds this Pi's OpenAI Codex subscription sign-in and serves
 * its allowance to the owner. The access token stays on the server.
 *
 * The provider discovery and credential checks follow rcarmo/pi-roam-plugins' Subscriptions
 * plugin (MIT), reduced to OpenAI Codex.
 */
import {
  type Context,
  type Ctx,
  defineFacet,
  idOf,
  NO_KIND,
  PI_WORKSPACE,
  type PiRoamPrincipal,
  type PluginName,
  RolePlaces,
  type ThingId,
  ThingsList,
  type Watchable,
  Workspace,
  type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import {
  builtInKindOf,
  ModelProvider,
  type ProviderId,
} from "@earendil-works/pi-roam/v1/providers";
import { admitOwner, ServerRuntime, ThingRecords } from "@earendil-works/pi-roam/v1/server";
import { Secrets, withSecret } from "@earendil-works/pi-roam/v1/server/secrets";

import { Quota, type QuotaReading } from "./contract.ts";
import { type CodexAccount, createQuotaService } from "./service.ts";

type ServerContext = Ctx<PiRoamPrincipal>;

type StoredSignIn = Readonly<Record<string, unknown>>;

function isRecord(value: unknown): value is StoredSignIn {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

interface ProviderThing {
  readonly workspace: WorkspaceId;
  readonly provider: ProviderId;
}

const PROVIDER_TYPE = "openai-codex";
const CODEX_KIND: string = `pi.providers.${PROVIDER_TYPE}`;
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- PluginName is a branded string with no constructor; this names the built-in vault plugin.
const SECRETS_OWNER = "pi.secrets" as PluginName;
const EXPIRY_BUFFER_MS = 30_000;
const SECRET_PAGE_SIZE = 8;

/** Reads a remote value once: opens a watch and stops it. */
async function valueOnce<T>(member: Watchable<T>, ctx: Context): Promise<T> {
  const watched = await member.watch(ctx);
  try {
    return watched.value;
  } finally {
    await watched.stop();
  }
}

/** The workspaces the calling owner can list: the Pi's root and the places below it. */
async function listWorkspaces(caller: ServerContext): Promise<readonly WorkspaceId[]> {
  const ids = new Set<WorkspaceId>();
  try {
    const root = await caller.get(Workspace, { workspace: PI_WORKSPACE });
    const info = await valueOnce(root.info, caller);
    if (info.workspace) {
      ids.add(info.workspace);
    }
  } catch {
    // The places below may still list.
  }
  try {
    const places = await caller.get(RolePlaces, {
      activity: false,
      containers: true,
      kind: "",
      makes: "",
      under: PI_WORKSPACE,
    });
    const listed = await valueOnce(places.list, caller);
    for (const row of listed.rows) {
      if (row.workspace) {
        ids.add(row.workspace);
      }
    }
  } catch {
    // Keep what the root gave.
  }
  return [...ids];
}

/** Every OpenAI Codex provider thing the calling owner can see. */
async function findCodexProviders(caller: ServerContext): Promise<readonly ProviderThing[]> {
  const seen = new Set<ProviderId>();
  const found: ProviderThing[] = [];
  for (const workspace of await listWorkspaces(caller)) {
    const things = await caller
      .get(ThingsList, { from: "here", kind: NO_KIND, workspace })
      .catch(() => null);
    const listed = things === null ? null : await valueOnce(things.list, caller).catch(() => null);
    for (const row of listed?.rows ?? []) {
      const provider = idOf(ModelProvider, row);
      if (provider !== undefined && row.kind === CODEX_KIND && !seen.has(provider)) {
        seen.add(provider);
        found.push({ provider, workspace });
      }
    }
  }
  return found;
}

async function readStoredSignIn(ctx: ServerContext, thing: ThingId): Promise<StoredSignIn | null> {
  const records = await ctx.get(ThingRecords, {});
  const page = await records.records.ofThing.page(
    { owner: SECRETS_OWNER, thing },
    SECRET_PAGE_SIZE,
    ctx,
  );
  // Tokens are opaque, not ordered by time: with several stored, the one in use can't be told.
  const [item] = page.items;
  if (item === undefined || page.items.length !== 1) {
    return null;
  }
  const secrets = await ctx.get(Secrets, {});
  return withSecret(
    secrets,
    { thing, token: item.token },
    (bytes): StoredSignIn | null => {
      const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
      return isRecord(parsed) ? parsed : null;
    },
    ctx,
  ).catch(() => null);
}

function freshAccess(
  payload: StoredSignIn | null,
): payload is StoredSignIn & { readonly access: string } {
  if (payload === null || payload["type"] !== "oauth") {
    return false;
  }
  const { access, expires } = payload;
  return (
    typeof access === "string" &&
    access.length > 0 &&
    typeof expires === "number" &&
    expires > Date.now() + EXPIRY_BUFFER_MS
  );
}

/** The sign-in of one Codex provider thing; null unless it is a stored, signed-in subscription login. */
async function resolveAccount(
  ctx: ServerContext,
  entry: ProviderThing,
): Promise<CodexAccount | null> {
  const kind = builtInKindOf(PROVIDER_TYPE);
  if (kind === undefined) {
    return null;
  }
  const ref = await ctx.get(kind.contract, { thing: entry.provider, workspace: entry.workspace });
  const signedIn = async (): Promise<boolean> => {
    const info = await valueOnce(ref.info, ctx);
    return (
      info.providerType === PROVIDER_TYPE &&
      info.method === "oauth" &&
      info.status === "signedIn" &&
      // A key from a file or the app would override the stored login for requests.
      (await valueOnce(ref.source, ctx)).kind === "stored"
    );
  };
  if (!(await signedIn())) {
    return null;
  }
  let payload = await readStoredSignIn(ctx, entry.provider);
  if (payload?.["type"] !== "oauth") {
    return null;
  }
  if (!freshAccess(payload)) {
    if (ref.authorize === undefined) {
      return null;
    }
    // Lets Pi refresh the token; the fresh one is then read from the vault.
    await ref.authorize({}, ctx);
    if (!(await signedIn())) {
      return null;
    }
    payload = await readStoredSignIn(ctx, entry.provider);
    if (!freshAccess(payload)) {
      return null;
    }
  }
  return {
    accessToken: payload.access,
    accountId: typeof payload["accountId"] === "string" ? payload["accountId"] : undefined,
    provider: entry.provider,
  };
}

/** This Pi's first usable Codex sign-in. `caller` lists as the owner; `server` reads the vault. */
async function resolveCodexAccount(
  caller: ServerContext,
  server: ServerContext,
): Promise<CodexAccount | null> {
  for (const entry of await findCodexProviders(caller)) {
    const account = await resolveAccount(server, entry).catch(() => null);
    if (account !== null) {
      return account;
    }
  }
  return null;
}

export default defineFacet((host) => {
  const service = createQuotaService();
  host.serve(
    Quota,
    (_params, _principal, _admitted, self) => {
      const runtime = self.registry(ServerRuntime);
      return {
        read: async ({ refresh }, caller): Promise<QuotaReading> =>
          service(refresh === true, async () =>
            runtime.value.host.root(async (server) => resolveCodexAccount(caller, server), caller),
          ),
      };
    },
    { admit: admitOwner },
  );
});
