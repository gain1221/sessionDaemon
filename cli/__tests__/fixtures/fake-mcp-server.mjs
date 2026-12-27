// 测试用最小 MCP stdio server：实现 initialize / tools/list / tools/call。
import { createInterface } from "node:readline";

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });

const TOOLS = [
  {
    name: "echo",
    description: "Echo the provided text",
    inputSchema: {
      type: "object",
      properties: { text: { type: "string" } },
      required: ["text"],
    },
  },
  {
    name: "env",
    description: "Return token from environment",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "fail",
    description: "Always fail",
    inputSchema: { type: "object", properties: {} },
  },
];

function Send(obj) {
  process.stdout.write(JSON.stringify(obj) + "\n");
}

rl.on("line", (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  const { id, method, params } = msg;
  if (method === "initialize") {
    Send({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "fake-mcp", version: "1.0.0" },
      },
    });
    return;
  }
  if (method === "notifications/initialized") return;
  if (method === "tools/list") {
    Send({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
    return;
  }
  if (method === "tools/call") {
    const name = params?.name;
    const args = params?.arguments || {};
    if (name === "echo") {
      Send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: `echo:${args.text}` }] } });
      return;
    }
    if (name === "env") {
      Send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: `token=${process.env.FAKE_MCP_TOKEN || ""}` }] } });
      return;
    }
    if (name === "fail") {
      Send({ jsonrpc: "2.0", id, result: { isError: true, content: [{ type: "text", text: "boom" }] } });
      return;
    }
    Send({ jsonrpc: "2.0", id, error: { code: -32601, message: `unknown tool ${name}` } });
    return;
  }
  if (id !== undefined) {
    Send({ jsonrpc: "2.0", id, error: { code: -32601, message: `unknown method ${method}` } });
  }
});
