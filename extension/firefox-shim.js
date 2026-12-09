// Firefox's pages (2026-09-24): an MV2 add-on's `chrome.*` answers by callback alone, and Briefy awaits every call;
// Firefox's own `browser.*` is the same API, promised. Loaded before the modules, in the Firefox build only.
if (typeof browser !== 'undefined') Object.defineProperty(globalThis, 'chrome', { value: browser, configurable: true, writable: true });
