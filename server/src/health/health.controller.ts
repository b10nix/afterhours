import { Controller, Get, HttpStatus, Res } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { FastifyReply } from 'fastify';
import { HealthService } from './health.service';

@ApiTags('Health')
@Controller('health')
export class HealthController {
  constructor(private readonly healthService: HealthService) {}

  @Get()
  @ApiOperation({ summary: 'Comprehensive health status check' })
  @ApiResponse({ status: 200, description: 'Service is healthy or degraded' })
  @ApiResponse({ status: 503, description: 'Service is experiencing critical failures (e.g. database disconnected)' })
  async getHealth(@Res() res: FastifyReply): Promise<void> {
    const health = await this.healthService.getFullHealth();
    const httpStatus = health.status === 'error' ? HttpStatus.SERVICE_UNAVAILABLE : HttpStatus.OK;
    res.status(httpStatus).send(health);
  }

  @Get('live')
  @ApiOperation({ summary: 'Liveness probe (process is running; independent of dependencies)' })
  @ApiResponse({ status: 200, description: 'Process is alive' })
  async getLiveness(@Res() res: FastifyReply): Promise<void> {
    const liveness = await this.healthService.checkLiveness();
    res.status(HttpStatus.OK).send(liveness);
  }

  @Get('ready')
  @ApiOperation({ summary: 'Readiness probe (verifies database and storage readiness)' })
  @ApiResponse({ status: 200, description: 'Service is ready to handle traffic' })
  @ApiResponse({ status: 503, description: 'Service is not ready to receive traffic' })
  async getReadiness(@Res() res: FastifyReply): Promise<void> {
    const readiness = await this.healthService.checkReadiness();
    const httpStatus = readiness.isReady ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE;
    res.status(httpStatus).send(readiness);
  }
}
