import { Global, Module } from '@nestjs/common';
import { GlobalExceptionFilter } from './filters/http-exception.filter';
import { LoggingInterceptor } from './interceptors/logging.interceptor';
import { StructuredLogger } from './logging/logger.service';

@Global()
@Module({
  providers: [StructuredLogger, GlobalExceptionFilter, LoggingInterceptor],
  exports: [StructuredLogger, GlobalExceptionFilter, LoggingInterceptor],
})
export class CommonModule {}
