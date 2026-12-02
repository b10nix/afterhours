import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsUUID } from 'class-validator';

export class TransferHostDto {
  @ApiProperty({
    description: 'User ID of the member to transfer host privileges to',
    example: '7e31e28b-95d9-4594-944f-65b45fbb9719',
  })
  @IsUUID()
  @IsNotEmpty()
  targetUserId!: string;
}
