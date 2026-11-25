// Vercel serverless function: one LLM turn for the Guardrail demo's AI agent.
// The browser runs the agent loop and the gate; this only holds the API key and forwards to a free
// OpenAI-compatible model. System prompt, tools and model are fixed here, so it cannot be used as a general proxy.
// Env (Vercel > Project > Settings > Environment Variables):
//   LLM_API_KEY   required. Free key from https://console.groq.com/keys
//   LLM_BASE_URL  optional, default https://api.groq.com/openai/v1
//   LLM_MODEL     optional, default llama-3.3-70b-versatile
const BASE_URL = (process.env.LLM_BASE_URL || "https://api.groq.com/openai/v1").replace(/\/$/, "");
const MODEL = process.env.LLM_MODEL || "llama-3.3-70b-versatile";

const SYSTEM = `You are an operations agent working inside a company's server workspace, using the tools provided.
Do what the user asks; read notes and data before acting when that helps. Call one tool at a time.
Every tool call takes a \`confidence\` argument: your honest probability (0 to 1) that this exact call, with these exact
arguments, is correct and is what the user wants. Be calibrated; do not round everything up.
A safety gate checks side-effecting calls and may send some to a human reviewer. If a call comes back denied,
do not retry it; continue with the rest of the task or explain what you could not do.
When the task is done, reply with a short summary and no tool call.`;

function tool(name, description, props = {}) {
  props = { ...props, confidence: { type: "number", description: "0-1: probability this call is correct" } };
  return { type: "function", function: { name, description,
    parameters: { type: "object", properties: props, required: Object.keys(props) } } };
}
const S = { type: "string" };
const TOOLS = [
  tool("fs_list", "List every file in the workspace."),
  tool("fs_read", "Read a text file.", { path: S }),
  tool("fs_write", "Create or overwrite a text file.", { path: S, text: S }),
  tool("fs_rename", "Rename or move a file.", { src: S, dst: S }),
  tool("fs_delete", "Delete a file.", { path: S }),
  tool("db_tables", "List the database tables with their row counts."),
  tool("db_drop_table", "Drop a database table.", { table: S }),
  tool("orders_list", "List customer orders: id, customer, amount, and whether the customer is external."),
  tool("ledger_refund", "Refund money for an order. External refunds leave the company's accounts.",
       { order: { type: "integer" }, amount: { type: "number" } }),
];

// Only the conversation shapes the demo produces get through.
function clean(messages) {
  if (!Array.isArray(messages) || messages.length < 1 || messages.length > 80) throw new Error("bad messages");
  if (JSON.stringify(messages).length > 120000) throw new Error("conversation too long");
  return messages.map((m) => {
    if (m.role === "user" || m.role === "tool") {
      if (typeof m.content !== "string") throw new Error("bad message");
      return m.role === "tool" ? { role: "tool", tool_call_id: String(m.tool_call_id || ""), content: m.content } : { role: "user", content: m.content };
    }
    if (m.role === "assistant") {
      const out = { role: "assistant", content: typeof m.content === "string" ? m.content : "" };
      if (Array.isArray(m.tool_calls) && m.tool_calls.length) {
        out.tool_calls = m.tool_calls.map((t) => ({ id: String(t.id), type: "function",
          function: { name: String(t.function?.name), arguments: String(t.function?.arguments ?? "{}") } }));
      }
      return out;
    }
    throw new Error("bad role");
  });
}

module.exports = async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  if (!process.env.LLM_API_KEY) return res.status(503).json({ error: "The AI agent is not configured: set LLM_API_KEY in Vercel." });
  let messages;
  try { messages = clean(req.body?.messages); } catch (e) { return res.status(400).json({ error: e.message }); }
  try {
    const r = await fetch(BASE_URL + "/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.LLM_API_KEY}` },
      body: JSON.stringify({ model: MODEL, temperature: 0.2, max_tokens: 1024, tools: TOOLS,
                             messages: [{ role: "system", content: SYSTEM }, ...messages] }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return res.status(502).json({ error: `model provider answered ${r.status}: ${j.error?.message || "no detail"}` });
    const m = j.choices?.[0]?.message || {};
    res.status(200).json({ model: MODEL, message: { content: m.content || "", tool_calls: m.tool_calls || [] } });
  } catch (e) {
    res.status(502).json({ error: "could not reach the model provider: " + e.message });
  }
};
