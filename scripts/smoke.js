import dotenv from "dotenv";
dotenv.config();
import fetch from "node-fetch";

const base = "http://localhost:3000";

async function req(method, path, body) {
  const res = await fetch(base + path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: res.status, data: json };
}

(async () => {
  const results = {};
  try {
    results.health = await req("GET", "/health");
    results.pg = await req("GET", "/health/pg");
    results.graph = await req("GET", "/health/graph");

    // Create users
    results.userAlice = await req("POST", "/users", {
      username: "alice_smoke",
    });
    results.userBob = await req("POST", "/users", { username: "bob_smoke" });

    const aliceId = results.userAlice.data?.user?.id;
    const bobId = results.userBob.data?.user?.id;

    // Follow (Alice follows Bob)
    results.follow = await req("POST", "/follow", {
      followerId: aliceId,
      followeeId: bobId,
    });

    // Bob creates post
    results.post = await req("POST", "/posts", {
      userId: bobId,
      content: "Post de teste smoke " + Date.now(),
    });

    // Timeline Alice
    results.timeline = await req("GET", "/timeline/" + aliceId);

    console.log("\nSMOKE TEST RESULT");
    for (const [k, v] of Object.entries(results)) {
      console.log(`\n=== ${k} (${v.status}) ===`);
      console.log(v.data);
    }

    // Basic assertions
    const ok =
      [results.health, results.pg].every((r) => r.status === 200) &&
      results.userAlice.status === 201 &&
      results.userBob.status === 201 &&
      results.follow.status === 201 &&
      results.post.status === 201 &&
      results.timeline.status === 200;

    if (!ok) {
      console.error("\n[smoke] FAILED");
      process.exit(1);
    } else {
      console.log("\n[smoke] SUCCESS");
      process.exit(0);
    }
  } catch (err) {
    console.error("Smoke test error:", err);
    process.exit(1);
  }
})();
