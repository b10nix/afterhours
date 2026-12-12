import 'dotenv/config';
import * as path from 'path';
import { DataSource, DataSourceOptions } from 'typeorm';
import { DOMAIN_ENTITIES } from './entities';

export const dataSourceOptions: DataSourceOptions = {
  type: 'postgres',
  url: process.env.DATABASE_URL || 'postgresql://afterhours:change_me@localhost:5432/afterhours_v2',
  entities: DOMAIN_ENTITIES,
  migrations: [path.join(__dirname, 'migrations', '[0-9]*-*{.ts,.js}')],
  synchronize: false,
  logging: process.env.NODE_ENV === 'development',
};

const AppDataSource = new DataSource(dataSourceOptions);
export default AppDataSource;
