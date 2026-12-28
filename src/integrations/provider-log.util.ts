import { Logger } from '@nestjs/common';
import { UtilityProviderName } from './utility-provider.interface';

const logger = new Logger('UtilityProvider');

/** Force-visible log (works even when Nest console buffering hides console.log). */
function emit(level: 'log' | 'error', message: string, data?: unknown) {
  const suffix =
    data === undefined
      ? ''
      : typeof data === 'string'
        ? ` ${data}`
        : ` ${JSON.stringify(data, null, 2)}`;
  const line = `${message}${suffix}`;

  // Always write to process streams so logs show in terminal / PM2 / Docker
  if (level === 'error') {
    process.stderr.write(`${line}\n`);
    logger.error(message);
    if (data !== undefined) {
      logger.error(data as object);
    }
  } else {
    process.stdout.write(`${line}\n`);
    logger.log(message);
    if (data !== undefined) {
      logger.log(data as object);
    }
  }

  // Keep console.* as well for local `nest start`
  if (level === 'error') {
    console.error(message, data ?? '');
  } else {
    console.log(message, data ?? '');
  }
}

export function logActiveProvider(provider: UtilityProviderName) {
  emit('log', `[UTILITY PROVIDER] Active provider: ${provider}`);
}

export function logProviderSwitch(
  from: UtilityProviderName,
  to: UtilityProviderName,
) {
  emit('log', `[UTILITY PROVIDER] Switched ${from} → ${to}`);
}

export function logProviderRequest(
  provider: UtilityProviderName,
  action: string,
  details: {
    httpMethod: string;
    url: string;
    body?: unknown;
  },
) {
  emit('log', `[${provider}] ${action} → ${details.httpMethod} ${details.url}`);
  if (details.body !== undefined) {
    emit('log', `[${provider}] ${action} request body:`, details.body);
  }
}

export function logProviderResponse(
  provider: UtilityProviderName,
  action: string,
  success: boolean,
  data?: unknown,
) {
  const label = success ? 'SUCCESS' : 'FAILED';
  emit('log', `[${provider}] ${action} ← ${label}`, data);
}

export function logProviderError(
  provider: UtilityProviderName,
  action: string,
  error: unknown,
) {
  const err = error as {
    message?: string;
    response?: { status?: number; data?: unknown };
  };

  emit('error', `[${provider}] ${action} ERROR:`, {
    message: err?.message,
    status: err?.response?.status,
    response: err?.response?.data,
  });
}
