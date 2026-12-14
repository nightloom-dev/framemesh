/** The shape of a job id (ours are `j` + base64url, but every route and store accepts this wider pattern). */
export const JOB_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** Exactly what the server generates: `j` + 15 random bytes as base64url (20 characters). */
export const GENERATED_JOB_ID = /^j[A-Za-z0-9_-]{20}$/;
