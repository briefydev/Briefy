// The fixture app E122 drives (T39's gate): E98's pages as they are, and `/shadow` — a profile form built the way
// a design system builds one. `<x-profile>` keeps its form in an open shadow root: its title through a slot, two
// `<x-field>`s that keep their label and input in an open shadow root of their own (two roots deep), a Save with
// its label through a slot, and a line that says "Saved" beside it, inside the root; Enter in a field saves too,
// heard on the root — a key sent to the host would never reach it. `<x-vault>` keeps a button in a *closed*
// root: the host is a named group, and what is in it is nobody's to list. What Save did is counted where E98
// counts it, and said in `#out` in the light DOM.
import { serveApp, type Fixture } from '../app-fixture.js';
import { E98_APP } from '../e98/pages.js';
import { fixturePage as page } from '../list-app.js';

const shadow = page(
  'Shadow — fixture',
  `<main><h1>Profile</h1>
<x-profile><span slot="title">Your profile</span></x-profile>
<x-vault role="group" aria-label="Vault"></x-vault>
<p id="out"></p></main>`,
  `class XField extends HTMLElement {
  constructor() { super(); const r = this.attachShadow({ mode: 'open' }); r.innerHTML = '<label>' + this.getAttribute('label') + ' <input></label>'; }
  get value() { return this.shadowRoot.querySelector('input').value; }
}
class XButton extends HTMLElement {
  constructor() { super(); const r = this.attachShadow({ mode: 'open' }); r.innerHTML = '<button type="button"><slot></slot></button>'; }
}
class XProfile extends HTMLElement {
  constructor() {
    super();
    const r = this.attachShadow({ mode: 'open' });
    r.innerHTML = '<h2><slot name="title">Untitled</slot></h2><x-field label="Name"></x-field> <x-field label="City"></x-field> <x-button>Save</x-button> <p class="said"></p>';
    const save = () => {
      window.counts.saves += 1;
      const [name, city] = r.querySelectorAll('x-field');
      document.querySelector('#out').textContent = name.value + ' · ' + city.value;
      r.querySelector('.said').textContent = 'Saved';
    };
    r.querySelector('x-button').addEventListener('click', save);
    r.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.tagName === 'X-FIELD') save(); });
  }
}
class XVault extends HTMLElement {
  constructor() { super(); const r = this.attachShadow({ mode: 'closed' }); r.innerHTML = '<button type="button">Open vault</button>'; }
}
customElements.define('x-field', XField);
customElements.define('x-button', XButton);
customElements.define('x-profile', XProfile);
customElements.define('x-vault', XVault);`,
);

/** E98's app and the shadow page on a free loopback port. */
export const serveFixture = (): Promise<Fixture> => serveApp({ ...E98_APP, routes: { ...E98_APP.routes, '/shadow': shadow } });
