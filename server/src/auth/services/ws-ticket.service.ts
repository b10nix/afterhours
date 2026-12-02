import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import * as crypto from 'crypto';
import { Repository } from 'typeorm';
import { WsTicket } from '../../database/entities';

export interface GeneratedWsTicket {
  ticket: string;
  expiresInSec: number;
  expiresAt: Date;
}

export interface TicketConsumptionResult {
  valid: boolean;
  userId?: string;
  sessionId?: string;
  error?: string;
}

@Injectable()
export class WsTicketService {
  private readonly logger = new Logger(WsTicketService.name);

  constructor(
    @InjectRepository(WsTicket)
    private readonly wsTicketRepo: Repository<WsTicket>,
    private readonly configService: ConfigService,
  ) {}

  public async createTicket(userId: string, sessionId?: string): Promise<GeneratedWsTicket> {
    const rawTicket = crypto.randomBytes(32).toString('hex');
    const ticketHash = crypto.createHash('sha256').update(rawTicket).digest('hex');

    const expiresInSec = this.configService.get<number>('auth.wsTicketExpiresInSec', 60);
    const expiresAt = new Date(Date.now() + expiresInSec * 1000);

    const ticketEntity = this.wsTicketRepo.create({
      ticketHash,
      userId,
      sessionId: sessionId || null,
      isConsumed: false,
      expiresAt,
    });

    await this.wsTicketRepo.save(ticketEntity);
    this.logger.debug(`Issued single-use WS ticket for user ${userId} (expires in ${expiresInSec}s)`);

    return {
      ticket: rawTicket,
      expiresInSec,
      expiresAt,
    };
  }

  public async consumeTicket(rawTicket: string): Promise<TicketConsumptionResult> {
    if (!rawTicket || typeof rawTicket !== 'string' || !rawTicket.trim()) {
      return { valid: false, error: 'Missing or empty ticket' };
    }

    const ticketHash = crypto.createHash('sha256').update(rawTicket.trim()).digest('hex');
    const now = new Date();

    // Atomic update to guarantee single-use consumption across concurrent requests
    const result = await this.wsTicketRepo
      .createQueryBuilder()
      .update(WsTicket)
      .set({
        isConsumed: true,
        consumedAt: () => 'CURRENT_TIMESTAMP',
      })
      .where('ticket_hash = :ticketHash', { ticketHash })
      .andWhere('is_consumed = false')
      .andWhere('expires_at > :now', { now })
      .returning(['id', 'userId', 'sessionId', 'expiresAt'])
      .execute();

    if (result.raw && result.raw.length > 0) {
      const row = result.raw[0];
      this.logger.debug(`Successfully consumed single-use WS ticket for user ${row.user_id}`);
      return {
        valid: true,
        userId: row.user_id,
        sessionId: row.session_id,
      };
    }

    // Inspect failure reason for security logging
    const existing = await this.wsTicketRepo.findOne({ where: { ticketHash } });
    if (!existing) {
      this.logger.warn('WS ticket consumption failed: ticket not found (forged or invalid)');
      return { valid: false, error: 'Invalid ticket' };
    }

    if (existing.isConsumed) {
      this.logger.warn(`WS ticket consumption failed: ticket already consumed at ${existing.consumedAt?.toISOString()}`);
      return { valid: false, error: 'Ticket already consumed' };
    }

    if (existing.expiresAt <= now) {
      this.logger.warn(`WS ticket consumption failed: ticket expired at ${existing.expiresAt.toISOString()}`);
      return { valid: false, error: 'Ticket expired' };
    }

    return { valid: false, error: 'Ticket validation failed' };
  }
}
