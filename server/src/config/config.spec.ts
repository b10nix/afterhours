import 'reflect-metadata';
import { validateEnvironment, Environment, LogLevel } from './env.validation';

describe('Configuration & Environment Validation', () => {
  const validBaseConfig: Record<string, unknown> = {
    NODE_ENV: 'development',
    PORT: '3000',
    HOST: '0.0.0.0',
    DATABASE_URL: 'postgresql://afterhours:secret@localhost:5432/afterhours_v2',
    DATA_DIR: './data',
    CACHE_DIR: './data/hot-cache',
    FLAC_DIR: './data/flac',
    TEMP_DIR: './data/temp',
    LOG_LEVEL: 'info',
    ENABLE_SWAGGER: 'true',
    CORS_ORIGINS: '*',
  };

  it('should successfully validate and transform valid environment variables', () => {
    const config = validateEnvironment(validBaseConfig);

    expect(config.NODE_ENV).toBe(Environment.Development);
    expect(config.PORT).toBe(3000);
    expect(typeof config.PORT).toBe('number');
    expect(config.HOST).toBe('0.0.0.0');
    expect(config.DATABASE_URL).toBe('postgresql://afterhours:secret@localhost:5432/afterhours_v2');
    expect(config.LOG_LEVEL).toBe(LogLevel.Info);
    expect(config.ENABLE_SWAGGER).toBe(true);
    expect(config.CORS_ORIGINS).toBe('*');
  });

  it('should apply defaults when optional variables are omitted', () => {
    const minimalConfig = {
      DATABASE_URL: 'postgresql://afterhours:secret@localhost:5432/afterhours_v2',
    };

    const config = validateEnvironment(minimalConfig);

    expect(config.NODE_ENV).toBe(Environment.Development);
    expect(config.PORT).toBe(3000);
    expect(config.HOST).toBe('0.0.0.0');
    expect(config.DATA_DIR).toBe('./data');
    expect(config.CACHE_DIR).toBe('./data/hot-cache');
    expect(config.FLAC_DIR).toBe('./data/flac');
    expect(config.TEMP_DIR).toBe('./data/temp');
    expect(config.LOG_LEVEL).toBe(LogLevel.Info);
    expect(config.ENABLE_SWAGGER).toBe(true); // default true in dev
  });

  it('should disable Swagger by default in production if not explicitly set', () => {
    const prodConfig = {
      NODE_ENV: 'production',
      DATABASE_URL: 'postgresql://afterhours:secret@localhost:5432/afterhours_v2',
    };

    const config = validateEnvironment(prodConfig);
    expect(config.NODE_ENV).toBe(Environment.Production);
    expect(config.ENABLE_SWAGGER).toBe(false);
  });

  it('should throw an error when DATABASE_URL is missing', () => {
    const invalidConfig = {
      NODE_ENV: 'development',
      PORT: '3000',
    };

    expect(() => validateEnvironment(invalidConfig)).toThrow(
      /Environment configuration validation failed[\s\S]*DATABASE_URL/,
    );
  });

  it('should throw an error when PORT is out of valid range', () => {
    const invalidPortConfig = {
      ...validBaseConfig,
      PORT: '70000',
    };

    expect(() => validateEnvironment(invalidPortConfig)).toThrow(
      /PORT: PORT must not be greater than 65535/,
    );
  });

  it('should throw an error when LOG_LEVEL is invalid', () => {
    const invalidLogLevelConfig = {
      ...validBaseConfig,
      LOG_LEVEL: 'verbose-all',
    };

    expect(() => validateEnvironment(invalidLogLevelConfig)).toThrow(
      /LOG_LEVEL: LOG_LEVEL must be one of the following values/,
    );
  });
});
