import { InjectionToken, Provider } from '@nestjs/common';

/** Empty stand-in so a "should be defined" test can construct a class. */
export function stub(token: InjectionToken): Provider {
  return { provide: token, useValue: {} };
}
