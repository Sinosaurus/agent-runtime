import { All, Controller, NotFoundException, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { AppConfigService } from '@nova-cbb/config';
import { AppLogger, type LoggerApi } from '@nova-cbb/logger';
import type { Request, Response } from 'express';
import { McpServerFactory } from './mcp-server.factory';

/**
 * 对外 MCP Server Streamable HTTP 端点（默认挂载在 /api/mcp）。
 * @nova-cbb/platform-http 的 ApiResponseInterceptor 已自动放行 /mcp 路径，保持原生 JSON-RPC/SSE 协议格式。
 */
@ApiTags('mcp')
@ApiBearerAuth()
@Controller('mcp')
export class McpController {
  private readonly logger: LoggerApi;

  constructor(
    private readonly appConfig: AppConfigService,
    private readonly serverFactory: McpServerFactory,
    logger: AppLogger,
  ) {
    this.logger = logger.forContext(McpController.name);
  }

  @All()
  @ApiOperation({ summary: '对外 MCP Server Streamable HTTP 入口（JSON-RPC 2.0 / SSE）' })
  async handleMcp(@Req() req: Request, @Res() res: Response): Promise<void> {
    if (!this.appConfig.current.mcp.enabled) {
      throw new NotFoundException('MCP server is disabled');
    }

    const server = this.serverFactory.createServer();
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });

    res.on('close', () => {
      void transport.close();
      void server.close();
    });

    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      this.logger.error(error, 'MCP Streamable HTTP request failed');
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: { code: -32603, message: 'Internal MCP server error' },
          id: null,
        });
      }
    }
  }
}
