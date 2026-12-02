import { ApiProperty } from '@nestjs/swagger';

export class ApiErrorDetail {
  @ApiProperty({ description: 'Field or parameter name that caused the error', required: false })
  field?: string;

  @ApiProperty({ description: 'Detailed message explaining the specific failure' })
  message!: string;
}

export class ApiError {
  @ApiProperty({ description: 'Standard machine-readable error code', example: 'VALIDATION_ERROR' })
  code!: string;

  @ApiProperty({ description: 'Human-readable error description', example: 'Request validation failed' })
  message!: string;

  @ApiProperty({
    description: 'Array of specific error details',
    type: [ApiErrorDetail],
    required: false,
  })
  details?: ApiErrorDetail[];
}

export class ApiResponseEnvelope<T = unknown> {
  @ApiProperty({ description: 'Indicates if the request was successful', example: true })
  success!: boolean;

  @ApiProperty({ description: 'Payload returned on success', required: false })
  data?: T;

  @ApiProperty({ description: 'Error object returned on failure', required: false, type: () => ApiError })
  error?: ApiError;

  @ApiProperty({ description: 'Unique trace identifier for this request', example: 'req_123456789' })
  request_id!: string;

  @ApiProperty({ description: 'ISO 8601 UTC timestamp', example: '2026-11-21T12:00:00.000Z' })
  timestamp!: string;
}
