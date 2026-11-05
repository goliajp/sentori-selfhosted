type ToolHandler = (args: Record<string, unknown>, ctx: McpCtx) => Promise<unknown>;
type ToolDef = {
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
    handler: ToolHandler;
    annotations?: {
        readOnlyHint: boolean;
        destructiveHint: boolean;
        openWorldHint: boolean;
    };
};
type McpCtx = {
    apiUrl: string;
    token: string;
    signal?: AbortSignal;
};
/** Run the MCP server over stdio. Returns when stdin closes. */
export declare function runMcpServer(ctx: McpCtx): Promise<void>;
export declare function buildTools(): ToolDef[];
export {};
//# sourceMappingURL=mcp.d.ts.map