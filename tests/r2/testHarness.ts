import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http, { Server } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MockR2Server } from "./mockR2Server.js";

const execFileAsync = promisify(execFile);

export const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export interface ExpressTrafficEntry {
  method: string;
  url: string;
  reqBytes: number;
  resBytes: number;
  statusCode: number;
}

export interface ApiResponse<T = any> {
  status: number;
  headers: Headers;
  text: string;
  json: T | null;
  resBytes: number;
}

export function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

export function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(`Assertion failed (${message}): expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

export function assertIncludes(haystack: string, needle: string, message: string): void {
  if (!haystack.includes(needle)) {
    throw new Error(`Assertion failed (${message}): expected "${haystack.slice(0, 300)}" to include "${needle}"`);
  }
}

export class E2ETestHarness {
  public mockR2: MockR2Server;
  public tempDir = "";
  public dbFilePath = "";
  public expressServer: Server | null = null;
  public apiBaseUrl = "";
  public db: any = null;
  public traffic: ExpressTrafficEntry[] = [];
  public defaultEnv: Record<string, string> = {};

  constructor(bucketName = "dict-monitoring-e2e") {
    this.mockR2 = new MockR2Server(bucketName);
  }

  async start(): Promise<void> {
    this.tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "dict-r2-e2e-"));
    this.dbFilePath = path.join(this.tempDir, "test.db");

    const r2Port = await this.mockR2.start(0);
    const sqliteUrl = `file:${this.dbFilePath.replace(/\\/g, "/")}`;

    this.defaultEnv = {
      TURSO_DATABASE_URL: sqliteUrl,
      TURSO_AUTH_TOKEN: "",
      R2_ENDPOINT: `http://127.0.0.1:${r2Port}`,
      R2_ACCOUNT_ID: "test-cloudflare-account-id-12345",
      R2_ACCESS_KEY_ID: "test-r2-access-key-id-abcdef",
      R2_SECRET_ACCESS_KEY: "test-r2-secret-access-key-super-secret-xyz",
      R2_BUCKET_NAME: this.mockR2.defaultBucket,
      R2_PUBLIC_URL: `http://127.0.0.1:${r2Port}/${this.mockR2.defaultBucket}`,
      R2_PRESIGN_EXPIRES_SECONDS: "900",
      VITE_R2_PUBLIC_URL: `http://127.0.0.1:${r2Port}/${this.mockR2.defaultBucket}`,
    };

    for (const [k, v] of Object.entries(this.defaultEnv)) {
      process.env[k] = v;
    }

    // Import DB & Schema AFTER setting TURSO_DATABASE_URL so dotenv cannot connect to remote Turso
    const dbMod = await import(pathToFileURL(path.join(PROJECT_ROOT, "server/db.ts")).href);
    assert(dbMod.isRemoteTurso === false, "SAFETY INVARIANT FAILED: E2E harness must NEVER connect to remote Turso!");
    this.db = dbMod.db;

    const schemaMod = await import(pathToFileURL(path.join(PROJECT_ROOT, "server/schema.ts")).href);
    await schemaMod.initDatabase();

    // Load real Express app from api/index.ts (does not auto-listen or start cron schedulers)
    const apiMod = await import(pathToFileURL(path.join(PROJECT_ROOT, "api/index.ts")).href);
    const app = apiMod.default;

    // Wrap Express app with byte-counting proxy server
    this.expressServer = http.createServer((req, res) => {
      let reqBytes = 0;
      let resBytes = 0;
      req.on("data", (chunk: Buffer) => {
        reqBytes += chunk.length;
      });
      const origWrite = res.write.bind(res);
      const origEnd = res.end.bind(res);
      res.write = ((chunk: any, ...args: any[]) => {
        if (chunk) resBytes += Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(String(chunk));
        return origWrite(chunk, ...args);
      }) as any;
      res.end = ((chunk: any, ...args: any[]) => {
        if (chunk) resBytes += Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(String(chunk));
        this.traffic.push({
          method: req.method || "GET",
          url: req.url || "/",
          reqBytes,
          resBytes,
          statusCode: res.statusCode,
        });
        return origEnd(chunk, ...args);
      }) as any;

      app(req, res);
    });

    this.expressServer.keepAliveTimeout = 100;

    await new Promise<void>((resolve, reject) => {
      this.expressServer!.once("error", reject);
      this.expressServer!.listen(0, "127.0.0.1", () => {
        const addr = this.expressServer!.address();
        if (addr && typeof addr === "object") {
          this.apiBaseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });

    // Warm up lazy DB init middleware
    await this.apiFetch("/api/health");
  }

  async stop(): Promise<void> {
    if (this.expressServer) {
      const srv = this.expressServer;
      this.expressServer = null;
      srv.closeAllConnections?.();
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
    await this.mockR2.stop();
    if (this.tempDir && fs.existsSync(this.tempDir)) {
      try {
        fs.rmSync(this.tempDir, { recursive: true, force: true });
      } catch {}
    }
  }

  restoreDefaultEnv(): void {
    for (const [k, v] of Object.entries(this.defaultEnv)) {
      process.env[k] = v;
    }
  }

  async withEnv<T>(overrides: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
    const prev: Record<string, string | undefined> = {};
    for (const k of Object.keys(overrides)) {
      prev[k] = process.env[k];
      if (overrides[k] === undefined) {
        delete process.env[k];
      } else {
        process.env[k] = overrides[k];
      }
    }
    try {
      return await fn();
    } finally {
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  }

  clearTraffic(): void {
    this.traffic = [];
    this.mockR2.clearRequests();
  }

  async resetDomainTables(): Promise<void> {
    if (!this.db) return;
    this.mockR2.reset();
    this.traffic = [];
    for (const table of ["dtr_storage", "signing_workspace_documents", "dtr_generator"]) {
      try {
        await this.db.execute(`DELETE FROM ${table}`);
      } catch {}
    }
  }

  async seedTestUser(id: string, name: string, email: string): Promise<void> {
    await this.db.execute({
      sql: `INSERT OR REPLACE INTO administration (id, name, email, role, region, status, access, canEdit, canDelete, auth_provider)
            VALUES (?, ?, ?, 'Super Admin', 'Region V (Bicol)', 'active', '{}', 1, 1, 'local')`,
      args: [id, name, email.toLowerCase()],
    });
    await this.db.execute({
      sql: `INSERT OR REPLACE INTO users (id, name, email, role, region, status, access, canEdit, canDelete, auth_provider)
            VALUES (?, ?, ?, 'Super Admin', 'Region V (Bicol)', 'active', '{}', 1, 1, 'local')`,
      args: [id, name, email.toLowerCase()],
    });
  }

  async apiFetch<T = any>(routePath: string, init: RequestInit = {}): Promise<ApiResponse<T>> {
    const url = routePath.startsWith("http") ? routePath : `${this.apiBaseUrl}${routePath}`;
    const headers = new Headers(init.headers || {});
    if (init.body && !headers.has("Content-Type") && typeof init.body === "string") {
      headers.set("Content-Type", "application/json");
    }

    const res = await fetch(url, { ...init, headers });
    const text = await res.text();
    let json: T | null = null;
    try {
      json = JSON.parse(text);
    } catch {}

    return {
      status: res.status,
      headers: res.headers,
      text,
      json,
      resBytes: Buffer.byteLength(text, "utf8"),
    };
  }

  async runTsxScript(relativeScriptPath: string, envOverrides: Record<string, string> = {}): Promise<{ stdout: string; stderr: string }> {
    const scriptPath = path.join(PROJECT_ROOT, relativeScriptPath);
    const tsxCli = path.join(PROJECT_ROOT, "node_modules/tsx/dist/cli.mjs");
    return await execFileAsync(process.execPath, [tsxCli, scriptPath], {
      cwd: PROJECT_ROOT,
      env: {
        ...process.env,
        ...this.defaultEnv,
        ...envOverrides,
      },
      timeout: 30000,
    });
  }

  /**
   * Bundles a frontend TypeScript module (e.g. `src/services/r2Client.ts`) using esbuild
   * with explicit `import.meta.env` values and browser globals (`window`, `localStorage`)
   * so Vite frontend modules execute authentically inside the Node E2E runner.
   */
  async loadFrontendModule<T = any>(
    relativePathFromRoot: string,
    viteEnv: Record<string, string | undefined> = {}
  ): Promise<T> {
    const esbuild = await import("esbuild");
    const entryAbs = path.join(PROJECT_ROOT, relativePathFromRoot);
    if (!fs.existsSync(entryAbs)) {
      throw new Error(`Frontend module not found: ${relativePathFromRoot}`);
    }

    // Ensure minimal browser globals exist for frontend services
    const g = globalThis as any;
    if (!g.window) {
      const storage = new Map<string, string>();
      g.window = {
        location: {
          origin: this.apiBaseUrl,
          hostname: "127.0.0.1",
          port: new URL(this.apiBaseUrl).port,
          href: `${this.apiBaseUrl}/`,
        },
        localStorage: {
          getItem: (k: string) => storage.get(k) ?? null,
          setItem: (k: string, v: string) => storage.set(k, String(v)),
          removeItem: (k: string) => storage.delete(k),
          clear: () => storage.clear(),
        },
      };
    } else {
      g.window.location.origin = this.apiBaseUrl;
      g.window.location.port = new URL(this.apiBaseUrl).port;
    }

    const envObj = {
      MODE: "test",
      DEV: false,
      PROD: true,
      SSR: false,
      VITE_R2_PUBLIC_URL: viteEnv.VITE_R2_PUBLIC_URL ?? "",
      VITE_API_URL: this.apiBaseUrl,
      ...viteEnv,
    };

    const result = await esbuild.build({
      entryPoints: [entryAbs],
      bundle: true,
      write: false,
      format: "esm",
      platform: "node",
      target: "node22",
      external: ["pdf-lib", "@pdf-lib/fontkit", "jszip", "jspdf", "html2canvas", "react", "react-dom"],
      define: {
        "import.meta.env": JSON.stringify(envObj),
      },
    });

    const outFile = path.join(
      this.tempDir,
      `fe-${path.basename(relativePathFromRoot).replace(/[^a-zA-Z0-9]/g, "_")}-${Date.now()}-${Math.random()
        .toString(36)
        .slice(2, 6)}.mjs`
    );
    fs.writeFileSync(outFile, result.outputFiles[0].text, "utf8");
    return (await import(pathToFileURL(outFile).href)) as T;
  }
}

export interface TestCaseResult {
  id: string;
  tier: string;
  feature: string;
  name: string;
  passed: boolean;
  durationMs: number;
  error?: string;
}

export interface RegisteredTest {
  id: string;
  tier: "Tier 1" | "Tier 2" | "Tier 3" | "Tier 4";
  feature: string;
  name: string;
  fn: (h: E2ETestHarness) => Promise<void>;
}
