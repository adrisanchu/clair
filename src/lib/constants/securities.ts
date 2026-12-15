/** What happened to a security in a broker row. `other` covers corporate actions (splits…). */
export const SECURITY_EVENTS = ['buy', 'sell', 'dividend', 'other'] as const;
export type SecurityEvent = (typeof SECURITY_EVENTS)[number];
