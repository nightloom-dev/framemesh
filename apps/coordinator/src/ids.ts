/** The shape of a job id (ours are `j` + base64url, but every route and store accepts this wider pattern). */
export { JOB_ID_RE as JOB_ID } from '@framemesh/protocol';
/** Exactly what the server generates: `j` + 15 random bytes as base64url (20 characters). */
export const GENERATED_JOB_ID = /^j[A-Za-z0-9_-]{20}$/;
