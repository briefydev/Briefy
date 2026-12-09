// **Which work runs on your API key** (task row 109; the owner: "if i want to switch again from api to normal how are we cleanly
// differentiating"): said on the bar, the board and a task's own pane, so a model on your key never reads like the same model on
// your plan. Briefy's own worker over a vendor's API is billed per token on the key; its local twin runs on this machine.
const LOCAL = 'raw-ollama';

/** Whether a worker on this adapter runs on an API key. */
export const onKey = (adapter: string): boolean => adapter.endsWith('-key') || (adapter.startsWith('raw-') && adapter !== LOCAL);

/** An adapter as a row says it: `api key` for one on your key, else its own id. */
export const adapterSaid = (adapter: string): string => (onKey(adapter) ? 'api key' : adapter);

/** What is said after a model that runs on your key. */
export const ON_KEY = 'api key';
/** The same on the bar, where a column is dear: the model's word fits as often as it did before row 109. */
export const ON_KEY_BAR = 'api';
