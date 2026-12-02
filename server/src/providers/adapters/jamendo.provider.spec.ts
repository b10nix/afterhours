import { ConfigService } from '@nestjs/config';
import { JamendoProvider } from './jamendo.provider';

describe('JamendoProvider', () => {
  it('is disabled when JAMENDO_CLIENT_ID is absent', () => {
    delete process.env.JAMENDO_CLIENT_ID;
    const configService = { get: jest.fn().mockReturnValue(null) } as unknown as ConfigService;
    const provider = new JamendoProvider(configService);

    expect(provider.isEnabled()).toBe(false);
  });

  it('is enabled when JAMENDO_CLIENT_ID is present in environment', () => {
    process.env.JAMENDO_CLIENT_ID = 'test_client_id_123';
    const configService = { get: jest.fn().mockReturnValue('test_client_id_123') } as unknown as ConfigService;
    const provider = new JamendoProvider(configService);

    expect(provider.isEnabled()).toBe(true);
    delete process.env.JAMENDO_CLIENT_ID;
  });
});
