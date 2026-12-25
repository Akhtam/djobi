import { describe, expect, it } from 'vitest';
import { samePlace } from './places';

describe('samePlace', () => {
  it.each([
    ['San Francisco, CA', 'San Francisco, California, United States'],
    ['San Francisco, California', 'San Francisco, California, United States'],
    ['San Francisco, CA, USA', 'San Francisco, California, United States'],
    ['New York, NY', 'New York City, New York, United States'],
    ['London, UK', 'London, Greater London, England, United Kingdom'],
    ['Toronto, ON', 'Toronto, Ontario, Canada'],
    ['Berlin, Germany', 'Berlin, Berlin, Germany'],
    ['são paulo, brazil', 'Sao Paulo, São Paulo, Brazil'],
    ['Washington, D.C.', 'Washington, District of Columbia, United States'],
  ])('reads %s as %s', (written, listed) => {
    expect(samePlace(written, listed)).toBe(true);
  });

  it.each([
    ['San Francisco, CA', 'South San Francisco, California, United States'],
    ['San Francisco, CA', 'San Francisco, Córdoba, Argentina'],
    ['Portland, OR', 'Portland, Maine, United States'],
    ['London, UK', 'London, Ontario, Canada'],
    ['Paris, France', 'Paris, Texas, United States'],
    // Too little to tell one Springfield from another, or a city from a state.
    ['Springfield', 'Springfield, Illinois, United States'],
    ['', 'Berlin, Germany'],
    [', ', 'Berlin, Germany'],
  ])('does not read %s as %s', (written, listed) => {
    expect(samePlace(written, listed)).toBe(false);
  });
});
