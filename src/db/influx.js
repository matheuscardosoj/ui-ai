import { InfluxDB, Point } from "@influxdata/influxdb-client";
import fs from "fs";
import path from "path";

function clean(v = "") {
  const trimmed = v.trim();
  if (
    (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
    (trimmed.startsWith('"') && trimmed.endsWith('"'))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

let attemptedManualLoad = false;
function ensureEnvLoaded() {
  const needed = [
    "INFLUX_URL",
    "INFLUX_TOKEN",
    "INFLUX_ORG",
    "INFLUX_BUCKET",
  ].filter((k) => !process.env[k]);
  if (!needed.length || attemptedManualLoad) return;
  attemptedManualLoad = true;
  try {
    const envPath = path.join(process.cwd(), ".env");
    if (fs.existsSync(envPath)) {
      const text = fs.readFileSync(envPath, "utf8");
      text.split(/\r?\n/).forEach((line) => {
        const m = line.match(
          /^[ \t]*([A-Za-z_][A-Za-z0-9_]*)[ \t]*=[ \t]*(.*)$/
        );
        if (!m) return;
        const key = m[1];
        let val = m[2].trim();
        // drop inline comments
        const hashPos = val.indexOf(" #");
        if (hashPos !== -1) val = val.slice(0, hashPos).trim();
        val = clean(val);
        if (!process.env[key]) process.env[key] = val;
      });
      console.log("[influx] manual .env parse applied", {
        INFLUX_URL: !!process.env.INFLUX_URL,
        INFLUX_TOKEN: !!process.env.INFLUX_TOKEN,
        INFLUX_ORG: !!process.env.INFLUX_ORG,
        INFLUX_BUCKET: !!process.env.INFLUX_BUCKET,
      });
    }
  } catch (e) {
    console.log("[influx] manual parse error", e.message);
  }
}

function currentConfig() {
  ensureEnvLoaded();
  return {
    url: clean(process.env.INFLUX_URL || ""),
    token: clean(process.env.INFLUX_TOKEN || ""),
    org: clean(process.env.INFLUX_ORG || ""),
    bucket: clean(process.env.INFLUX_BUCKET || ""),
  };
}

export function influxEnabled() {
  const { url, token, org, bucket } = currentConfig();
  const ok = !!(url && token && org && bucket);
  if (!ok) {
    console.log("[influx] disabled - missing:", {
      hasUrl: !!url,
      hasToken: !!token,
      hasOrg: !!org,
      hasBucket: !!bucket,
    });
  }
  return ok;
}

let client;
let writeApi;
let queryApi;

function getClient() {
  const { url, token } = currentConfig();
  if (!influxEnabled()) return null;
  if (!client) client = new InfluxDB({ url, token });
  return client;
}

function getWriteApi() {
  if (!influxEnabled()) return null;
  const { org, bucket } = currentConfig();
  if (!writeApi) writeApi = getClient().getWriteApi(org, bucket, "ns");
  return writeApi;
}

function getQueryApi() {
  if (!influxEnabled()) return null;
  const { org } = currentConfig();
  if (!queryApi) queryApi = getClient().getQueryApi(org);
  return queryApi;
}

// Non-throwing helper to write a measurement. Returns true if queued.
export function writeEvent(measurement, tags = {}, fields = {}, timestamp) {
  try {
    const w = getWriteApi();
    if (!w) return false;
    const point = new Point(measurement);
    // Tags
    for (const [k, v] of Object.entries(tags)) {
      if (v === undefined || v === null) continue;
      point.tag(k, String(v));
    }
    // Fields (Influx requires at least one field)
    let hasField = false;
    for (const [k, v] of Object.entries(fields)) {
      if (v === undefined || v === null) continue;
      if (typeof v === "number") point.floatField(k, v);
      else if (typeof v === "boolean") point.booleanField(k, v);
      else point.stringField(k, String(v));
      hasField = true;
    }
    if (!hasField) point.intField("count", 1);
    if (timestamp) point.timestamp(timestamp);
    w.writePoint(point);
    return true;
  } catch {
    return false;
  }
}

export async function flushInflux() {
  try {
    if (writeApi) await writeApi.flush();
  } catch {
    // ignore flush errors
  }
}

export async function checkInflux() {
  if (!influxEnabled())
    return {
      ok: false,
      error: "disabled",
      missing: {
        url: !process.env.INFLUX_URL,
        token: !process.env.INFLUX_TOKEN,
        org: !process.env.INFLUX_ORG,
        bucket: !process.env.INFLUX_BUCKET,
      },
    };
  try {
    writeEvent(
      "health",
      { source: "api" },
      { ok: 1, node_env: process.env.NODE_ENV || "dev" }
    );
    await flushInflux();
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e?.message || String(e) };
  }
}

// Query counts of events grouped by 'event' tag in given range (e.g. -1h, -24h)
export async function queryEventCounts(range = "-1h") {
  if (!influxEnabled()) return { enabled: false, events: [] };
  const q = getQueryApi();
  const { bucket } = currentConfig();
  const flux = `from(bucket: "${bucket}")
    |> range(start: ${range.startsWith("-") ? range : "-1h"})
    |> filter(fn: (r) => r._measurement == "social_events")
    |> keep(columns: ["_time","event","_value","_field"])
    |> group(columns: ["event"])
    |> count()`;
  const rows = [];
  try {
    await q.collectRows(flux).then((res) => {
      for (const r of res) {
        rows.push(r);
      }
    });
    // Map to simpler structure { event, count }
    const mapped = rows
      .filter((r) => r.event)
      .map((r) => ({ event: r.event, count: r._value }))
      .sort((a, b) => b.count - a.count);
    return { enabled: true, range, events: mapped };
  } catch (e) {
    return { enabled: true, range, error: e.message, events: [] };
  }
}

// Query top users by posts created in range
export async function queryTopPosters(range = "-1h", limit = 10) {
  if (!influxEnabled()) return { enabled: false, users: [] };
  const q = getQueryApi();
  const { bucket } = currentConfig();
  const flux = `from(bucket: "${bucket}")
    |> range(start: ${range.startsWith("-") ? range : "-1h"})
    |> filter(fn: (r) => r._measurement == "social_events" and r.event == "post_created")
    |> group(columns: ["userId"])
    |> count()
    |> sort(columns: ["_value"], desc: true)
    |> limit(n: ${limit})`;
  const rows = [];
  try {
    await q.collectRows(flux).then((res) => rows.push(...res));
    const mapped = rows
      .filter((r) => r.userId)
      .map((r) => ({ userId: r.userId, posts: r._value }))
      .sort((a, b) => b.posts - a.posts);
    return { enabled: true, range, users: mapped };
  } catch (e) {
    return { enabled: true, range, error: e.message, users: [] };
  }
}

export function getInfluxConfig() {
  return currentConfig();
}
