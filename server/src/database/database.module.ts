import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DOMAIN_ENTITIES } from './entities';

@Module({
  imports: [
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        type: 'postgres',
        url: config.get<string>('database.url'),
        entities: DOMAIN_ENTITIES,
        synchronize: false, // MANDATORY: Never use automatic schema synchronization
        migrationsRun: false,
        logging: config.get<string>('env') === 'development',
      }),
    }),
    TypeOrmModule.forFeature(DOMAIN_ENTITIES),
  ],
  exports: [TypeOrmModule],
})
export class DatabaseModule {}
