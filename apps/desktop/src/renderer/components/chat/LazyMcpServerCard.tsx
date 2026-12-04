import React, { lazy, Suspense } from "react";

const McpServerRequestComposerInner = lazy(() =>
  import("./McpServerCard").then((m) => ({ default: m.McpServerRequestComposer })),
);
const McpServerRequestReceiptInner = lazy(() =>
  import("./McpServerCard").then((m) => ({ default: m.McpServerRequestReceipt })),
);

type ComposerProps = React.ComponentPropsWithoutRef<typeof import("./McpServerCard").McpServerRequestComposer>;
type ReceiptProps = React.ComponentPropsWithoutRef<typeof import("./McpServerCard").McpServerRequestReceipt>;

/**
 * Lazy wrappers for the agent-raised MCP server cards.
 * Keeps `mcpCatalogueEntries.ts` (132 KB) out of `AgentChatPane`, `Work`,
 * `Bots`, and `CTO` until a chat actually displays an MCP server request.
 */
export function McpServerRequestComposer(props: ComposerProps) {
  return (
    <Suspense fallback={null}>
      <McpServerRequestComposerInner {...props} />
    </Suspense>
  );
}

export function McpServerRequestReceipt(props: ReceiptProps) {
  return (
    <Suspense fallback={null}>
      <McpServerRequestReceiptInner {...props} />
    </Suspense>
  );
}
