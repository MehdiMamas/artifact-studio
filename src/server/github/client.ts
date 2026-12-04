// The GitHub App's side of the conversation: App JWT, installation tokens, the OAuth sign-in, and the read-access question.
// fetch is injected so tests answer from fixtures and never reach github.com.
import { createSign } from "node:crypto";
import { canComment } from "../../core/git/people.ts";
import type { GithubConfig } from "./config.ts";

export type Fetch = typeof fetch;

export class GithubUnavailable extends Error {}
/** The user's GitHub authorisation (or the installation) is gone: revoked, expired refresh token, uninstalled. */
export class AuthorisationGone extends Error {}

export interface UserTokens {
  access: string;
  refresh?: string;
  /** Unix seconds; undefined when GitHub gave no expiry. */
  expiresAt?: number;
}
export interface GhUser {
  id: number;
  login: string;
  name: string | null;
  avatar_url: string | null;
}
export interface GhInstallation {
  id: number;
  account: { login: string; type: "User" | "Organization" };
}
export interface GhRepo {
  id: number;
  full_name: string;
  name: string;
  owner: { login: string };
  private: boolean;
  default_branch: string;
}

const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
const nowS = () => Math.floor(Date.now() / 1000);

export class GithubClient {
  private readonly installTokens = new Map<number, { token: string; expiresAt: number }>();
  readonly cfg: GithubConfig;
  private readonly f: Fetch;
  constructor(cfg: GithubConfig, f: Fetch = fetch) {
    this.cfg = cfg;
    this.f = f;
  }

  /** A 9-minute RS256 JWT that proves we are the App. */
  appJwt(t = nowS()): string {
    const head = `${b64({ alg: "RS256", typ: "JWT" })}.${b64({ iat: t - 60, exp: t + 540, iss: this.cfg.appId })}`;
    return `${head}.${createSign("RSA-SHA256").update(head).sign(this.cfg.privateKey).toString("base64url")}`;
  }

  private async call(url: string, init: RequestInit & { token?: string; jwt?: boolean } = {}): Promise<Response> {
    const { token, jwt, ...rest } = init;
    try {
      return await this.f(`${this.cfg.apiBase}${url}`, {
        ...rest,
        headers: { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "artifact-studio", ...(jwt ? { authorization: `Bearer ${this.appJwt()}` } : token ? { authorization: `Bearer ${token}` } : {}) },
        signal: AbortSignal.timeout(10_000),
      });
    } catch (e) {
      throw new GithubUnavailable((e as Error).message);
    }
  }
  private async ok<T>(r: Response): Promise<T> {
    if (r.status === 401) throw new AuthorisationGone("GitHub refused the token");
    if (!r.ok) throw new GithubUnavailable(`GitHub answered ${r.status}`);
    return (await r.json()) as T;
  }

  /** An installation token, kept in memory only and reused until a minute before it expires. */
  async installationToken(installationId: number): Promise<string> {
    const c = this.installTokens.get(installationId);
    if (c && c.expiresAt - 60 > nowS()) return c.token;
    const r = await this.call(`/app/installations/${installationId}/access_tokens`, { method: "POST", jwt: true });
    if (r.status === 404) throw new AuthorisationGone("installation is gone");
    const body = await this.ok<{ token: string; expires_at: string }>(r);
    this.installTokens.set(installationId, { token: body.token, expiresAt: Date.parse(body.expires_at) / 1000 });
    return body.token;
  }
  forget(installationId: number) {
    this.installTokens.delete(installationId);
  }

  authoriseUrl(state: string): string {
    return `${this.cfg.webBase}/login/oauth/authorize?${new URLSearchParams({ client_id: this.cfg.clientId, redirect_uri: `${this.cfg.publicUrl}/auth/github/callback`, state })}`;
  }

  private async tokenCall(params: Record<string, string>): Promise<UserTokens> {
    let r: Response;
    try {
      r = await this.f(`${this.cfg.webBase}/login/oauth/access_token`, {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json", "user-agent": "artifact-studio" },
        body: JSON.stringify({ client_id: this.cfg.clientId, client_secret: this.cfg.clientSecret, ...params }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (e) {
      throw new GithubUnavailable((e as Error).message);
    }
    if (!r.ok) throw new GithubUnavailable(`GitHub answered ${r.status}`);
    const b = (await r.json()) as { access_token?: string; refresh_token?: string; expires_in?: number; error?: string };
    if (!b.access_token) throw new AuthorisationGone(b.error ?? "no token");
    return { access: b.access_token, refresh: b.refresh_token, expiresAt: b.expires_in ? nowS() + b.expires_in : undefined };
  }
  exchangeCode = (code: string) => this.tokenCall({ code, redirect_uri: `${this.cfg.publicUrl}/auth/github/callback` });
  refresh = (refreshToken: string) => this.tokenCall({ grant_type: "refresh_token", refresh_token: refreshToken });

  async user(token: string): Promise<GhUser> {
    return this.ok<GhUser>(await this.call("/user", { token }));
  }
  /** The installations of this App that the user can use, each with the repositories it grants this user. */
  async userInstallations(token: string): Promise<{ installation: GhInstallation; repos: GhRepo[] }[]> {
    const list = await this.ok<{ installations: GhInstallation[] }>(await this.call("/user/installations?per_page=100", { token }));
    return Promise.all(
      list.installations.map(async (installation) => ({
        installation,
        repos: (await this.ok<{ repositories: GhRepo[] }>(await this.call(`/user/installations/${installation.id}/repositories?per_page=100`, { token }))).repositories,
      })),
    );
  }
  /** Can this user read this repository (same id, not a recreated namesake) through this App? A user-to-server token only sees what both the user and the installation may read. */
  async canRead(token: string, fullName: string, repoId: number): Promise<boolean> {
    const r = await this.call(`/repos/${fullName}`, { token });
    if (r.status === 404) return false;
    if (r.status === 403) {
      // secondary rate limits also answer 403: that is "GitHub cannot say", not "no access"
      if (r.headers.get("retry-after") || r.headers.get("x-ratelimit-remaining") === "0" || /rate limit/i.test(await r.text())) throw new GithubUnavailable("GitHub rate limit");
      return false;
    }
    return (await this.ok<{ id: number }>(r)).id === repoId;
  }
  /**
   * May this user write comments and reviews here (triage and up)? Asked with the installation token (Metadata: read is enough for this endpoint, per GitHub's
   * "Permissions required for GitHub Apps"), because a user-to-server token may only carry what the App itself may do. Throws when GitHub cannot say.
   */
  async canComment(installToken: string, fullName: string, login: string): Promise<boolean> {
    const r = await this.call(`/repos/${fullName}/collaborators/${encodeURIComponent(login)}/permission`, { token: installToken });
    if (r.status === 404) return false;
    const b = await this.ok<{ user?: { permissions?: Parameters<typeof canComment>[0] } }>(r);
    return canComment(b.user?.permissions);
  }
}
