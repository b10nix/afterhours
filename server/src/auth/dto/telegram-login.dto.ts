import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString } from 'class-validator';

export class TelegramLoginDto {
  @ApiProperty({
    description: 'Raw Telegram WebApp initData query string received from Telegram.WebApp.initData',
    example: 'query_id=AAHdF6IQAAAAAN0XohDhrP_Q&user=%7B%22id%22%3A987654321%2C%22first_name%22%3A%22Alex%22%7D&auth_date=1700000000&hash=abcdef...',
  })
  @IsString()
  @IsNotEmpty()
  initData!: string;
}
