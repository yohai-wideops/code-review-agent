import { GitHubAppEnv } from "../types";
import { getGitHubAppCredentials } from "./github-creds";

export type CheckStatus = "in_progress" | "completed" | "failure";

export async function postCheckRun(
  token: string,
  owner: string,
  repo: string,
  headSha: string,
  status: CheckStatus
) {
  const body =
    status === "in_progress"
      ? { name: "AI Code Review", head_sha: headSha, status: "in_progress" }
      : status === "completed"
      ? {
          name: "AI Code Review",
          head_sha: headSha,
          status: "completed",
          conclusion: "neutral",
          completed_at: new Date().toISOString(),
        }
      : {
          name: "AI Code Review",
          head_sha: headSha,
          status: "completed",
          conclusion: "failure",
          output: {
            title: "Review pipeline failed",
            summary: "Check Worker logs for details.",
          },
        };

  const resp = await fetch(`https://api.github.com/repos/${owner}/${repo}/check-runs`, {
    method: "POST",
    headers: {
      Authorization: `token ${token}`,
      Accept: "application/vnd.github.v3+json",
      "User-Agent": "Cloudflare-Code-Review-Agent",
    },
    body: JSON.stringify(body),
  });

  if (!resp.ok) {
    console.error(`Failed to post check run: ${await resp.text()}`);
  }
}

export interface PRFile {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  changes: number;
  patch?: string;
}

export async function getPRFiles(
  token: string,
  owner: string,
  repo: string,
  prNumber: number,
  baseSha: string,
  headSha: string
): Promise<PRFile[]> {
  const headers = {
    Authorization: `token ${token}`,
    Accept: "application/vnd.github.v3+json",
    "User-Agent": "Cloudflare-Code-Review-Agent",
  };

  // Try compare endpoint first
  const compareResp = await fetch(
    `https://api.github.com/repos/${owner}/${repo}/compare/${baseSha}...${headSha}`,
    { headers }
  );

  if (!compareResp.ok) {
    throw new Error(`Failed to compare commits: ${await compareResp.text()}`);
  }

  const data: any = await compareResp.json();

  // Detect truncation
  if (data.files?.length >= 300 || data.status === "ahead") {
    return paginatePRFiles(token, owner, repo, prNumber);
  }

  return data.files;
}

async function paginatePRFiles(
  token: string,
  owner: string,
  repo: string,
  prNumber: number
): Promise<PRFile[]> {
  const headers = {
    Authorization: `token ${token}`,
    Accept: "application/vnd.github.v3+json",
    "User-Agent": "Cloudflare-Code-Review-Agent",
  };

  const files: PRFile[] = [];
  let page = 1;

  while (true) {
    const resp = await fetch(
      `https://api.github.com/repos/${owner}/${repo}/pulls/${prNumber}/files?per_page=100&page=${page}`,
      { headers }
    );

    if (!resp.ok) {
      throw new Error(`Failed to fetch PR files page ${page}: ${await resp.text()}`);
    }

    const batch: PRFile[] = await resp.json();
    if (!batch.length) break;
    files.push(...batch);
    page++;
  }

  return files;
}

export async function postReviewComments(
  token: string,
  owner: string,
  repo: string,
  prNumber: number,
  headSha: string,
  body: string,
  comments: { path: string; position?: number; line?: number; body: string }[]
) {
  const resp = await fetch(
    `https://api.github.com/repos/${owner}/${repo}/pulls/${prNumber}/reviews`,
    {
      method: "POST",
      headers: {
        Authorization: `token ${token}`,
        Accept: "application/vnd.github.v3+json",
        "User-Agent": "Cloudflare-Code-Review-Agent",
      },
      body: JSON.stringify({
        commit_id: headSha,
        event: "COMMENT",
        body,
        comments,
      }),
    }
  );

  if (!resp.ok) {
    throw new Error(`Failed to post review: ${await resp.text()}`);
  }
}

export async function verifySignature(

  secret: string,
  signature: string,
  body: string
): Promise<boolean> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"]
  );

  const sigHex = signature.replace("sha256=", "");
  const sigBytes = new Uint8Array(sigHex.length / 2);
  for (let i = 0; i < sigHex.length; i += 2) {
    sigBytes[i / 2] = parseInt(sigHex.substring(i, i + 2), 16);
  }

  return await crypto.subtle.verify("HMAC", key, sigBytes, enc.encode(body));
}

export async function getScopedTokenFromEnv(
  env: GitHubAppEnv,
  installationId: number,
  repoId: number
): Promise<string> {
  const { appId, privateKey } = await getGitHubAppCredentials(env);
  return getScopedToken(appId, privateKey, installationId, repoId);
}

export async function getScopedToken(
  appId: string,
  privateKey: string,
  installationId: number,
  repoId: number
): Promise<string> {
  const jwt = await generateGitHubJWT(appId, privateKey);
  
  const resp = await fetch(
    `https://api.github.com/app/installations/${installationId}/access_tokens`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${jwt}`,
        Accept: "application/vnd.github.v3+json",
        "User-Agent": "Cloudflare-Code-Review-Agent",
      },
      body: JSON.stringify({ repository_ids: [repoId] }),
    }
  );

  if (!resp.ok) {
    throw new Error(`Failed to get scoped token: ${await resp.text()}`);
  }

  const data: any = await resp.json();
  return data.token;
}

// Minimal JWT generation for GitHub App (supports PKCS#8 and PKCS#1 RSA PEM)
async function generateGitHubJWT(appId: string, privateKeyPem: string): Promise<string> {
  let binaryDer = pemToDer(privateKeyPem);

  // Web Crypto importKey expects PKCS#8; GitHub often ships PKCS#1 RSA keys
  if (privateKeyPem.includes("BEGIN RSA PRIVATE KEY")) {
    binaryDer = new Uint8Array(wrapPkcs1InPkcs8(binaryDer));
  }

  const key = await crypto.subtle.importKey(
    "pkcs8",
    binaryDer as unknown as BufferSource,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"]
  );

  const header = { alg: "RS256", typ: "JWT" };
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    iat: now - 60,
    exp: now + 10 * 60,
    iss: appId,
  };

  const encodedHeader = btoa(JSON.stringify(header)).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
  const encodedPayload = btoa(JSON.stringify(payload)).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
  const dataToSign = `${encodedHeader}.${encodedPayload}`;

  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    new TextEncoder().encode(dataToSign)
  );

  const encodedSignature = btoa(String.fromCharCode(...new Uint8Array(signature)))
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");

  return `${dataToSign}.${encodedSignature}`;
}

function pemToDer(pem: string): Uint8Array {
  const base64 = pem
    .replace(/-----BEGIN [A-Z ]+-----/g, "")
    .replace(/-----END [A-Z ]+-----/g, "")
    .replace(/\s/g, "");
  const binaryDerString = atob(base64);
  const binaryDer = new Uint8Array(binaryDerString.length);
  for (let i = 0; i < binaryDerString.length; i++) {
    binaryDer[i] = binaryDerString.charCodeAt(i);
  }
  return binaryDer;
}

function encodeDerLength(length: number): Uint8Array {
  if (length < 128) return new Uint8Array([length]);
  const bytes: number[] = [];
  let n = length;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return new Uint8Array([0x80 | bytes.length, ...bytes]);
}

function wrapPkcs1InPkcs8(pkcs1: Uint8Array): Uint8Array {
  const oid = new Uint8Array([
    0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86,
    0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00,
  ]);
  const version = new Uint8Array([0x02, 0x01, 0x00]);

  const octetLen = encodeDerLength(pkcs1.length);
  const octetString = new Uint8Array([0x04, ...octetLen, ...pkcs1]);

  const inner = new Uint8Array(version.length + oid.length + octetString.length);
  inner.set(version, 0);
  inner.set(oid, version.length);
  inner.set(octetString, version.length + oid.length);

  const seqLen = encodeDerLength(inner.length);
  return new Uint8Array([0x30, ...seqLen, ...inner]);
}
