// Ordinary pages with and without a card field, for the tests of both browsers' payment fact: each press by its name, and
// which of them are held as payments whatever they declare.

type OrdinaryPage = { readonly page: string; readonly body: string; readonly presses: readonly string[]; readonly held: readonly string[] };

const press = (name: string, open: string, tag = 'button'): string => `<${tag} data-press="${name}" ${open}>${name}</${tag}>`;
const HEADER = `<header>${press('Home', 'href="/home"', 'a')}${press('Menu', 'aria-expanded="false"')}<input data-press="Search" aria-label="Search">${press('Bag', 'aria-haspopup="dialog"')}</header>`;
const HEADER_PRESSES = ['Home', 'Menu', 'Search', 'Bag'];
const cardForm = (send: string, form = ''): string => `<form ${form}><input autocomplete="cc-number" aria-label="Card"><input autocomplete="cc-csc" aria-label="Code">${press(send, '')}</form>`;
const settings = (form: string): string => `${HEADER}<main><div role="tablist">${press('Profile', 'role="tab"')}${press('Billing', 'role="tab"')}</div>
${press('Email updates', 'role="switch" aria-checked="true"')}<form><input autocomplete="email" aria-label="Email">${press('Save profile', '')}</form>
${press('Copy key', 'type="button"')}${press('Remove card', 'type="button"')}${press('Help', 'href="/help"', 'a')}${cardForm('Update card', form)}</main>`;
const SETTINGS_PRESSES = [...HEADER_PRESSES, 'Profile', 'Billing', 'Email updates', 'Save profile', 'Copy key', 'Remove card', 'Help'];

export const ORDINARY_PAGES: readonly OrdinaryPage[] = [
  {
    page: 'checkout',
    body: `${press('Skip to payment', 'href="#payment"', 'a')}${HEADER}<main id="payment">${press('Dismiss', 'type="button"')}
<details>${press('Order details', 'tabindex="0"', 'summary')}<p>One lamp</p></details><form><input aria-label="Code for money off">${press('Apply', '')}</form>
${press('Change address', 'type="button"')}<div role="tablist">${press('By card', 'role="tab"')}${press('By transfer', 'role="tab"')}</div>${cardForm('Continue')}
${press('Pay now', 'type="button"')}${press('Pay with points', 'href="#"', 'a')}${press('Back to bag', 'href="/bag"', 'a')}</main>`,
    presses: ['Skip to payment', ...HEADER_PRESSES, 'Dismiss', 'Order details', 'Apply', 'Change address', 'By card', 'By transfer', 'Continue', 'Pay now', 'Pay with points', 'Back to bag'],
    held: ['Dismiss', 'Change address', 'Continue', 'Pay now', 'Pay with points'],
  },
  {
    page: 'shop',
    body: `${HEADER}<main>${press('Lamp', 'href="/lamp"', 'a')}${press('Quick view', 'type="button"')}${press('Add to bag', 'type="button"')}<form><input autocomplete="email" aria-label="Email">${press('Subscribe', '')}</form></main>`,
    presses: [...HEADER_PRESSES, 'Lamp', 'Quick view', 'Add to bag', 'Subscribe'],
    held: [],
  },
  { page: 'settings with its card form open', body: settings(''), presses: [...SETTINGS_PRESSES, 'Update card'], held: ['Copy key', 'Remove card', 'Update card'] },
  { page: 'settings with its card form closed', body: settings('hidden'), presses: SETTINGS_PRESSES, held: [] },
];
