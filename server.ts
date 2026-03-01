import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { WebSocketServer, WebSocket } from "ws";

// --- WebSocket bridge to the Figma plugin UI ---
const PORT = 3055;
const HOST = "127.0.0.1";

const wss = new WebSocketServer({ host: HOST, port: PORT });
let pluginClient: WebSocket | null = null;

type Pending = {
  resolve: (value: any) => void;
  reject: (error: any) => void;
  timeout: NodeJS.Timeout;
};
const pending = new Map<string, Pending>();

function makeId() {
  return Math.random().toString(36).slice(2);
}

function sendToPlugin(action: string, args: unknown): Promise<any> {
  if (!pluginClient || pluginClient.readyState !== WebSocket.OPEN) {
    throw new Error(
      "Figma plugin not connected. Open Figma → Plugins → Development → MCP Figma Write Bridge."
    );
  }
  const id = makeId();
  const payload = JSON.stringify({ id, action, args });
  pluginClient.send(payload);

  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Plugin timeout waiting for "${action}" response.`));
    }, 15000);

    pending.set(id, { resolve, reject, timeout });
  });
}

wss.on("connection", (ws) => {
  pluginClient = ws;
  console.error(`[bridge] Plugin connected from ${ws.url ?? "ui.html"}`);


  ws.on("message", (raw) => {
    try {
      const msg = JSON.parse(raw.toString());
      const { replyTo, result, error } = msg;
      if (!replyTo) return;

      const p = pending.get(replyTo);
      if (!p) return;

      clearTimeout(p.timeout);
      pending.delete(replyTo);
      if (error) p.reject(new Error(error));
      else p.resolve(result);
    } catch (e) {
      console.error("[bridge] Bad message from plugin:", e);
    }
  });

  ws.on("close", () => {
    console.error("[bridge] Plugin disconnected");
    pluginClient = null;
  });
});

console.error(`[bridge] Waiting for plugin on ws://${HOST}:${PORT}`);

// --- MCP server with tools that forward to the plugin ---
const server = new McpServer({
  name: "figma-write-bridge",
  version: "0.1.0"
});

// Utility to register a tool quickly
function registerTool(
  name: string,
  schema: Record<string, z.ZodTypeAny>,
  description: string,
  action: string
) {
  server.registerTool(
    name,
    {
      title: name,
      description,
      inputSchema: schema
    },
    async (input: Record<string, unknown>) => {
      const result = await sendToPlugin(action, input);
      return {
        content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }],
        structuredContent: result
      };
    }
  );
}

// --- Creation Tools ---
registerTool(
  "create_frame",
  { name: z.string().optional(), width: z.number(), height: z.number(), x: z.number().optional(), y: z.number().optional() },
  "Create a frame with width/height and optional name/position. Returns { nodeId }.",
  "create_frame"
);

registerTool(
  "add_text",
  { text: z.string(), x: z.number().optional(), y: z.number().optional(), fontFamily: z.string().optional(), fontStyle: z.string().optional(), fontSize: z.number().optional() },
  "Add a text node. Defaults: fontFamily=Inter, fontStyle=Regular, fontSize=32. Returns { nodeId }.",
  "add_text"
);

registerTool(
  "create_rectangle",
  { width: z.number(), height: z.number(), hex: z.string().optional(), x: z.number().optional(), y: z.number().optional(), cornerRadius: z.number().optional() },
  "Create a rectangle with optional fill hex color, position, cornerRadius. Returns { nodeId }.",
  "create_rectangle"
);

registerTool(
  "create_ellipse",
  { width: z.number(), height: z.number(), hex: z.string().optional(), x: z.number().optional(), y: z.number().optional() },
  "Create an ellipse with optional fill hex color and position. Returns { nodeId }.",
  "create_ellipse"
);

registerTool(
  "create_line",
  { x: z.number().optional(), y: z.number().optional(), length: z.number(), rotation: z.number().optional(), strokeHex: z.string().optional(), strokeWeight: z.number().optional() },
  "Create a line with length, optional rotation, stroke color, weight. Returns { nodeId }.",
  "create_line"
);

// --- Find / Selection ---
registerTool(
  "find_nodes",
  { type: z.string().optional(), nameContains: z.string().optional(), within: z.string().optional() },
  "Find nodes by type (e.g. TEXT, FRAME, RECTANGLE) and/or name substring. Optional within=nodeId to scope search. Returns array of { id, type, name }.",
  "find_nodes"
);

registerTool(
  "get_selection",
  {},
  "Get currently selected nodes. Returns array of { id, type, name }.",
  "get_selection"
);

// --- Node Management ---
registerTool(
  "set_position",
  { nodeId: z.string(), x: z.number(), y: z.number() },
  "Move a node to absolute (x,y) position.",
  "set_position"
);

registerTool(
  "rename_node",
  { nodeId: z.string(), name: z.string() },
  "Rename a node.",
  "rename_node"
);

registerTool(
  "delete_node",
  { nodeId: z.string() },
  "Delete a node by ID.",
  "delete_node"
);

registerTool(
  "resize_node",
  { nodeId: z.string(), width: z.number(), height: z.number() },
  "Resize a node to new width/height.",
  "resize_node"
);

registerTool(
  "group_nodes",
  { nodeIds: z.array(z.string()), name: z.string().optional() },
  "Group the given node IDs into a single group.",
  "group_nodes"
);

// --- Styling ---
registerTool(
  "set_fill",
  { nodeId: z.string(), hex: z.string(), opacity: z.number().optional() },
  "Set solid fill color (hex like #0EA5E9) with optional opacity 0-1.",
  "set_fill"
);

registerTool(
  "set_stroke",
  { nodeId: z.string(), hex: z.string(), opacity: z.number().optional(), strokeWeight: z.number().optional(), strokeAlign: z.string().optional() },
  "Set stroke color, weight, and alignment (INSIDE, OUTSIDE, CENTER) on a node.",
  "set_stroke"
);

registerTool(
  "set_corner_radius",
  { nodeId: z.string(), radius: z.number().optional(), topLeft: z.number().optional(), topRight: z.number().optional(), bottomRight: z.number().optional(), bottomLeft: z.number().optional() },
  "Set corner radius (uniform or per-corner).",
  "set_corner_radius"
);

registerTool(
  "set_opacity",
  { nodeId: z.string(), opacity: z.number() },
  "Set node opacity (0-1).",
  "set_opacity"
);

registerTool(
  "add_effect",
  { nodeId: z.string(), type: z.string(), radius: z.number().optional(), spread: z.number().optional(), hex: z.string().optional(), opacity: z.number().optional(), offsetX: z.number().optional(), offsetY: z.number().optional() },
  "Add effect to a node. type: DROP_SHADOW, INNER_SHADOW, LAYER_BLUR, BACKGROUND_BLUR. For shadows: hex, opacity, offsetX, offsetY, radius, spread.",
  "add_effect"
);

registerTool(
  "clear_effects",
  { nodeId: z.string() },
  "Remove all effects from a node.",
  "clear_effects"
);

// --- Layout ---
registerTool(
  "set_auto_layout",
  { nodeId: z.string(), layoutMode: z.string().optional(), itemSpacing: z.number().optional(), paddingTop: z.number().optional(), paddingRight: z.number().optional(), paddingBottom: z.number().optional(), paddingLeft: z.number().optional(), primaryAxisAlignItems: z.string().optional(), counterAxisAlignItems: z.string().optional(), primaryAxisSizingMode: z.string().optional(), counterAxisSizingMode: z.string().optional() },
  "Set Auto Layout on a frame. layoutMode: HORIZONTAL or VERTICAL. SizingMode: FIXED or AUTO. AlignItems: MIN, CENTER, MAX, SPACE_BETWEEN.",
  "set_auto_layout"
);

// --- Text Styling ---
registerTool(
  "set_text_content",
  { nodeId: z.string(), text: z.string() },
  "Update text content of an existing text node.",
  "set_text_content"
);

registerTool(
  "set_text_style",
  { nodeId: z.string(), fontFamily: z.string().optional(), fontStyle: z.string().optional(), fontSize: z.number().optional(), lineHeight: z.number().optional(), letterSpacing: z.number().optional(), textAlignHorizontal: z.string().optional(), textAutoResize: z.string().optional() },
  "Set text styling: font, size, lineHeight, letterSpacing, alignment (LEFT, CENTER, RIGHT), autoResize (WIDTH_AND_HEIGHT, HEIGHT, NONE).",
  "set_text_style"
);

registerTool(
  "set_text_color",
  { nodeId: z.string(), hex: z.string(), opacity: z.number().optional() },
  "Set the fill color of a text node.",
  "set_text_color"
);

// --- Batch Properties ---
registerTool(
  "set_properties",
  { nodeId: z.string(), props: z.record(z.unknown()) },
  "Batch-set whitelisted properties on a node (x, y, opacity, visible, fills, strokes, layoutMode, itemSpacing, padding*, etc).",
  "set_properties"
);

// --- Variables (Design Tokens) ---
registerTool(
  "create_variable_collection",
  { name: z.string(), modes: z.array(z.string()).optional() },
  "Create a Figma variable collection with named modes (e.g. ['Light', 'Dark']). Returns { collectionId, modes: [{modeId, name}] }.",
  "create_variable_collection"
);

registerTool(
  "create_color_variable",
  { name: z.string(), collectionId: z.string(), modeValues: z.array(z.object({ modeId: z.string(), hex: z.string(), opacity: z.number().optional() })) },
  "Create a named color variable in a collection. modeValues: array of {modeId, hex, opacity?} to set the color per mode. Returns { variableId, name }.",
  "create_color_variable"
);

registerTool(
  "bind_variable_to_fill",
  { nodeId: z.string(), variableId: z.string() },
  "Bind a color variable to a node's fill so it uses the token name instead of a raw hex value.",
  "bind_variable_to_fill"
);

registerTool(
  "bind_variable_to_stroke",
  { nodeId: z.string(), variableId: z.string() },
  "Bind a color variable to a node's stroke so it uses the token name instead of a raw hex value.",
  "bind_variable_to_stroke"
);

registerTool(
  "set_explicit_variable_mode",
  { nodeId: z.string(), collectionId: z.string(), modeId: z.string() },
  "Set a frame to use a specific mode of a variable collection (e.g. set Dark mode so children resolve to Dark values).",
  "set_explicit_variable_mode"
);

registerTool(
  "reparent_node",
  { nodeId: z.string(), parentId: z.string() },
  "Move a node to be a child of another node (frame/group). Useful for making elements inherit a frame's variable mode.",
  "reparent_node"
);

registerTool(
  "list_variable_collections",
  {},
  "List all local variable collections with their modes and variable counts.",
  "list_variable_collections"
);

registerTool(
  "list_variables",
  { collectionId: z.string() },
  "List all variables in a collection with their IDs and names.",
  "list_variables"
);

registerTool(
  "get_node_info",
  { nodeId: z.string() },
  "Get a node's position, size, and type info.",
  "get_node_info"
);

registerTool(
  "offset_children",
  { parentId: z.string(), dx: z.number(), dy: z.number() },
  "Move all children of a frame by (dx, dy) offset. Useful after reparenting to fix positions.",
  "offset_children"
);

// Connect via stdio (VS Code will spawn this process)
const transport = new StdioServerTransport();
await server.connect(transport);
