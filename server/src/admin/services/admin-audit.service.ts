import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AuditLog } from '../../database/entities';

export interface RecordAdminAuditParams {
  actorUserId: string | null;
  action: string;
  targetType: string;
  targetId?: string | null;
  metadata?: Record<string, unknown>;
}

export interface QueryAdminAuditParams {
  page?: number;
  limit?: number;
  targetType?: string;
  action?: string;
  actorUserId?: string;
}

const SENSITIVE_KEY_PATTERN =
  /cookie|secret|token|password|api[_-]?key|access[_-]?key|private[_-]?key|signed[_-]?url|authorization|credential|rawContent|(?:^|[^a-z])arl|Arl(?:[^a-z]|$)|deezer_?arl/i;

@Injectable()
export class AdminAuditService {
  constructor(
    @InjectRepository(AuditLog)
    private readonly auditLogRepo: Repository<AuditLog>,
  ) {}

  private sanitizeString(raw: string): string {
    return raw
      .replace(/(https?:\/\/[^\s'"<>]+?)\?[^\s'"<>]+/gi, '$1?[REDACTED]')
      .replace(/\b(arl|cookie|authorization|token)=([^\s;,'"&]+)/gi, '$1=[REDACTED]');
  }

  private sanitizeValue(value: unknown): unknown {
    if (typeof value === 'string') {
      return this.sanitizeString(value);
    }
    if (Array.isArray(value)) {
      return value.slice(0, 50).map((item) => this.sanitizeValue(item));
    }
    if (value && typeof value === 'object') {
      return this.sanitizeMetadata(value as Record<string, unknown>);
    }
    return value;
  }

  public sanitizeMetadata(
    input: Record<string, unknown> | undefined,
  ): Record<string, unknown> {
    if (!input || typeof input !== 'object') {
      return {};
    }

    const sanitized: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(input)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        sanitized[key] = '[REDACTED]';
        continue;
      }
      sanitized[key] = this.sanitizeValue(value);
    }
    return sanitized;
  }

  public async record(params: RecordAdminAuditParams): Promise<AuditLog> {
    const entry = this.auditLogRepo.create({
      actorUserId: params.actorUserId ?? null,
      action: params.action,
      targetType: params.targetType,
      targetId: params.targetId ?? null,
      metadata: this.sanitizeMetadata(params.metadata),
    });
    return this.auditLogRepo.save(entry);
  }

  public async queryLogs(params: QueryAdminAuditParams = {}) {
    const page = Math.max(1, Math.floor(params.page ?? 1));
    const limit = Math.min(100, Math.max(1, Math.floor(params.limit ?? 30)));
    const skip = (page - 1) * limit;

    const qb = this.auditLogRepo
      .createQueryBuilder('audit')
      .leftJoinAndSelect('audit.actor', 'actor')
      .leftJoinAndSelect('actor.profile', 'profile')
      .orderBy('audit.createdAt', 'DESC')
      .skip(skip)
      .take(limit);

    if (params.targetType && params.targetType.trim()) {
      qb.andWhere('audit.targetType = :targetType', {
        targetType: params.targetType.trim(),
      });
    }
    if (params.action && params.action.trim()) {
      qb.andWhere('audit.action = :action', { action: params.action.trim() });
    }
    if (params.actorUserId && params.actorUserId.trim()) {
      qb.andWhere('audit.actorUserId = :actorUserId', {
        actorUserId: params.actorUserId.trim(),
      });
    }

    const [rows, total] = await qb.getManyAndCount();
    const items = rows.map((row) => ({
      id: row.id,
      action: row.action,
      targetType: row.targetType,
      targetId: row.targetId,
      actorUserId: row.actorUserId,
      actorLabel:
        row.actor?.profile?.displayName ||
        row.actor?.profile?.username ||
        (row.actorUserId ? `Admin (${row.actorUserId.slice(0, 8)})` : 'System'),
      metadata: this.sanitizeMetadata(row.metadata || {}),
      createdAt: row.createdAt?.toISOString?.() || new Date().toISOString(),
    }));

    return {
      items,
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  }
}
