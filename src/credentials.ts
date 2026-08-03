/**
 * On-disk credential store.
 *
 * Keys live in ~/.evalflow/credentials.json, keyed by API base URL so a dev
 * backend and the hosted one can be signed in at the same time. The file is
 * written 0600; on Windows that mode is advisory, so the directory is created
 * under the user profile where it inherits per-user ACLs.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface StoredCredential {
  access_token: string;
  uid?: string;
  email?: string;
  credential_id?: string;
  created_at: string;
}

interface CredentialFile {
  version: 1;
  accounts: Record<string, StoredCredential>;
}

export function credentialsPath(): string {
  const override = process.env.EVALFLOW_CREDENTIALS_PATH;
  if (override) return override;
  return join(homedir(), ".evalflow", "credentials.json");
}

function readFile(): CredentialFile {
  const path = credentialsPath();
  if (!existsSync(path)) return { version: 1, accounts: {} };

  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as CredentialFile;
    if (!parsed || typeof parsed !== "object" || !parsed.accounts) {
      return { version: 1, accounts: {} };
    }
    return parsed;
  } catch {
    // A corrupt store shouldn't wedge the server — treat it as signed out.
    return { version: 1, accounts: {} };
  }
}

function writeAtomic(file: CredentialFile): void {
  const path = credentialsPath();
  mkdirSync(dirname(path), { recursive: true });

  // Write-then-rename so an interrupted write can't truncate a good key.
  const tempPath = `${path}.${process.pid}.tmp`;
  writeFileSync(tempPath, `${JSON.stringify(file, null, 2)}\n`, { mode: 0o600 });
  try {
    chmodSync(tempPath, 0o600);
  } catch {
    // Best effort; not all filesystems honour it.
  }
  rmSync(path, { force: true });
  writeFileSync(path, readFileSync(tempPath), { mode: 0o600 });
  rmSync(tempPath, { force: true });
}

export function loadCredential(baseUrl: string): StoredCredential | null {
  return readFile().accounts[baseUrl] ?? null;
}

export function saveCredential(baseUrl: string, credential: StoredCredential): void {
  const file = readFile();
  file.accounts[baseUrl] = credential;
  writeAtomic(file);
}

export function clearCredential(baseUrl: string): boolean {
  const file = readFile();
  if (!(baseUrl in file.accounts)) return false;
  delete file.accounts[baseUrl];
  writeAtomic(file);
  return true;
}

/**
 * Resolve the key to use: explicit env wins (for CI), then the stored key.
 * EVALFLOW_TOKEN is the pre-device-flow variable, still honoured as a raw
 * bearer so existing configs keep working.
 */
export function resolveToken(baseUrl: string): { token: string; source: string } | null {
  const fromEnv = process.env.EVALFLOW_API_KEY?.trim();
  if (fromEnv) return { token: fromEnv, source: "EVALFLOW_API_KEY" };

  const legacy = process.env.EVALFLOW_TOKEN?.trim();
  if (legacy) return { token: legacy, source: "EVALFLOW_TOKEN" };

  const stored = loadCredential(baseUrl);
  if (stored?.access_token) return { token: stored.access_token, source: "stored" };

  return null;
}
