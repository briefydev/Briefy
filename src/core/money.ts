/** Payment phrases, never bare order, subscribe, send, transfer or withdraw: those also name ordinary work. */
const PAYS = /\b(purchase|pay|payment|checkout|charge|billing|invoice|buy|place order|order now|send money|transfer (?:funds|money)|(?:wire|bank|money) transfer|confirm transfer|withdraw (?:funds|money))s?\b/iu;
export const movesMoney = (text: string): boolean => PAYS.test(text);
