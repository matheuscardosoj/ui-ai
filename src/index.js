import dotenv from "dotenv";
import fs from "fs";
import path from "path";
// Carrega variáveis .env ANTES de importar módulos que usam process.env
const rootEnvPath = path.join(process.cwd(), ".env");
dotenv.config();
// Se após o primeiro load faltar INFLUX_URL, tenta carga explícita pelo caminho absoluto.
if (!process.env.INFLUX_URL && fs.existsSync(rootEnvPath)) {
  dotenv.config({ path: rootEnvPath, override: false });
}
// Log inicial das variáveis INFLUX_* (não imprime token completo)
console.log("[startup] INFLUX_URL=", process.env.INFLUX_URL || "<empty>");
console.log("[startup] INFLUX_TOKEN present=", !!process.env.INFLUX_TOKEN);
console.log("[startup] INFLUX_ORG=", process.env.INFLUX_ORG || "<empty>");
console.log("[startup] INFLUX_BUCKET=", process.env.INFLUX_BUCKET || "<empty>");

import express from "express";
import { checkPostgres, pool } from "./db/postgres.js";
import { checkGraph, getGraphDriver } from "./db/graph.js";
// 'path' já importado acima; remover import duplicado
import { fileURLToPath } from "url";
import bcrypt from "bcryptjs";
import {
  writeEvent,
  checkInflux,
  influxEnabled,
  queryEventCounts,
  queryTopPosters,
  getInfluxConfig,
} from "./db/influx.js";

const app = express();
app.use(express.json());
// Serve UI estática simples em /app
app.use("/app", express.static("public"));

// Healthcheck
app.get("/health", (req, res) => {
  res.json({ status: "ok", env: process.env.NODE_ENV || "development" });
});

// Postgres health check
app.get("/health/pg", async (req, res) => {
  try {
    const result = await checkPostgres();
    res.json({ status: "ok", postgres: result });
  } catch (err) {
    res.status(500).json({ status: "error", error: err.message });
  }
});

// Graph (Memgraph) health check
app.get("/health/graph", async (req, res) => {
  try {
    const result = await checkGraph();
    res.json({ status: "ok", graph: result });
  } catch (err) {
    res.status(500).json({ status: "error", error: err.message });
  }
});

// Influx health check
app.get("/health/influx", async (req, res) => {
  try {
    const result = await checkInflux();
    if (!result.ok)
      return res.status(500).json({ status: "error", influx: result });
    res.json({
      status: "ok",
      influx: result,
      enabled: influxEnabled(),
      config: getInfluxConfig(),
    });
  } catch (err) {
    res.status(500).json({ status: "error", error: err.message });
  }
});

// Debug Influx env (mask token)
app.get("/debug/influx-env", (req, res) => {
  const cfg = getInfluxConfig();
  res.json({
    enabled: influxEnabled(),
    url: cfg.url,
    org: cfg.org,
    bucket: cfg.bucket,
    tokenPresent: !!cfg.token,
    tokenPrefix: cfg.token ? cfg.token.slice(0, 6) + "..." : null,
  });
});

// Extended Influx env + process.cwd debug
app.get("/debug/influx-full", (req, res) => {
  const cfg = getInfluxConfig();
  const rawEntries = Object.entries(process.env).filter(([k]) =>
    k.startsWith("INFLUX_")
  );
  res.json({
    cwd: process.cwd(),
    enabled: influxEnabled(),
    config: {
      ...cfg,
      token: cfg.token ? cfg.token.slice(0, 10) + "..." : null,
    },
    rawEnv: rawEntries.reduce((acc, [k, v]) => {
      acc[k] = k === "INFLUX_TOKEN" ? (v ? v.slice(0, 10) + "..." : v) : v;
      return acc;
    }, {}),
  });
});

// Metrics: counts per event & top posters
app.get("/metrics/events", async (req, res) => {
  if (!influxEnabled())
    return res.status(503).json({ error: "influx disabled" });
  const range = req.query.range || "-1h"; // e.g. -24h, -7d
  try {
    const counts = await queryEventCounts(range);
    const top = await queryTopPosters(range, Number(req.query.limit) || 10);
    res.json({
      range,
      counts: counts.events,
      topPosters: top.users,
      errors: { countsError: counts.error, topError: top.error },
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Serve login page on root
const __dirname = path.dirname(fileURLToPath(import.meta.url));
app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "..", "public", "login.html"));
});

// Register user: { username, password }
app.post("/users", async (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password)
    return res.status(400).json({ error: "username and password required" });
  try {
    const password_hash = await bcrypt.hash(password, 10);
    const result = await pool.query(
      "INSERT INTO users (username, password_hash) VALUES ($1, $2) RETURNING id, username, created_at",
      [username, password_hash]
    );
    const user = result.rows[0];
    // Influx event (best-effort)
    writeEvent(
      "social_events",
      { event: "register", userId: user.id },
      {
        username: user.username,
      }
    );
    // Graph node
    const driver = getGraphDriver();
    const session = driver.session();
    try {
      await session.run("MERGE (u:User {id: $id}) SET u.username = $username", {
        id: String(user.id),
        username: user.username,
      });
    } finally {
      await session.close();
    }
    res.status(201).json({ user });
  } catch (err) {
    if (err.code === "23505") {
      return res.status(409).json({ error: "username already exists" });
    }
    res.status(500).json({ error: err.message });
  }
});

// Login: { username, password }
app.post("/auth/login", async (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password)
    return res.status(400).json({ error: "username and password required" });
  try {
    const result = await pool.query(
      "SELECT id, username, password_hash FROM users WHERE username = $1 LIMIT 1",
      [username]
    );
    if (result.rows.length === 0)
      return res.status(404).json({ error: "user not found" });
    const row = result.rows[0];
    if (!row.password_hash)
      return res.status(404).json({ error: "user not found" }); // legacy user without password
    const ok = await bcrypt.compare(password, row.password_hash);
    if (!ok) return res.status(401).json({ error: "invalid credentials" });
    const user = { id: row.id, username: row.username };
    // Influx event (best-effort)
    writeEvent(
      "social_events",
      { event: "login", userId: user.id },
      { count: 1 }
    );
    res.json({ user });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get user basic info
app.get("/users/:id", async (req, res) => {
  const { id } = req.params;
  try {
    const result = await pool.query(
      "SELECT id, username, created_at, updated_at FROM users WHERE id = $1",
      [id]
    );
    if (result.rows.length === 0)
      return res.status(404).json({ error: "not found" });
    res.json({ user: result.rows[0] });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// List users (simple listing to discover ids)
// List users; optional viewer param adds followed boolean
app.get("/users", async (req, res) => {
  const viewer = req.query.viewer; // id do usuário atual (opcional)
  try {
    const usersResult = await pool.query(
      "SELECT id, username, created_at FROM users ORDER BY id ASC LIMIT 200"
    );
    let users = usersResult.rows;
    if (viewer) {
      // Buscar seguidos pelo viewer via grafo
      let followedSet = new Set();
      try {
        const driver = getGraphDriver();
        const session = driver.session();
        try {
          const result = await session.run(
            "MATCH (:User {id: $id})-[:FOLLOWS]->(b:User) RETURN b.id as id",
            { id: String(viewer) }
          );
          followedSet = new Set(
            result.records
              .map((r) => Number(r.get("id")))
              .filter((n) => !Number.isNaN(n))
          );
        } finally {
          await session.close();
        }
      } catch (e) {
        // Se grafo indisponível, simplesmente não marca seguidos
      }
      users = users.map((u) => ({
        ...u,
        followed: followedSet.has(u.id),
        isViewer: String(u.id) === String(viewer),
      }));
    }
    res.json({ users });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Follow: { followerId, followeeId }
app.post("/follow", async (req, res) => {
  const { followerId, followeeId } = req.body || {};
  if (!followerId || !followeeId)
    return res
      .status(400)
      .json({ error: "followerId and followeeId required" });
  if (String(followerId) === String(followeeId))
    return res.status(400).json({ error: "cannot follow self" });
  try {
    // Ensure both users exist in Postgres
    const result = await pool.query(
      "SELECT id FROM users WHERE id = ANY($1::bigint[])",
      [[followerId, followeeId]]
    );
    if (result.rows.length !== 2)
      return res.status(404).json({ error: "user not found" });
    // Influx event (best-effort)
    writeEvent(
      "social_events",
      { event: "follow" },
      {
        followerId: Number(followerId),
        followeeId: Number(followeeId),
      }
    );
    // Graph relationship
    const driver = getGraphDriver();
    const session = driver.session();
    try {
      await session.run(
        "MERGE (a:User {id: $a}) MERGE (b:User {id: $b}) MERGE (a)-[:FOLLOWS]->(b)",
        { a: String(followerId), b: String(followeeId) }
      );
    } finally {
      await session.close();
    }
    res.status(201).json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Create post: { userId, content }
app.post("/posts", async (req, res) => {
  const { userId, content } = req.body || {};
  if (!userId || !content)
    return res.status(400).json({ error: "userId and content required" });
  try {
    const user = await pool.query("SELECT id FROM users WHERE id = $1", [
      userId,
    ]);
    if (user.rows.length === 0)
      return res.status(404).json({ error: "user not found" });
    const result = await pool.query(
      "INSERT INTO posts (user_id, content) VALUES ($1, $2) RETURNING id, user_id, content, created_at",
      [userId, content]
    );
    const post = result.rows[0];
    // Influx event (best-effort)
    writeEvent(
      "social_events",
      { event: "post_created", userId },
      {
        postId: Number(post.id),
        content_len: Number(content?.length || 0),
      }
    );
    // Mirror Post to Memgraph (best-effort)
    try {
      const driver = getGraphDriver();
      const session = driver.session();
      try {
        await session.run(
          "MERGE (u:User {id: $uid}) MERGE (p:Post {id: $pid}) SET p.userId = $uid, p.created_at = $created",
          {
            uid: String(userId),
            pid: String(post.id),
            created: String(post.created_at),
          }
        );
      } finally {
        await session.close();
      }
    } catch (e) {
      // ignore graph errors
    }
    res.status(201).json({ post });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Timeline: get posts from followed users + own posts
app.get("/timeline/:userId", async (req, res) => {
  const { userId } = req.params;
  try {
    const driver = getGraphDriver();
    const session = driver.session();
    let followedIds = [];
    try {
      const result = await session.run(
        "MATCH (:User {id: $id})-[:FOLLOWS]->(b:User) RETURN b.id as id",
        { id: String(userId) }
      );
      followedIds = result.records
        .map((r) => Number(r.get("id")))
        .filter((n) => !Number.isNaN(n));
    } finally {
      await session.close();
    }
    const ids = [Number(userId), ...followedIds];
    const posts = await pool.query(
      `SELECT 
         p.id,
         p.user_id,
         p.content,
         p.created_at,
         u.username,
         COALESCE((SELECT COUNT(*) FROM post_likes pl WHERE pl.post_id = p.id),0) AS like_count,
         COALESCE((SELECT COUNT(*) FROM post_comments pc WHERE pc.post_id = p.id),0) AS comment_count,
         EXISTS(SELECT 1 FROM post_likes pl2 WHERE pl2.post_id = p.id AND pl2.user_id = $2) AS liked
       FROM posts p 
       JOIN users u ON u.id = p.user_id 
       WHERE p.user_id = ANY($1::bigint[]) 
       ORDER BY p.created_at DESC 
       LIMIT 50`,
      [ids, Number(userId)]
    );
    res.json({ posts: posts.rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Like a post
app.post("/posts/:id/like", async (req, res) => {
  const { id } = req.params;
  const { userId } = req.body || {};
  if (!userId) return res.status(400).json({ error: "userId required" });
  try {
    await pool.query(
      "INSERT INTO post_likes (post_id, user_id) VALUES ($1, $2) ON CONFLICT (post_id, user_id) DO NOTHING",
      [id, userId]
    );
    // Influx event (best-effort)
    writeEvent(
      "social_events",
      { event: "like" },
      {
        postId: Number(id),
        userId: Number(userId),
      }
    );
    // Mirror like to Memgraph (best-effort)
    try {
      const driver = getGraphDriver();
      const session = driver.session();
      try {
        await session.run(
          "MERGE (u:User {id: $uid}) MERGE (p:Post {id: $pid}) MERGE (u)-[:LIKES]->(p)",
          { uid: String(userId), pid: String(id) }
        );
      } finally {
        await session.close();
      }
    } catch (e) {
      // ignore graph errors
    }
    const r = await pool.query(
      "SELECT COUNT(*)::int AS like_count FROM post_likes WHERE post_id = $1",
      [id]
    );
    res.status(201).json({ ok: true, like_count: r.rows[0].like_count });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Unlike a post
app.post("/posts/:id/unlike", async (req, res) => {
  const { id } = req.params;
  const { userId } = req.body || {};
  if (!userId) return res.status(400).json({ error: "userId required" });
  try {
    await pool.query(
      "DELETE FROM post_likes WHERE post_id = $1 AND user_id = $2",
      [id, userId]
    );
    // Influx event (best-effort)
    writeEvent(
      "social_events",
      { event: "unlike" },
      {
        postId: Number(id),
        userId: Number(userId),
      }
    );
    // Mirror unlike to Memgraph (best-effort)
    try {
      const driver = getGraphDriver();
      const session = driver.session();
      try {
        await session.run(
          "MATCH (u:User {id: $uid})-[r:LIKES]->(p:Post {id: $pid}) DELETE r",
          { uid: String(userId), pid: String(id) }
        );
      } finally {
        await session.close();
      }
    } catch (e) {
      // ignore graph errors
    }
    const r = await pool.query(
      "SELECT COUNT(*)::int AS like_count FROM post_likes WHERE post_id = $1",
      [id]
    );
    res.json({ ok: true, like_count: r.rows[0].like_count });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// List comments for a post
app.get("/posts/:id/comments", async (req, res) => {
  const { id } = req.params;
  try {
    const r = await pool.query(
      `SELECT c.id, c.post_id, c.user_id, c.content, c.created_at, u.username 
       FROM post_comments c JOIN users u ON u.id = c.user_id 
       WHERE c.post_id = $1 ORDER BY c.created_at ASC LIMIT 100`,
      [id]
    );
    res.json({ comments: r.rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Create a comment
app.post("/posts/:id/comments", async (req, res) => {
  const { id } = req.params;
  const { userId, content } = req.body || {};
  if (!userId || !content)
    return res.status(400).json({ error: "userId and content required" });
  try {
    const exists = await pool.query("SELECT 1 FROM posts WHERE id = $1", [id]);
    if (exists.rows.length === 0)
      return res.status(404).json({ error: "post not found" });
    const r = await pool.query(
      "INSERT INTO post_comments (post_id, user_id, content) VALUES ($1, $2, $3) RETURNING id, post_id, user_id, content, created_at",
      [id, userId, content]
    );
    const comment = r.rows[0];
    // Influx event (best-effort)
    writeEvent(
      "social_events",
      { event: "comment" },
      {
        postId: Number(id),
        userId: Number(userId),
        commentId: Number(comment.id),
        content_len: Number(content?.length || 0),
      }
    );
    // Mirror comment relation to Memgraph (best-effort)
    try {
      const driver = getGraphDriver();
      const session = driver.session();
      try {
        await session.run(
          "MERGE (u:User {id: $uid}) MERGE (p:Post {id: $pid}) MERGE (u)-[c:COMMENTED {id: $cid}]->(p) SET c.created_at = $created",
          {
            uid: String(userId),
            pid: String(id),
            cid: String(comment.id),
            created: String(comment.created_at),
          }
        );
      } finally {
        await session.close();
      }
    } catch (e) {
      // ignore graph errors
    }
    res.status(201).json({ comment });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Unfollow: { followerId, followeeId }
app.post("/unfollow", async (req, res) => {
  const { followerId, followeeId } = req.body || {};
  if (!followerId || !followeeId)
    return res
      .status(400)
      .json({ error: "followerId and followeeId required" });
  try {
    const driver = getGraphDriver();
    const session = driver.session();
    try {
      await session.run(
        "MATCH (a:User {id: $a})-[r:FOLLOWS]->(b:User {id: $b}) DELETE r",
        { a: String(followerId), b: String(followeeId) }
      );
    } finally {
      await session.close();
    }
    // Influx event (best-effort)
    writeEvent(
      "social_events",
      { event: "unfollow" },
      {
        followerId: Number(followerId),
        followeeId: Number(followeeId),
      }
    );
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Relations summary: following and followers
app.get("/relations/:userId", async (req, res) => {
  const { userId } = req.params;
  try {
    const driver = getGraphDriver();
    const session = driver.session();
    let followingIds = [],
      followerIds = [];
    try {
      const res1 = await session.run(
        "MATCH (:User {id: $id})-[:FOLLOWS]->(b:User) RETURN b.id as id",
        { id: String(userId) }
      );
      followingIds = res1.records
        .map((r) => Number(r.get("id")))
        .filter((n) => !Number.isNaN(n));
      const res2 = await session.run(
        "MATCH (a:User)-[:FOLLOWS]->(:User {id: $id}) RETURN a.id as id",
        { id: String(userId) }
      );
      followerIds = res2.records
        .map((r) => Number(r.get("id")))
        .filter((n) => !Number.isNaN(n));
    } finally {
      await session.close();
    }
    // Enriquecer com usernames a partir do Postgres
    const followingUsers = followingIds.length
      ? (
          await pool.query(
            "SELECT id, username FROM users WHERE id = ANY($1::bigint[])",
            [followingIds]
          )
        ).rows
      : [];
    const followerUsers = followerIds.length
      ? (
          await pool.query(
            "SELECT id, username FROM users WHERE id = ANY($1::bigint[])",
            [followerIds]
          )
        ).rows
      : [];
    res.json({ userId, following: followingUsers, followers: followerUsers });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// List posts by a specific user (profile posts)
app.get("/users/:id/posts", async (req, res) => {
  const { id } = req.params;
  try {
    const posts = await pool.query(
      "SELECT p.id, p.user_id, p.content, p.created_at, u.username FROM posts p JOIN users u ON u.id = p.user_id WHERE p.user_id = $1 ORDER BY p.created_at DESC LIMIT 50",
      [id]
    );
    res.json({ posts: posts.rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// People suggestions: users not followed yet by the given user
app.get("/suggestions/:userId", async (req, res) => {
  const { userId } = req.params;
  let followedIds = [];
  let graphOk = true;
  try {
    const driver = getGraphDriver();
    const session = driver.session();
    try {
      const result = await session.run(
        "MATCH (:User {id: $id})-[:FOLLOWS]->(b:User) RETURN b.id as id",
        { id: String(userId) }
      );
      followedIds = result.records
        .map((r) => Number(r.get("id")))
        .filter((n) => !Number.isNaN(n));
    } finally {
      await session.close();
    }
  } catch (e) {
    graphOk = false;
    followedIds = [];
  }

  try {
    const r = await pool.query(
      "SELECT id, username, created_at FROM users WHERE id <> $1 AND NOT (id = ANY($2::bigint[])) ORDER BY created_at DESC LIMIT 20",
      [userId, followedIds]
    );
    res.json({ suggestions: r.rows, graph: graphOk ? "ok" : "unavailable" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

const BASE_PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || "0.0.0.0";
const AUTO_PORT = process.env.AUTO_PORT === "1"; // set AUTO_PORT=1 para fallback automático

function startServer(port, attempt = 0) {
  const server = app.listen(port, HOST, () => {
    console.log(
      `[server] listening on http://${HOST}:${port} pid=${
        process.pid
      } cwd=${process.cwd()} attempts=${attempt}`
    );
    try {
      const envStat = fs.existsSync(rootEnvPath)
        ? `present (size=${fs.statSync(rootEnvPath).size} bytes)`
        : "missing";
      console.log(`[server] .env file: ${envStat}`);
    } catch (e) {
      console.log(`[server] .env check error: ${e.message}`);
    }
  });
  server.on("error", (err) => {
    if (err.code === "EADDRINUSE") {
      console.error(
        `[server] port ${port} em uso${AUTO_PORT ? ", tentando fallback" : ""}`
      );
      if (AUTO_PORT && attempt < 10) {
        const next = port + 1;
        console.log(`[server] tentando porta ${next}`);
        startServer(next, attempt + 1);
      } else {
        console.error(
          `[server] abortando. Para habilitar fallback automático defina AUTO_PORT=1 (tentativas: ${attempt})`
        );
        process.exit(1);
      }
    } else {
      console.error(`[server] erro inesperado no listen: ${err.message}`);
      process.exit(1);
    }
  });
}

startServer(BASE_PORT);
