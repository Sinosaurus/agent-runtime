import { parseApplicationConfig, type AppConfigService } from '@nova-cbb/config';
import type { AgentService } from '../../agent/agent.service';
import type { BusinessService } from '../../business/business.service';
import { McpServerFactory } from '../mcp-server.factory';

describe('McpServerFactory', () => {
  it('creates an McpServer instance with multi-format document and comparison tools', () => {
    const config = { current: parseApplicationConfig({}) } as AppConfigService;
    const agentService = {
      extractDocument: jest.fn(),
      compareParsers: jest.fn(),
      locateInDocument: jest.fn(),
      getParseRun: jest.fn(),
    } as unknown as AgentService;
    const businessService = {
      queryDocumentContext: jest.fn(),
    } as unknown as BusinessService;

    const factory = new McpServerFactory(config, agentService, businessService);
    const server = factory.createServer();

    expect(server).toBeDefined();
  });
});
