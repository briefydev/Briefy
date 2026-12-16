// The column a request's token allowance was kept in. The allowance is gone (2026-12-15: a count of tokens stops no work);
// its step in the schema stays, as every step an older store took does.
/** v67: the weighted tokens the request may spend. */
export const REQUEST_ALLOWANCE_V67: readonly string[] = ['ALTER TABLE requests ADD COLUMN allowance INTEGER CHECK (allowance IS NULL OR allowance > 0)'];
