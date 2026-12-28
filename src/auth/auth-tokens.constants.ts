/** Access token lifetime (client refreshes before this expires). */
export const ACCESS_TOKEN_EXPIRY = '15m';
/** Refresh token lifetime (must outlive access token for refresh to work). */
export const REFRESH_TOKEN_EXPIRY = '30d';

export const ACCESS_TOKEN_COOKIE_MAX_AGE_MS = 15 * 60 * 1000;
export const REFRESH_TOKEN_COOKIE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export const JWT_DEFAULT_SECRET = 'urseceretkey';
