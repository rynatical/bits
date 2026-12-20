import { useCallback, useEffect, useState } from 'react';
import { bitsApi } from '../api/client';
import { checkPushGate, enablePushOnThisDevice, getCurrentEndpointKey } from './pushClient';

export interface PhoneNotifications {
  /** null until it is known */
  on: boolean | null;
  /** What to do first when they cannot be turned on from here: blocked, or not on the Home Screen yet */
  obstacle: string | null;
  turnOn: () => Promise<void>;
}

/** Whether this very phone receives notifications for the person signed in on it. */
export function usePhoneNotifications(): PhoneNotifications {
  const [on, setOn] = useState<boolean | null>(null);
  const gate = checkPushGate();

  const look = useCallback(async () => {
    const { here } = await bitsApi.getPushDevices(await getCurrentEndpointKey());
    setOn(Boolean(here?.mine));
  }, []);
  useEffect(() => {
    look().catch(() => {}); // without a connection nothing else on the screen loads either
  }, [look]);

  const turnOn = useCallback(async () => {
    const { publicKey } = await bitsApi.getPushKey();
    const subscription = await enablePushOnThisDevice(publicKey, false).catch(() => {
      throw new NotAllowedError();
    });
    await bitsApi.subscribePush(subscription);
    await look();
  }, [look]);

  return { on, obstacle: gate.status === 'ready' ? null : gate.message, turnOn };
}

export class NotAllowedError extends Error {
  constructor() {
    super('bits is not allowed to send notifications on this phone.');
  }
}
