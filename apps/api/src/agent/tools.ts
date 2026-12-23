import type { Tool as McpTool } from "@modelcontextprotocol/sdk/types.js";
import type { BetaTool } from "./model";

export const CLARIFY_TOOL = "ask_clarifying_question";

/** Tools whose success changes the cart, so any pending preview no longer matches. */
export const CART_MUTATIONS = new Set(["add_to_cart", "update_cart_item", "clear_cart"]);

/**
 * Genie's tool list: the Twiggy MCP tools as the server describes them, with two changes made
 * in code, plus one local tool.
 * - place_order takes no arguments. The confirmation id lives in Genie's code, not in the
 *   model's context, so the model can neither invent one nor reuse one the user never approved.
 * - The descriptions say what the code enforces, so the model is not surprised by a refusal.
 */
export function genieTools(mcpTools: McpTool[]): BetaTool[] {
  const tools: BetaTool[] = mcpTools.map((t) => {
    const { $schema: _, ...schema } = t.inputSchema as Record<string, unknown>;
    const tool: BetaTool = {
      name: t.name,
      description: t.description ?? t.title ?? t.name,
      input_schema: { ...(schema as BetaTool["input_schema"]), type: "object" },
      eager_input_streaming: true,
    };
    if (t.name === "place_order") {
      tool.description =
        "Place the order from the latest preview_order. Takes no arguments: Genie's code holds the confirmation and checks that the user " +
        "replied with a clear yes after seeing the preview (and, above ₹2,000 or their budget, confirmed the amount a second time). " +
        "If it refuses, tell the user what is needed and end your turn.";
      tool.input_schema = { type: "object", properties: {}, additionalProperties: false };
    }
    if (t.name === "preview_order") {
      tool.description =
        "Validate and price the current cart. Nothing is ordered. Show the user the items, total, ETA and address, ask whether to place it, " +
        "and end your turn. Genie keeps the confirmation for place_order.";
    }
    if (t.name === "cancel_order") {
      tool.description += " Genie's code only allows this when the user's latest message asks to cancel.";
    }
    return tool;
  });

  tools.push({
    name: CLARIFY_TOOL,
    description:
      "Ask the user one short clarifying question, shown with tappable options. Use only when the answer changes what you would order " +
      "and no sensible default exists. Ends your turn; the user's reply arrives as this tool's result. At most one in a row.",
    input_schema: {
      type: "object",
      properties: {
        question: { type: "string", maxLength: 200, description: "One short question" },
        options: {
          type: "array",
          items: { type: "string", maxLength: 60 },
          minItems: 2,
          maxItems: 4,
          description: "2 to 4 short answers the user can tap",
        },
      },
      required: ["question", "options"],
      additionalProperties: false,
    },
    eager_input_streaming: true,
  });
  return tools;
}
