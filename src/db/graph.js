import neo4j from "neo4j-driver";

// Memgraph normalmente roda sem autenticação local.
// Variáveis de ambiente permitem habilitar auth / criptografia se necessário.
const host = process.env.GRAPH_HOST || "localhost";
const port = process.env.GRAPH_PORT || "7687"; // Porta padrão Bolt
const user = process.env.GRAPH_USER || null; // Se vazio, sem auth
const password = process.env.GRAPH_PASSWORD || null;
const encrypted =
  (process.env.GRAPH_ENCRYPT || "false").toLowerCase() === "true";

const uri = `bolt://${host}:${port}`;
// Cria token de auth apenas se user definido
const authToken = user ? neo4j.auth.basic(user, password || "") : undefined;

let driver; // singleton

export function getGraphDriver() {
  if (!driver) {
    driver = neo4j.driver(uri, authToken || undefined, {
      encrypted: encrypted ? "ENCRYPTION_ON" : "ENCRYPTION_OFF",
    });
  }
  return driver;
}

// Health check simples para Memgraph
export async function checkGraph() {
  try {
    const d = getGraphDriver();
    const session = d.session();
    try {
      const res = await session.run("RETURN 1 AS ok");
      const ok = res.records[0]?.get("ok") === 1;
      return { ok };
    } finally {
      await session.close();
    }
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

export async function closeGraph() {
  if (driver) {
    await driver.close();
    driver = null;
  }
}

// Helper opcional para executar uma query genérica (debug)
export async function runGraphQuery(cypher, params = {}) {
  const d = getGraphDriver();
  const session = d.session();
  try {
    const res = await session.run(cypher, params);
    return res.records.map((r) => r.toObject());
  } finally {
    await session.close();
  }
}
