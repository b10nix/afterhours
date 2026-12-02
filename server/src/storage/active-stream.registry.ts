import { Injectable } from '@nestjs/common';

/**
 * Tracks active playback streams and active storage migrations referencing
 * HotCacheEntry IDs so LRU eviction never deletes a cached file currently
 * being decoded by FFmpeg or copied/verified during storage migration.
 */
@Injectable()
export class ActiveStreamRegistry {
  private readonly refCounts = new Map<string, number>();
  private readonly migrationRefCounts = new Map<string, number>();

  public acquire(entryId: string): void {
    if (!entryId) return;
    this.refCounts.set(entryId, (this.refCounts.get(entryId) || 0) + 1);
  }

  public release(entryId: string): void {
    if (!entryId) return;
    const current = this.refCounts.get(entryId) || 0;
    if (current <= 1) {
      this.refCounts.delete(entryId);
    } else {
      this.refCounts.set(entryId, current - 1);
    }
  }

  public isActive(entryId: string): boolean {
    return (this.refCounts.get(entryId) || 0) > 0;
  }

  public getActiveIds(): string[] {
    return Array.from(this.refCounts.keys());
  }

  public acquireMigration(entryId: string): void {
    if (!entryId) return;
    this.migrationRefCounts.set(entryId, (this.migrationRefCounts.get(entryId) || 0) + 1);
  }

  public releaseMigration(entryId: string): void {
    if (!entryId) return;
    const current = this.migrationRefCounts.get(entryId) || 0;
    if (current <= 1) {
      this.migrationRefCounts.delete(entryId);
    } else {
      this.migrationRefCounts.set(entryId, current - 1);
    }
  }

  public isMigrating(entryId: string): boolean {
    return (this.migrationRefCounts.get(entryId) || 0) > 0;
  }

  public getMigratingIds(): string[] {
    return Array.from(this.migrationRefCounts.keys());
  }

  public isProtected(entryId: string): boolean {
    return this.isActive(entryId) || this.isMigrating(entryId);
  }

  public getProtectedIds(): string[] {
    return Array.from(new Set([...this.refCounts.keys(), ...this.migrationRefCounts.keys()]));
  }
}
