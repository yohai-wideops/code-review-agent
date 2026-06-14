import { Env, PRContext } from "../../../../shared/types";
import { getScopedTokenFromEnv } from "../../../../shared/utils/github";

export async function checkIsStale(env: Env, ctx: PRContext): Promise<boolean> {
  const token = await getScopedTokenFromEnv(env, ctx.installationId, ctx.repoId);

  // Get current tree sha
  const resp = await fetch(
    `https://api.github.com/repos/${ctx.owner}/${ctx.repo}/git/trees/${ctx.headSha}`,
    {
      headers: {
        Authorization: `token ${token}`,
        Accept: "application/vnd.github.v3+json",
        "User-Agent": "Cloudflare-Code-Review-Agent",
      },
    }
  );

  if (!resp.ok) {
    throw new Error(`Failed to fetch tree: ${await resp.text()}`);
  }

  const data: any = await resp.json();
  const currentTreeSha = data.sha;

  // Get manifest
  let manifest: any = null;
  try {
    manifest = await env.REVIEW_KV.get(`repo-index/${ctx.owner}/${ctx.repo}/manifest.json`, "json");
  } catch (e) {
    // Ignore
  }

  if (!manifest || manifest.active_tree_sha !== currentTreeSha) {
    return true;
  }

  return false;
}

export async function enqueueIndex(env: Env, ctx: PRContext): Promise<void> {
  const token = await getScopedTokenFromEnv(env, ctx.installationId, ctx.repoId);

  // For MVP, we'll just fetch the tree recursively and enqueue blobs.
  // Streaming tarball is complex in a simple script without a full tar parser.
  // Let's implement tree fetch and enqueue blobs.
  const resp = await fetch(
    `https://api.github.com/repos/${ctx.owner}/${ctx.repo}/git/trees/${ctx.headSha}?recursive=1`,
    {
      headers: {
        Authorization: `token ${token}`,
        Accept: "application/vnd.github.v3+json",
        "User-Agent": "Cloudflare-Code-Review-Agent",
      },
    }
  );

  if (!resp.ok) {
    throw new Error(`Failed to fetch tree: ${await resp.text()}`);
  }

  const data: any = await resp.json();
  const shadowPrefix = `repo-index/${ctx.owner}/${ctx.repo}/shadow-${ctx.headSha}`;

  let count = 0;
  for (const item of data.tree) {
    if (item.type === "blob") {
      // Basic filtering
      if (item.path.includes("node_modules/") || item.path.includes("dist/") || item.path.endsWith(".lock")) {
        continue;
      }

      await env.INDEX_QUEUE.send({
        shadowPrefix,
        filePath: item.path,
        sha: item.sha,
        ctx
      });
      count++;
    }
  }

  // Initialize the DO lock with the expected count
  const id = env.INDEX_LOCK.idFromName(`${ctx.owner}/${ctx.repo}`);
  const stub = env.INDEX_LOCK.get(id);
  await stub.fetch(`http://do/init?count=${count}&headSha=${ctx.headSha}`);
}

export async function awaitIndexReady(env: Env, ctx: PRContext): Promise<void> {
  const id = env.INDEX_LOCK.idFromName(`${ctx.owner}/${ctx.repo}`);
  const stub = env.INDEX_LOCK.get(id);
  
  // Polling loop
  for (let i = 0; i < 60; i++) {
    const resp = await stub.fetch(`http://do/status?headSha=${ctx.headSha}`);
    const status = await resp.text();
    if (status === "ready") return;
    
    // Wait 5 seconds
    await new Promise(resolve => setTimeout(resolve, 5000));
  }
  throw new Error("Index timeout");
}
