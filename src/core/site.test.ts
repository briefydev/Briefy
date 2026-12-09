import { expect, it } from 'vitest';
import { siteOf } from './site.js';

it('cuts a host to its site: two labels, three under a country second level, an address as it is', () => {
  expect(siteOf('sdmntprcentralus.oaiusercontent.com')).toBe('oaiusercontent.com');
  expect(siteOf('api.shop.co.uk')).toBe('shop.co.uk');
  expect(siteOf('example.com')).toBe('example.com');
  expect(siteOf('10.0.0.7')).toBe('10.0.0.7');
});
