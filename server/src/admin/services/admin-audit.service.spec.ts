import { AdminAuditService } from './admin-audit.service';

describe('AdminAuditService — GAP-07 Secret Redaction', () => {
  const repoMock: any = {
    create: jest.fn((x) => x),
    save: jest.fn(async (x) => x),
  };

  it('redacts arl, deezerArl, deezer_arl, nested credential objects, arrays, and inline secret strings while keeping safe metadata', async () => {
    const svc = new AdminAuditService(repoMock);
    const input = {
      actionNote: 'Verified provider status',
      earlyCheck: true,
      arl: 'secret_arl_1',
      deezerArl: 'secret_arl_2',
      deezer_arl: 'secret_arl_3',
      nested: {
        provider: 'deezer',
        deezerArl: 'nested_secret_arl',
        accessKey: 'r2_key_secret',
        cookie: 'SID=xyz',
        region: 'Singapore',
      },
      items: [
        { name: 'ok', arl: 'array_secret_arl', token: 'jwt_123' },
        'https://r2.example.com/bucket/track.m4a?X-Amz-Signature=supersecret',
        'Auth failed with arl=inline_arl_token; retry later',
      ],
    };

    const sanitized = svc.sanitizeMetadata(input);
    const serialized = JSON.stringify(sanitized);

    expect(sanitized.actionNote).toBe('Verified provider status');
    expect(sanitized.earlyCheck).toBe(true);
    expect(sanitized.arl).toBe('[REDACTED]');
    expect(sanitized.deezerArl).toBe('[REDACTED]');
    expect(sanitized.deezer_arl).toBe('[REDACTED]');
    expect((sanitized.nested as any).provider).toBe('deezer');
    expect((sanitized.nested as any).region).toBe('Singapore');
    expect((sanitized.nested as any).deezerArl).toBe('[REDACTED]');
    expect((sanitized.nested as any).accessKey).toBe('[REDACTED]');
    expect((sanitized.nested as any).cookie).toBe('[REDACTED]');
    expect((sanitized.items as any[])[0]).toEqual({
      name: 'ok',
      arl: '[REDACTED]',
      token: '[REDACTED]',
    });
    expect((sanitized.items as any[])[1]).toBe(
      'https://r2.example.com/bucket/track.m4a?[REDACTED]',
    );
    expect((sanitized.items as any[])[2]).toBe(
      'Auth failed with arl=[REDACTED]; retry later',
    );
    expect(serialized).not.toContain('secret_arl_1');
    expect(serialized).not.toContain('secret_arl_2');
    expect(serialized).not.toContain('secret_arl_3');
    expect(serialized).not.toContain('nested_secret_arl');
    expect(serialized).not.toContain('array_secret_arl');
    expect(serialized).not.toContain('supersecret');
    expect(serialized).not.toContain('inline_arl_token');
  });
});
