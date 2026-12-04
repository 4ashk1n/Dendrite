import { createHash, createPublicKey, randomBytes, randomUUID, verify } from "node:crypto";
import type { JsonWebKey } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { record } from "./domain.ts";
import { ensureOk, resource } from "./chatgpt.ts";
import { openAiHttp } from "./openai-http.ts";
import type { Http } from "./openai-http.ts";
import { ProviderError } from "./provider.ts";

const issuer = "https://auth.openai.com";
const authorize = issuer + "/api/accounts/authorize";
const tokenEndpoint = issuer + "/api/accounts/oauth/token";
const jwks = issuer + "/.well-known/jwks.json";
const dynamicClient = "dynamic_agent_client";
const planScope = "chatgpt.tokens.use.direct";
const scopes = "openid profile email offline_access resource.invoke " + planScope;
const callbackPath = "/auth/callback";
const clientPattern = /^oaiapp_[a-zA-Z0-9_-]+$/u;

type Registration = { client: string; subject: string; email?: string };
type Session = { registration: Registration; access: string; refresh: string; expires: number };
export type SessionStore = {
  read(key: string): Promise<unknown>;
  write(key: string, session: Session): Promise<void>;
  remove(key: string): Promise<void>;
};

export type AccountStore = {
  get(key: string): unknown;
  set(key: string, value: unknown): void;
};

function openCallback(
  state: string,
  signal: AbortSignal,
  launch: (redirect: string) => void | Promise<void>,
  messages: { invalid: string; done: string },
): Promise<{ code: string; client: string | null; redirect: string }> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    let redirect = "";
    let finished = false;
    const server = createServer((req, res) => {
      const query = req.url?.startsWith(callbackPath + "?") ? req.url.slice(callbackPath.length) : "";
      const params = new URLSearchParams(query);
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Referrer-Policy", "no-referrer");
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      if (finished || req.method !== "GET" || params.get("state") !== state) {
        res.statusCode = 400;
        res.end(messages.invalid);
        return;
      }
      const code = params.get("code");
      const client = params.get("client_id");
      res.once("finish", () => server.closeAllConnections());
      res.end(messages.done);
      finish(params.has("error") || !code ? new ProviderError("consent") : undefined, code, client);
    });
    function finish(error?: Error, code?: string | null, client?: string | null) {
      if (finished) return;
      finished = true;
      signal.removeEventListener("abort", onAbort);
      server.close();
      server.closeIdleConnections();
      if (error || !code) reject(error ?? new ProviderError("auth"));
      else resolve({ code, client: client ?? null, redirect });
    }
    const onAbort = () => {
      finish(new ProviderError("timeout"));
      server.closeAllConnections();
    };
    signal.addEventListener("abort", onAbort, { once: true });
    server.on("error", finish);
    server.listen(0, "127.0.0.1", () => {
      if (finished) {
        server.close();
        return;
      }
      redirect = "http://127.0.0.1:" + (server.address() as AddressInfo).port + callbackPath;
      try {
        void Promise.resolve(launch(redirect)).catch(() => finish(new ProviderError("auth")));
      } catch {
        finish(new ProviderError("auth"));
      }
    });
  });
}

export class ChatGptAuth {
  private session?: Session;
  private operation?: Promise<unknown>;
  private refreshing?: Promise<string>;
  private readonly lifecycle = new AbortController();

  constructor(
    private readonly registrations: AccountStore,
    private readonly openBrowser: (url: string) => void | Promise<void>,
    private readonly http: Http = openAiHttp,
    private readonly sessions?: SessionStore,
    private readonly persistenceError: () => void = () => {},
    private readonly callbackMessages = { invalid: "Invalid sign-in response.", done: "Return to Dendrite." },
  ) {}

  async restore() {
    const registration = this.registration();
    if (!registration || !this.sessions) return false;
    try {
      const data = record(await this.sessions.read(this.hostId()));
      if (this.lifecycle.signal.aborted) return false;
      const saved = record(data.registration);
      if (saved.client !== registration.client || saved.subject !== registration.subject ||
        typeof data.access !== "string" || !data.access || typeof data.refresh !== "string" || !data.refresh ||
        typeof data.expires !== "number" || !Number.isFinite(data.expires)) return false;
      this.session = { registration, access: data.access, refresh: data.refresh, expires: data.expires };
      return true;
    } catch {
      this.reportPersistenceError();
      return false;
    }
  }

  private reportPersistenceError() {
    if (!this.lifecycle.signal.aborted) this.persistenceError();
  }

  private async persist(session?: Session) {
    if (!this.sessions) return;
    const key = this.hostId();
    try {
      if (session) await this.sessions.write(key, session);
      else await this.sessions.remove(key);
    } catch {
      // A previously encrypted refresh token may already be rotated or belong to a replaced session.
      if (session) await this.sessions.remove(key).catch(() => undefined);
      this.reportPersistenceError();
    }
  }

  get account(): string | undefined {
    return this.session?.registration.email ?? this.session?.registration.client;
  }

  get saved(): string | undefined {
    return this.registration()?.client;
  }

  private registration(): Registration | undefined {
    const { client, subject, email } = record(this.registrations.get("registration"));
    if (typeof client === "string" && clientPattern.test(client) && typeof subject === "string" && subject) {
      return { client, subject, email: typeof email === "string" ? email : undefined };
    }
  }

  private hostId() {
    const saved = this.registrations.get("host");
    if (typeof saved === "string" && /^urn:uuid:[0-9a-f-]{36}$/u.test(saved)) return saved;
    const host = "urn:uuid:" + randomUUID();
    this.registrations.set("host", host);
    return host;
  }

  private async token(fields: Record<string, string>, signal: AbortSignal) {
    const response = await this.http(tokenEndpoint, {
      signal, body: new URLSearchParams({ ...fields, resource }).toString(),
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
    });
    if (response.status === 400) {
      const detail = record(await response.json().catch(() => undefined));
      const error = typeof detail.error === "string" ? detail.error : record(detail.error).code;
      if (fields.grant_type !== "refresh_token" || ["invalid_grant", "invalid_refresh_token", "token_expired",
        "refresh_token_expired", "refresh_token_invalidated", "refresh_token_reused"].includes(String(error))) {
        throw new ProviderError("auth");
      }
      throw new ProviderError("provider");
    }
    ensureOk(response);
    return record(await response.json());
  }

  private async validateId(id: unknown, client: string, nonce: string, signal: AbortSignal): Promise<Registration> {
    if (typeof id !== "string" || !/^[\w-]+\.[\w-]+\.[\w-]+$/u.test(id)) throw new ProviderError("auth");
    const [header, claims, signature] = id.split(".");
    const decode = (part: string) => record(JSON.parse(Buffer.from(part, "base64url").toString("utf8")));
    const { alg, kid } = decode(header);
    if (alg !== "RS256" || typeof kid !== "string") throw new ProviderError("auth");
    const response = await this.http(jwks, { signal });
    ensureOk(response);
    const { keys } = record(await response.json());
    const key = Array.isArray(keys) ? keys.map(record).find(item => item.kid === kid && item.kty === "RSA") : undefined;
    if (!key || !verify("RSA-SHA256", Buffer.from(header + "." + claims),
      createPublicKey({ key: key as JsonWebKey, format: "jwk" }), Buffer.from(signature, "base64url"))) {
      throw new ProviderError("auth");
    }
    const { iss, aud, azp, exp, sub, email, nonce: received } = decode(claims);
    const audience = aud === client || (Array.isArray(aud) && aud.includes(client)
      && (aud.length === 1 || azp === client));
    if (iss !== issuer || !audience || (azp !== undefined && azp !== client)
      || typeof exp !== "number" || !Number.isFinite(exp) || exp * 1000 <= Date.now()
      || received !== nonce || typeof sub !== "string" || !sub) {
      throw new ProviderError("auth");
    }
    return { client, subject: sub, email: typeof email === "string" ? email : undefined };
  }

  private tokens(data: Record<string, unknown>, registration: Registration, refreshing = false): Session {
    const { scope, token_type, access_token, refresh_token, expires_in } = data;
    if (!(refreshing && scope === undefined) && (typeof scope !== "string" || !scope.split(/\s+/u).includes(planScope))) throw new ProviderError("consent");
    if (typeof token_type !== "string" || token_type.toLowerCase() !== "bearer"
      || typeof access_token !== "string" || !access_token || typeof refresh_token !== "string" || !refresh_token
      || typeof expires_in !== "number" || !Number.isFinite(expires_in) || expires_in <= 0) {
      throw new ProviderError("auth");
    }
    return { registration, access: access_token, refresh: refresh_token, expires: Date.now() + expires_in * 1000 };
  }

  private async exclusive<T>(action: () => Promise<T>): Promise<T> {
    if (this.operation) throw new ProviderError("auth");
    const pending = action();
    this.operation = pending;
    try {
      return await pending;
    } finally {
      this.operation = undefined;
    }
  }

  async signIn(signal: AbortSignal, differentAccount = false) {
    return this.exclusive(async () => {
      const scoped = AbortSignal.any([signal, this.lifecycle.signal, AbortSignal.timeout(180_000)]);
      const state = randomBytes(32).toString("base64url");
      const nonce = randomBytes(32).toString("base64url");
      const verifier = randomBytes(32).toString("base64url");
      const previous = differentAccount ? undefined : this.registration();
      const host = this.hostId();
      const callback = await openCallback(state, scoped, redirect => {
        const params = new URLSearchParams({
          client_id: previous?.client ?? dynamicClient, ext_agent_host_id: host,
          redirect_uri: redirect, scope: scopes, resource, response_type: "code", state, nonce,
          code_challenge_method: "S256",
          code_challenge: createHash("sha256").update(verifier).digest("base64url"),
        });
        if (!previous) params.set("agent_name_hint", "Dendrite");
        return this.openBrowser(authorize + "?" + params.toString());
      }, this.callbackMessages);
      const client = callback.client ?? previous?.client;
      if (!client || !clientPattern.test(client) || (previous && client !== previous.client)) {
        throw new ProviderError("auth");
      }
      const data = await this.token({
        grant_type: "authorization_code", client_id: client, code: callback.code,
        code_verifier: verifier, redirect_uri: callback.redirect,
      }, scoped);
      const registration = await this.validateId(data.id_token, client, nonce, scoped);
      if (previous && registration.subject !== previous.subject) throw new ProviderError("auth");
      const session = this.tokens(data, registration);
      scoped.throwIfAborted();
      this.registrations.set("registration", registration);
      this.session = session;
      if (this.sessions) await this.persist(session);
      else this.reportPersistenceError();
    });
  }

  async accessToken(signal: AbortSignal): Promise<string> {
    signal.throwIfAborted();
    const session = this.session;
    if (!session) throw new ProviderError("auth");
    if (session.expires > Date.now() + 60_000) return session.access;
    this.refreshing ??= this.exclusive(async () => {
      // A cancelled chat must not abandon a refresh after the server rotates its token.
      const scoped = AbortSignal.timeout(20_000);
      try {
        const data = await this.token({
          grant_type: "refresh_token", client_id: session.registration.client, refresh_token: session.refresh,
        }, scoped);
        scoped.throwIfAborted();
        this.session = this.tokens(data, session.registration, true);
        await this.persist(this.session);
      } catch (error) {
        if (error instanceof ProviderError && (error.code === "auth" || error.code === "consent")) {
          this.session = undefined;
          await this.persist();
        }
        throw error;
      }
      return this.session.access;
    }).finally(() => { this.refreshing = undefined; });
    const access = await this.refreshing;
    signal.throwIfAborted();
    return access;
  }

  async signOut(signal: AbortSignal) {
    return this.exclusive(async () => {
      const session = this.session;
      this.session = undefined;
      await this.persist();
      if (!session) return;
      const scoped = AbortSignal.any([signal, this.lifecycle.signal, AbortSignal.timeout(15_000)]);
      const discovery = await this.http(issuer + "/.well-known/openid-configuration", { signal: scoped });
      ensureOk(discovery);
      const { revocation_endpoint } = record(await discovery.json());
      if (typeof revocation_endpoint !== "string" || new URL(revocation_endpoint).origin !== issuer) {
        throw new ProviderError("auth");
      }
      const response = await this.http(revocation_endpoint, {
        signal: scoped, headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: session.registration.client, token: session.refresh, token_type_hint: "refresh_token",
        }).toString(),
      });
      ensureOk(response);
      void response.body?.cancel().catch(() => undefined);
    });
  }

  async dispose() {
    this.lifecycle.abort();
    await this.operation?.catch(() => undefined);
    this.session = undefined;
  }
}
