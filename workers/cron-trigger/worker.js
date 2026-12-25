export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(triggerGitHubUpdate(env));
  },

  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/run") {
      const result = await triggerGitHubUpdate(env);
      return new Response(JSON.stringify(result, null, 2), {
        status: result.ok ? 200 : 500,
        headers: { "Content-Type": "application/json; charset=utf-8" }
      });
    }
    return new Response("MovieStream Daily Cron Worker is active. Use /run to test.", { status: 200 });
  }
};

async function triggerGitHubUpdate(env) {
  if (!env.GH_TOKEN) {
    return { ok: false, error: "Missing GH_TOKEN secret" };
  }

  const res = await fetch(
    "https://api.github.com/repos/ittest5455-test/movie/actions/workflows/daily_update.yml/dispatches",
    {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${env.GH_TOKEN}`,
        "Accept": "application/vnd.github+json",
        "User-Agent": "MovieStream-Cron-Worker",
        "X-GitHub-Api-Version": "2022-11-28",
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ ref: "main" })
    }
  );

  if (res.status === 204) {
    return { ok: true, status: 204, message: "Triggered daily_update.yml on main" };
  }
  const text = await res.text();
  return { ok: false, status: res.status, error: text };
}
