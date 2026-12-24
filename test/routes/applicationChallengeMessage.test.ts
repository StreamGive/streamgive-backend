import { describe, expect, it } from 'vitest';

import { applicationChallengeMessage } from '../../src/routes/ngoApplications/shared.js';

describe('applicationChallengeMessage', () => {
  it('formats the exact challenge text signed by applicant wallets', () => {
    const ownerAddress = 'GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7';
    const challenge = '550e8400-e29b-41d4-a716-446655440000';
    const expiresAt = new Date('2026-12-18T00:00:00.000Z');

    expect(applicationChallengeMessage(ownerAddress, challenge, expiresAt)).toBe(
      [
        'StreamGive NGO application address verification',
        'Owner address: GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7',
        'Challenge: 550e8400-e29b-41d4-a716-446655440000',
        'Expires at: 2026-12-18T00:00:00.000Z',
      ].join('\n'),
    );
  });
});
