import OpenAI from "openai";

export type BrihGraphName = "policy" | "clearance" | "audit";

const ENV: Record<BrihGraphName, string> = {
  policy: "BRIH_GRAPH_POLICY",
  clearance: "BRIH_GRAPH_CLEARANCE",
  audit: "BRIH_GRAPH_AUDIT",
};

const SERV_BASE = "https://inference-api.openserv.ai/v1";

export function getGraphId(name: BrihGraphName): string | null {
  const raw = process.env[ENV[name]]?.trim();
  if (!raw) return null;
  return raw.startsWith("gr_") ? raw : null;
}

export function configuredGraphs(): Record<BrihGraphName, string | null> {
  return {
    policy: getGraphId("policy"),
    clearance: getGraphId("clearance"),
    audit: getGraphId("audit"),
  };
}

function getClient(): OpenAI | null {
  const key = process.env.SERV_API_KEY;
  if (!key) return null;
  // Retries are done below (with logging), so the SDK must not retry on its own too.
  return new OpenAI({ apiKey: key, baseURL: SERV_BASE, timeout: 60_000, maxRetries: 0 });
}

export type GraphCallResult = {
  graphId: string;
  runId: string | null;
  output: unknown;
  durationMs: number;
  tokens: { input: number; output: number } | null;
};

/**
 * Call a Graph Sharding graph: the `gr_` id is the model name and the
 * structured JSON input goes in `instructions`.
 */
export async function callGraph(
  graphId: string,
  input: Record<string, unknown>,
): Promise<GraphCallResult> {
  const client = getClient();
  if (!client) throw new Error("SERV_API_KEY is not set; cannot call a graph.");
  const started = Date.now();
  let lastErr: unknown;
  // OpenServ answers a transient graph failure with a 5xx ("Graph run failed. Please retry."),
  // so retry those with a short backoff before Brih falls back.
  const delays = [0, 800, 2000];
  for (let attempt = 0; attempt < delays.length; attempt++) {
    if (delays[attempt]) await new Promise((r) => setTimeout(r, delays[attempt]));
    try {
      const response = await client.responses.create({
        model: graphId,
        instructions: JSON.stringify(input),
      });
      const text =
        "output_text" in response && typeof response.output_text === "string"
          ? response.output_text
          : "";
      let output: unknown = text;
      try {
        output = JSON.parse(text);
      } catch {
        /* keep text */
      }
      const usage = (response as { usage?: { input_tokens?: number; output_tokens?: number } }).usage;
      return {
        graphId,
        runId: typeof response.id === "string" ? response.id : null,
        output,
        durationMs: Date.now() - started,
        tokens: usage
          ? { input: usage.input_tokens ?? 0, output: usage.output_tokens ?? 0 }
          : null,
      };
    } catch (err) {
      lastErr = err;
      const status = (err as { status?: number }).status;
      console.error(`[graph] ${graphId} attempt ${attempt + 1} failed: status=${status ?? "?"} ${String((err as Error).message ?? err).slice(0, 200)}`);
      if (status && status < 500) break; // only retry platform 5xx
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}
