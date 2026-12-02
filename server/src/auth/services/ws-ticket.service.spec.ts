import { WsTicketService } from './ws-ticket.service';
import { ConfigService } from '@nestjs/config';
import { Repository } from 'typeorm';
import { WsTicket } from '../../database/entities';
import * as crypto from 'crypto';

describe('WsTicketService', () => {
  let service: WsTicketService;
  let mockRepo: Partial<Repository<WsTicket>>;
  let mockConfigService: Partial<ConfigService>;
  const mockTicketsDb = new Map<string, any>();

  beforeEach(() => {
    mockTicketsDb.clear();

    mockConfigService = {
      get: jest.fn((key: string, defaultValue?: any) => {
        if (key === 'auth.wsTicketExpiresInSec') return 60;
        return defaultValue;
      }),
    };

    mockRepo = {
      create: jest.fn((dto?: any) => ({
        id: crypto.randomUUID(),
        ...dto,
        createdAt: new Date(),
      })) as any,
      save: jest.fn(async (entity: any) => {
        mockTicketsDb.set(entity.ticketHash, { ...entity });
        return entity;
      }),
      findOne: jest.fn(async (options: any) => {
        const hash = options.where?.ticketHash;
        return mockTicketsDb.get(hash) || null;
      }),
      createQueryBuilder: jest.fn(() => {
        let setValues: any = {};
        let whereHash: string | null = null;
        let isConsumedCheck: boolean | null = null;
        let nowCheck: Date | null = null;

        const qb: any = {
          update: jest.fn().mockReturnThis(),
          set: jest.fn((vals: any) => {
            setValues = vals;
            return qb;
          }),
          where: jest.fn((clause: string, params: any) => {
            whereHash = params.ticketHash;
            return qb;
          }),
          andWhere: jest.fn((clause: string, params?: any) => {
            if (clause.includes('is_consumed = false')) {
              isConsumedCheck = false;
            }
            if (clause.includes('expires_at > :now')) {
              nowCheck = params.now;
            }
            return qb;
          }),
          returning: jest.fn().mockReturnThis(),
          execute: jest.fn(async () => {
            if (!whereHash) return { raw: [] };
            const existing = mockTicketsDb.get(whereHash);
            if (!existing) return { raw: [] };
            if (isConsumedCheck === false && existing.isConsumed === true) {
              return { raw: [] };
            }
            if (nowCheck && existing.expiresAt <= nowCheck) {
              return { raw: [] };
            }

            // Atomic update simulation
            existing.isConsumed = true;
            existing.consumedAt = new Date();
            mockTicketsDb.set(whereHash, existing);

            return {
              raw: [
                {
                  id: existing.id,
                  user_id: existing.userId,
                  session_id: existing.sessionId,
                  expires_at: existing.expiresAt,
                },
              ],
            };
          }),
        };
        return qb;
      }),
    };

    service = new WsTicketService(
      mockRepo as Repository<WsTicket>,
      mockConfigService as ConfigService,
    );
  });

  it('should successfully issue a cryptographic single-use ticket', async () => {
    const userId = crypto.randomUUID();
    const sessionId = crypto.randomUUID();

    const result = await service.createTicket(userId, sessionId);

    expect(result.ticket).toBeDefined();
    expect(result.ticket.length).toBe(64); // 32 bytes hex
    expect(result.expiresInSec).toBe(60);
    expect(result.expiresAt.getTime()).toBeGreaterThan(Date.now());
    expect(mockRepo.save).toHaveBeenCalled();
  });

  it('should successfully consume a valid ticket on first attempt', async () => {
    const userId = crypto.randomUUID();
    const sessionId = crypto.randomUUID();
    const { ticket } = await service.createTicket(userId, sessionId);

    const consumption = await service.consumeTicket(ticket);

    expect(consumption.valid).toBe(true);
    expect(consumption.userId).toBe(userId);
    expect(consumption.sessionId).toBe(sessionId);
  });

  it('should reject a second consumption attempt (single-use enforcement)', async () => {
    const userId = crypto.randomUUID();
    const { ticket } = await service.createTicket(userId);

    const firstAttempt = await service.consumeTicket(ticket);
    expect(firstAttempt.valid).toBe(true);

    const secondAttempt = await service.consumeTicket(ticket);
    expect(secondAttempt.valid).toBe(false);
    expect(secondAttempt.error).toBe('Ticket already consumed');
  });

  it('should reject forged or non-existent tickets', async () => {
    const consumption = await service.consumeTicket('random_forged_ticket_1234567890');

    expect(consumption.valid).toBe(false);
    expect(consumption.error).toBe('Invalid ticket');
  });

  it('should reject expired tickets', async () => {
    const userId = crypto.randomUUID();
    const rawTicket = 'expired_ticket_test_1234567890abcdef';
    const ticketHash = crypto.createHash('sha256').update(rawTicket).digest('hex');

    // Store expired ticket in mock db
    mockTicketsDb.set(ticketHash, {
      id: crypto.randomUUID(),
      ticketHash,
      userId,
      isConsumed: false,
      expiresAt: new Date(Date.now() - 5000), // 5 seconds in past
    });

    const consumption = await service.consumeTicket(rawTicket);
    expect(consumption.valid).toBe(false);
    expect(consumption.error).toBe('Ticket expired');
  });
});
