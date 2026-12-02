import { StructuredLogger } from './logger.service';

describe('StructuredLogger Secret Redaction', () => {
  let logger: StructuredLogger;
  let stdoutWriteSpy: jest.SpyInstance;
  let stderrWriteSpy: jest.SpyInstance;

  beforeEach(() => {
    logger = new StructuredLogger();
    stdoutWriteSpy = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
    stderrWriteSpy = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
  });

  afterEach(() => {
    stdoutWriteSpy.mockRestore();
    stderrWriteSpy.mockRestore();
  });

  it('should redact Telegram Bot tokens from text', () => {
    const raw = 'Connected to bot with token 712345678:AAHk1_xyzABCdefGHIjklMNOpqrsTUVwxyz12 successfully';
    const redacted = StructuredLogger.redact(raw);

    expect(redacted).not.toContain('712345678:AAHk1_xyzABCdefGHIjklMNOpqrsTUVwxyz12');
    expect(redacted).toContain('[BOT_TOKEN_REDACTED]');
  });

  it('should redact passwords from PostgreSQL connection strings', () => {
    const raw = 'Connected to postgresql://afterhours:super_secret_pw@localhost:5432/afterhours_v2';
    const redacted = StructuredLogger.redact(raw);

    expect(redacted).not.toContain('super_secret_pw');
    expect(redacted).toBe('Connected to postgresql://afterhours:[REDACTED]@localhost:5432/afterhours_v2');
  });

  it('should redact Bearer JWT tokens', () => {
    const raw = 'Incoming auth Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTYifQ.signature123456';
    const redacted = StructuredLogger.redact(raw);

    expect(redacted).not.toContain('signature123456');
    expect(redacted).toContain('Bearer [JWT_REDACTED]');
  });

  it('should redact standalone JWT tokens', () => {
    const raw = 'Received token: eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTYifQ.signature123456 in body';
    const redacted = StructuredLogger.redact(raw);

    expect(redacted).not.toContain('signature123456');
    expect(redacted).toContain('[JWT_REDACTED]');
  });

  it('should redact sensitive query and cookie keys', () => {
    const raw = 'Request params: initData=query_id%3D12345&hash=abcdef0123456789&cookie=session_id_9988';
    const redacted = StructuredLogger.redact(raw);

    expect(redacted).toContain('initData=[REDACTED]');
    expect(redacted).toContain('hash=[REDACTED]');
    expect(redacted).toContain('cookie=[REDACTED]');
  });

  it('should redact sensitive JSON keys', () => {
    const raw = '{"user":"john","password":"plaintext_password_here","auth_secret":"secret_val"}';
    const redacted = StructuredLogger.redact(raw);

    expect(redacted).not.toContain('plaintext_password_here');
    expect(redacted).not.toContain('secret_val');
    expect(redacted).toContain('"password":"[REDACTED]"');
    expect(redacted).toContain('"auth_secret":"[REDACTED]"');
  });

  it('should output structured JSON with level, context, and timestamp on log()', () => {
    logger.log('Server started successfully', 'Bootstrap');

    expect(stdoutWriteSpy).toHaveBeenCalled();
    const output = stdoutWriteSpy.mock.calls[0][0];
    const parsed = JSON.parse(output.trim());

    expect(parsed.level).toBe('info');
    expect(parsed.message).toBe('Server started successfully');
    expect(parsed.context).toBe('Bootstrap');
    expect(parsed.timestamp).toBeDefined();
  });

  it('should route errors to stderr and include error level', () => {
    logger.error('Database connection failed', undefined, 'DatabaseModule');

    expect(stderrWriteSpy).toHaveBeenCalled();
    const output = stderrWriteSpy.mock.calls[0][0];
    const parsed = JSON.parse(output.trim());

    expect(parsed.level).toBe('error');
    expect(parsed.message).toBe('Database connection failed');
    expect(parsed.context).toBe('DatabaseModule');
  });
});
