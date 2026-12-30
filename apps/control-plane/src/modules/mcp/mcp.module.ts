import { Module } from '@nestjs/common';
import { AgentModule } from '../agent/agent.module';
import { BusinessModule } from '../business/business.module';
import { McpController } from './mcp.controller';
import { McpServerFactory } from './mcp-server.factory';

/**
 * 对外 MCP Server 模块：与 REST Controller 平行，仅做协议暴露，
 * 通过 Nest DI 注入 AgentModule 与 BusinessModule。
 */
@Module({
  imports: [AgentModule, BusinessModule],
  controllers: [McpController],
  providers: [McpServerFactory],
  exports: [McpServerFactory],
})
export class McpModule {}
