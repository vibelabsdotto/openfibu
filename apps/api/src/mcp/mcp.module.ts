import { Module } from '@nestjs/common';
import { McpApi } from './api';
import { McpController } from './mcp.controller';
import { McpRequests } from './requests';

@Module({ controllers: [McpController], providers: [McpApi, McpRequests] })
export class McpModule {}
