import {
  DEFAULT_SCHEDULED_START_LEAD_MS,
  JamStateCoordinatorService,
  MAX_SCHEDULED_START_LEAD_MS,
} from './jam-state-coordinator.service';
import { RoomsPlaybackService } from './rooms-playback.service';

describe('Twin Playback Stability — Server Pre-Roll Lead Time', () => {
  it('uses a default scheduled start lead window >= 400ms so clients accumulate a safe MSE cushion before playing', () => {
    expect(DEFAULT_SCHEDULED_START_LEAD_MS).toBeGreaterThanOrEqual(400);
    expect(MAX_SCHEDULED_START_LEAD_MS).toBeGreaterThanOrEqual(DEFAULT_SCHEDULED_START_LEAD_MS);

    const coordinator = new JamStateCoordinatorService();
    const { leadTimeMs } = coordinator.computeScheduledStartServerMs(10_000);
    expect(leadTimeMs).toBeGreaterThanOrEqual(400);

    const service = new RoomsPlaybackService(
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );
    expect((service as any).getScheduledStartLeadMs()).toBeGreaterThanOrEqual(400);
  });
});
