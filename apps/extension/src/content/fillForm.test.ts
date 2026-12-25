import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DetectedField } from '@djobi/shared';
import { attachResumeFile, fillForm, fillPage } from './fillForm';
import { resolveField } from './detectedFieldDom';

function field(overrides: Partial<DetectedField>): DetectedField {
  return {
    id: 'f1',
    label: 'Email',
    inputType: 'text',
    selector: '#f1',
    category: 'email',
    required: false,
    elementRole: 'native',
    ...overrides,
  };
}

/**
 * Near-zero timing for tests. Every `fillForm` call here passes it and is **awaited**: an unawaited
 * fill keeps running into the next test's DOM (a real flake), and `expect(...).not.toThrow()` can't
 * see async rejections.
 */
const FAST = { settleMs: 0, optionWaitAttempts: 3, optionWaitIntervalMs: 1 };

/**
 * A stand-in for a **react-select** combobox (Greenhouse's current boards), modelled on its shipped
 * behavior:
 *
 * - the control opens on **`mousedown`**; only options respond to `click`,
 * - the trigger is a search `<input>`, `readOnly` when not searchable,
 * - choosing **clears that input** and renders the label in a separate element,
 * - a hidden `<input required>` sits beside it while it holds no value,
 * - the announcement region and field label nearby carry answer-like text.
 *
 * `ignoreSelect` models a press the widget ignores, which must verify `false`.
 */
function reactSelect(
  optionLabels: string[],
  { readOnly = false, ignoreSelect = false } = {},
): void {
  document.body.innerHTML = `
    <div class="field">
      <label id="f1-label" for="f1">How did you hear about us?</label>
      <div class="shell">
        <span aria-live="polite" role="log"></span>
        <div class="inner">
          <div class="control">
            <div class="value-container">
              <div class="placeholder">Select...</div>
              <div class="input-container">
                <input id="f1" role="combobox" aria-expanded="false" ${readOnly ? 'readonly' : ''} />
              </div>
            </div>
          </div>
        </div>
        <input class="required-input" required tabindex="-1" aria-hidden="true" value="" />
      </div>
    </div>
  `;

  const inner = document.querySelector('.inner')!;
  const input = document.querySelector<HTMLInputElement>('#f1')!;
  let isOpen = false;

  function select(label: string): void {
    isOpen = false;
    input.value = '';
    document.querySelector('.placeholder')?.remove();
    document.querySelector('.required-input')?.remove();

    const chosen = document.createElement('div');
    chosen.className = 'single-value';
    chosen.textContent = label;
    document.querySelector('.value-container')!.prepend(chosen);
    render();
  }

  function render(): void {
    inner.querySelector('[role="listbox"]')?.remove();
    input.setAttribute('aria-expanded', String(isOpen));
    if (!isOpen) return input.removeAttribute('aria-controls');

    const listbox = document.createElement('div');
    listbox.id = 'f1-listbox';
    listbox.setAttribute('role', 'listbox');
    input.setAttribute('aria-controls', listbox.id);

    const query = input.value.toLowerCase();
    for (const label of optionLabels.filter((l) => l.toLowerCase().includes(query))) {
      const option = document.createElement('div');
      option.setAttribute('role', 'option');
      option.textContent = label;
      option.addEventListener('click', () => {
        if (!ignoreSelect) select(label);
      });
      listbox.append(option);
    }
    inner.append(listbox);
  }

  const open = () => {
    isOpen = true;
    render();
  };
  document.querySelector('.control')!.addEventListener('mousedown', open);
  input.addEventListener('input', open);
  // Closes but deliberately does *not* clear: react-select drops its search text on blur too, and a
  // fake that did the same would let this suite pass without the fill path taking its text back.
  input.addEventListener('blur', () => {
    isOpen = false;
    render();
  });
}

describe('fillForm', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it("sets a text input's value and dispatches an input event so the page reacts to the change", async () => {
    document.body.innerHTML = `<input id="f1" type="text" />`;
    const input = document.querySelector<HTMLInputElement>('#f1')!;
    let inputEventFired = false;
    input.addEventListener('input', () => {
      inputEventFired = true;
    });

    await fillForm(
      document,
      [field({ id: 'f1', selector: '#f1' })],
      { f1: 'jane@example.com' },
      FAST,
    );

    expect(input.value).toBe('jane@example.com');
    expect(inputEventFired).toBe(true);
  });

  it("writes through the prototype setter so React's value tracker sees a change and fires onChange", async () => {
    // React makes an input controlled by installing an *instance-level* `value` accessor whose
    // setter moves its cached copy in lockstep. A plain `el.value = x` hits that accessor, the
    // cache follows, React's change detector sees cached === current, and no `onChange` is
    // dispatched — the text appears in the DOM but the component's state never learns of it, so
    // the value is wiped on the next render and validation still sees an empty required field.
    // This stands in for that tracker; jsdom alone cannot fail on the bug.
    document.body.innerHTML = `<input id="f1" type="text" />`;
    const input = document.querySelector<HTMLInputElement>('#f1')!;

    let tracked = '';
    const prototypeSetter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value',
    )!.set!;
    Object.defineProperty(input, 'value', {
      configurable: true,
      get: () => tracked,
      set(next: string) {
        tracked = next;
        prototypeSetter.call(input, next);
      },
    });

    await fillForm(
      document,
      [field({ id: 'f1', selector: '#f1' })],
      { f1: 'jane@example.com' },
      FAST,
    );

    // The DOM took the value, but the instance tracker was bypassed — exactly the divergence
    // React's `updateValueIfChanged` looks for before dispatching a change.
    expect(tracked).toBe('');
    expect(
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.get!.call(input),
    ).toBe('jane@example.com');
  });

  it('blurs each field after writing it, for form libraries that only commit a value on blur', async () => {
    // The reported failure this covers: an ATS submits, and every visibly-filled required field
    // comes back "missing entry". Form libraries layered over React (react-hook-form's `onBlur`
    // mode being the common one) hold the text in local component state and push it into the form
    // model on blur, so a fill that writes and walks away leaves the DOM looking right and the
    // model empty.
    document.body.innerHTML = `<input id="f1" type="text" />`;
    const input = document.querySelector<HTMLInputElement>('#f1')!;
    const seen: string[] = [];
    for (const type of ['focus', 'input', 'change', 'blur', 'focusout']) {
      input.addEventListener(type, () => seen.push(type));
    }

    await fillForm(
      document,
      [field({ id: 'f1', selector: '#f1' })],
      { f1: 'jane@example.com' },
      FAST,
    );

    expect(seen).toEqual(['focus', 'input', 'change', 'blur', 'focusout']);
  });

  it('reports a field as filled only if the page still holds the value once it has re-rendered', async () => {
    // A controlled React field whose `onChange` never fired keeps the text until the next render
    // and is then reverted. Reading back immediately would call that a success, so the check is
    // deferred — this stands in for the revert.
    document.body.innerHTML = `<input id="f1" type="text" /><input id="f2" type="text" />`;
    const reverting = document.querySelector<HTMLInputElement>('#f1')!;
    reverting.addEventListener('input', () => {
      setTimeout(() => {
        reverting.value = '';
      }, 0);
    });

    const filled = await fillForm(
      document,
      [field({ id: 'f1', selector: '#f1' }), field({ id: 'f2', selector: '#f2' })],
      { f1: 'jane@example.com', f2: 'jane@example.com' },
      FAST,
    );

    expect(filled).toEqual(['f2']);
  });

  it('reports nothing filled when the selectors no longer resolve, rather than reporting intent', async () => {
    document.body.innerHTML = `<input id="other" type="text" />`;

    // The stale-selector case: the form re-mounted between detection and fill, so `data-djobi-id`
    // went with it. Nothing is written, and nothing is claimed.
    expect(
      await fillForm(document, [field({ id: 'f1', selector: '#f1' })], { f1: 'x' }, FAST),
    ).toEqual([]);
  });

  it('leaves fields with no supplied value untouched and skips selectors that resolve to nothing, without throwing', async () => {
    document.body.innerHTML = `<input id="f1" type="text" value="original" /><input id="f2" type="text" />`;

    await expect(
      fillForm(
        document,
        [
          field({ id: 'f1', selector: '#f1' }),
          field({ id: 'f2', selector: '#f2' }),
          field({ id: 'f3', selector: '#does-not-exist' }),
        ],
        { f2: 'filled' },
        FAST,
      ),
    ).resolves.not.toThrow();

    expect(document.querySelector<HTMLInputElement>('#f1')!.value).toBe('original');
    expect(document.querySelector<HTMLInputElement>('#f2')!.value).toBe('filled');
  });

  it('fills a native select by matching the option text, not the raw option value', async () => {
    document.body.innerHTML = `
      <select id="f1">
        <option value="">Select...</option>
        <option value="opt_yes">Yes</option>
        <option value="opt_no">No</option>
      </select>
    `;

    await fillForm(
      document,
      [field({ id: 'f1', selector: '#f1', inputType: 'select' })],
      {
        f1: ' yes ',
      },
      FAST,
    );

    expect(document.querySelector<HTMLSelectElement>('#f1')!.value).toBe('opt_yes');
  });

  it('leaves a select untouched when no option matches the given value', async () => {
    document.body.innerHTML = `
      <select id="f1">
        <option value="opt_yes" selected>Yes</option>
        <option value="opt_no">No</option>
      </select>
    `;

    await expect(
      fillForm(
        document,
        [field({ id: 'f1', selector: '#f1', inputType: 'select' })],
        {
          f1: 'Maybe',
        },
        FAST,
      ),
    ).resolves.not.toThrow();

    expect(document.querySelector<HTMLSelectElement>('#f1')!.value).toBe('opt_yes');
  });

  it('leaves a select untouched when multiple live options have the same normalized label', async () => {
    document.body.innerHTML = `
      <select id="f1">
        <option value="">Select...</option>
        <option value="remote-a">Remote</option>
        <option value="remote-b"> remote </option>
      </select>
    `;

    const filled = await fillForm(
      document,
      [field({ id: 'f1', selector: '#f1', inputType: 'select' })],
      { f1: 'REMOTE' },
      FAST,
    );

    expect(document.querySelector<HTMLSelectElement>('#f1')!.value).toBe('');
    expect(filled).toEqual([]);
  });

  it('uses a recorded option selector before an ambiguous live-label fallback', async () => {
    document.body.innerHTML = `
      <select id="f1">
        <option value="remote-a">Remote</option>
        <option id="recorded" value="remote-b"> remote </option>
      </select>
    `;

    await fillForm(
      document,
      [
        field({
          id: 'f1',
          selector: '#f1',
          inputType: 'select',
          options: [{ label: 'Remote', selector: '#recorded' }],
        }),
      ],
      { f1: 'Remote' },
      FAST,
    );

    expect(document.querySelector<HTMLSelectElement>('#f1')!.value).toBe('remote-b');
  });

  it('does not fall back to the DOM when the recorded options are already ambiguous', async () => {
    document.body.innerHTML = `
      <select id="f1">
        <option value="">Select...</option>
        <option value="remote">Remote</option>
      </select>
    `;

    const filled = await fillForm(
      document,
      [
        field({
          id: 'f1',
          selector: '#f1',
          inputType: 'select',
          options: [
            { label: 'Remote', selector: '#stale-a' },
            { label: ' remote ', selector: '#stale-b' },
          ],
        }),
      ],
      { f1: 'REMOTE' },
      FAST,
    );

    expect(document.querySelector<HTMLSelectElement>('#f1')!.value).toBe('');
    expect(filled).toEqual([]);
  });

  it("checks the radio the option's recorded selector points at, without re-deriving any label text", async () => {
    document.body.innerHTML = `
      <fieldset id="f1">
        <label><input type="radio" id="opt-yes" name="auth" value="yes" />Yes</label>
        <label><input type="radio" id="opt-no" name="auth" value="no" />No</label>
      </fieldset>
    `;

    await fillForm(
      document,
      [
        field({
          id: 'f1',
          selector: '#f1',
          elementRole: 'radiogroup',
          options: [
            { label: 'Yes', selector: '#opt-yes' },
            { label: 'No', selector: '#opt-no' },
          ],
        }),
      ],
      { f1: 'Yes' },
      FAST,
    );

    expect(document.querySelector<HTMLInputElement>('#opt-yes')!.checked).toBe(true);
    expect(document.querySelector<HTMLInputElement>('#opt-no')!.checked).toBe(false);
  });

  it("follows the recorded selector even when the option's label no longer matches the DOM text — an ATS API's wording can differ from what the page renders", async () => {
    document.body.innerHTML = `
      <fieldset id="f1">
        <label><input type="radio" id="opt-yes" name="auth" />Yes, authorized</label>
        <label><input type="radio" id="opt-no" name="auth" />No, not authorized</label>
      </fieldset>
    `;

    await fillForm(
      document,
      [
        field({
          id: 'f1',
          selector: '#f1',
          elementRole: 'radiogroup',
          // API wording; the DOM says "Yes, authorized". Text matching alone would find nothing.
          options: [
            { label: 'Authorized to work', selector: '#opt-yes' },
            { label: 'Not authorized', selector: '#opt-no' },
          ],
        }),
      ],
      { f1: 'Authorized to work' },
      FAST,
    );

    expect(document.querySelector<HTMLInputElement>('#opt-yes')!.checked).toBe(true);
  });

  it('fills an option whose own label contains a comma — the value is one choice, never a delimited list', async () => {
    document.body.innerHTML = `
      <fieldset id="f1">
        <label><input type="radio" id="opt-sf" name="loc" />San Francisco, CA</label>
        <label><input type="radio" id="opt-ny" name="loc" />New York, NY</label>
      </fieldset>
    `;

    await fillForm(
      document,
      [
        field({
          id: 'f1',
          selector: '#f1',
          elementRole: 'radiogroup',
          options: [
            { label: 'San Francisco, CA', selector: '#opt-sf' },
            { label: 'New York, NY', selector: '#opt-ny' },
          ],
        }),
      ],
      { f1: 'San Francisco, CA' },
      FAST,
    );

    expect(document.querySelector<HTMLInputElement>('#opt-sf')!.checked).toBe(true);
    expect(document.querySelector<HTMLInputElement>('#opt-ny')!.checked).toBe(false);
  });

  it("falls back to matching label text for an option with no recorded selector, including a `for=id` sibling label (Ashby's markup)", async () => {
    document.body.innerHTML = `
      <fieldset id="f1">
        <span><input type="radio" id="opt-a" name="office" /></span>
        <label for="opt-a">Yes and I am local</label>
        <span><input type="radio" id="opt-b" name="office" /></span>
        <label for="opt-b">No and I am not willing</label>
      </fieldset>
    `;

    await fillForm(
      document,
      [
        field({
          id: 'f1',
          selector: '#f1',
          elementRole: 'radiogroup',
          options: [
            { label: 'Yes and I am local', selector: null },
            { label: 'No and I am not willing', selector: null },
          ],
        }),
      ],
      { f1: 'Yes and I am local' },
      FAST,
    );

    expect(document.querySelector<HTMLInputElement>('#opt-a')!.checked).toBe(true);
    expect(document.querySelector<HTMLInputElement>('#opt-b')!.checked).toBe(false);
  });

  it('checks the matching checkbox in a checkboxgroup', async () => {
    document.body.innerHTML = `
      <fieldset id="f1">
        <label><input type="checkbox" id="opt-ts" value="ts" />TypeScript</label>
        <label><input type="checkbox" id="opt-py" value="py" />Python</label>
      </fieldset>
    `;

    await fillForm(
      document,
      [
        field({
          id: 'f1',
          selector: '#f1',
          elementRole: 'checkboxgroup',
          options: [
            { label: 'TypeScript', selector: '#opt-ts' },
            { label: 'Python', selector: '#opt-py' },
          ],
        }),
      ],
      { f1: 'TypeScript' },
      FAST,
    );

    expect(document.querySelector<HTMLInputElement>('#opt-ts')!.checked).toBe(true);
    expect(document.querySelector<HTMLInputElement>('#opt-py')!.checked).toBe(false);
  });

  it.each(['radiogroup', 'checkboxgroup'] as const)(
    'does not guess between duplicate labels in a %s fallback',
    async (elementRole) => {
      const inputType = elementRole === 'radiogroup' ? 'radio' : 'checkbox';
      document.body.innerHTML = `
        <fieldset id="f1">
          <label><input type="${inputType}" id="opt-a" />Remote</label>
          <label><input type="${inputType}" id="opt-b" /> remote </label>
        </fieldset>
      `;

      const filled = await fillForm(
        document,
        [field({ id: 'f1', selector: '#f1', elementRole, options: undefined })],
        { f1: 'REMOTE' },
        FAST,
      );

      expect(document.querySelector<HTMLInputElement>('#opt-a')!.checked).toBe(false);
      expect(document.querySelector<HTMLInputElement>('#opt-b')!.checked).toBe(false);
      expect(filled).toEqual([]);
    },
  );

  it('clicks a combobox trigger open, then clicks the matching option once it renders', async () => {
    document.body.innerHTML = `
      <div id="portal"></div>
      <input id="f1" role="combobox" aria-expanded="false" />
    `;
    const trigger = document.querySelector<HTMLInputElement>('#f1')!;
    trigger.addEventListener('click', () => {
      document.querySelector('#portal')!.innerHTML = `
        <ul role="listbox">
          <li role="option">Yes</li>
          <li role="option">No</li>
        </ul>
      `;
    });
    let clickedOption: string | null = null;
    document.addEventListener('click', (event) => {
      const target = event.target as HTMLElement;
      if (target.getAttribute('role') === 'option') clickedOption = target.textContent;
    });

    await fillForm(
      document,
      [
        field({
          id: 'f1',
          selector: '#f1',
          elementRole: 'combobox',
          // Portal-mounted: nothing existed to tag at detection time, so these carry no selector
          // and the live listbox is matched by label — the one case text matching is unavoidable.
          options: [
            { label: 'Yes', selector: null },
            { label: 'No', selector: null },
          ],
        }),
      ],
      { f1: 'Yes' },
      FAST,
    );

    expect(clickedOption).toBe('Yes');
  });

  it('clicks the combobox option the recorded selector points at when the listbox was already in the DOM at detection time', async () => {
    document.body.innerHTML = `
      <input id="f1" role="combobox" />
      <ul id="listbox" role="listbox" hidden>
        <li role="option" id="opt-yes">Yes</li>
        <li role="option" id="opt-no">No</li>
      </ul>
    `;
    let clickedId: string | null = null;
    document.addEventListener('click', (event) => {
      const target = event.target as HTMLElement;
      if (target.getAttribute('role') === 'option') clickedId = target.id;
    });

    await fillForm(
      document,
      [
        field({
          id: 'f1',
          selector: '#f1',
          elementRole: 'combobox',
          options: [
            { label: 'Yes', selector: '#opt-yes' },
            { label: 'No', selector: '#opt-no' },
          ],
        }),
      ],
      { f1: 'Yes' },
      FAST,
    );

    expect(clickedId).toBe('opt-yes');
  });

  it('does not guess between matching options from two unlinked open comboboxes', async () => {
    document.body.innerHTML = `
      <input id="f1" role="combobox" />
      <ul role="listbox"><li role="option" id="yes-a">Yes</li></ul>
      <ul role="listbox"><li role="option" id="yes-b"> yes </li></ul>
    `;
    const clicked: string[] = [];
    document.querySelectorAll('[role="option"]').forEach((option) => {
      option.addEventListener('click', () => clicked.push(option.id));
    });

    const filled = await fillForm(
      document,
      [
        field({
          id: 'f1',
          selector: '#f1',
          elementRole: 'combobox',
          options: [{ label: 'Yes', selector: null }],
        }),
      ],
      { f1: 'Yes' },
      FAST,
    );

    expect(clicked).toEqual([]);
    expect(filled).toEqual([]);
  });

  it('does not throw when a combobox option never renders, and continues filling other fields', async () => {
    document.body.innerHTML = `
      <input id="f1" role="combobox" />
      <input id="f2" type="text" />
    `;

    await expect(
      fillForm(
        document,
        [
          field({
            id: 'f1',
            selector: '#f1',
            elementRole: 'combobox',
            options: [{ label: 'Yes', selector: null }],
          }),
          field({ id: 'f2', selector: '#f2' }),
        ],
        { f1: 'Yes', f2: 'filled' },
        FAST,
      ),
    ).resolves.not.toThrow();

    expect(document.querySelector<HTMLInputElement>('#f2')!.value).toBe('filled');
  });

  const COMBOBOX_FIELD = field({
    id: 'f1',
    selector: '#f1',
    label: 'How did you hear about us?',
    elementRole: 'combobox',
    options: [
      { label: 'LinkedIn', selector: null },
      { label: 'Otta', selector: null },
    ],
  });

  it('fills a react-select combobox, which opens on mousedown and clears its own search text on select', async () => {
    // react-select binds its control to `onMouseDown` and only an option to `onClick`, wipes its
    // search text when a choice is accepted, and renders the chosen label in a separate element. A
    // hidden `<input required>` exists exactly while it holds no value, and is what triggers "This
    // field is required."
    reactSelect(['LinkedIn', 'Otta']);

    const filled = await fillForm(document, [COMBOBOX_FIELD], { f1: 'LinkedIn' }, FAST);

    expect(document.querySelector('.single-value')!.textContent).toBe('LinkedIn');
    // The widget's own account of being answered: no required-input left to fail validation.
    expect(document.querySelector('.required-input')).toBeNull();
    // And the fill is reported as the success it is, though the trigger it was typed into is empty.
    expect(document.querySelector<HTMLInputElement>('#f1')!.value).toBe('');
    expect(filled).toEqual(['f1']);
  });

  it('reports a react-select combobox unfilled when the widget ignored the option press, rather than trusting the search text left behind', async () => {
    // Search text looks identical to a chosen value, so reading the trigger would report a field
    // the ATS will reject as empty as filled.
    reactSelect(['LinkedIn'], { ignoreSelect: true });

    const filled = await fillForm(document, [COMBOBOX_FIELD], { f1: 'LinkedIn' }, FAST);

    expect(document.querySelector('.required-input')).not.toBeNull();
    expect(filled).toEqual([]);
  });

  it('opens a combobox that cannot be searched, where the press is the only way in', async () => {
    // `isSearchable={false}` renders a read-only input. Typing into it accomplishes nothing, so a
    // fill that opened widgets only as a side effect of typing could never open this one at all.
    reactSelect(['LinkedIn'], { readOnly: true });

    const filled = await fillForm(document, [COMBOBOX_FIELD], { f1: 'LinkedIn' }, FAST);

    expect(document.querySelector('.single-value')!.textContent).toBe('LinkedIn');
    expect(filled).toEqual(['f1']);
  });

  it('takes back the search text it typed into a combobox that never offered the choice', async () => {
    // Text the widget hasn't accepted looks exactly like a value it has. Leaving it there hands the
    // candidate a form that lies about its own state on the very fields about to be reported
    // unfilled — and leaves a menu hanging open for the next field's option scan to trip over.
    reactSelect(['Otta']);

    const filled = await fillForm(document, [COMBOBOX_FIELD], { f1: 'LinkedIn' }, FAST);

    expect(document.querySelector<HTMLInputElement>('#f1')!.value).toBe('');
    expect(document.querySelector('#f1')!.getAttribute('aria-expanded')).toBe('false');
    expect(filled).toEqual([]);
  });

  it("does not read a neighbouring field's label or an open menu as this combobox's value", async () => {
    // Both sit inside the markup around a widget and both carry the answer's own text — the label
    // asks the question the answer belongs to, and an open menu literally contains the option. A
    // value read that counted either would confirm every fill it was asked about.
    reactSelect(['LinkedIn'], { ignoreSelect: true });
    document.querySelector('label')!.textContent = 'Did you hear about us on LinkedIn?';

    expect(await fillForm(document, [COMBOBOX_FIELD], { f1: 'LinkedIn' }, FAST)).toEqual([]);
  });

  it("clicks the ARIA radio the option's recorded selector points at — an Ashby-style group whose choices are buttons, not inputs", async () => {
    document.body.innerHTML = `
      <div id="f1" role="radiogroup">
        <button type="button" role="radio" id="opt-yes" aria-checked="false">Yes</button>
        <button type="button" role="radio" id="opt-no" aria-checked="false">No</button>
      </div>
    `;
    const clicked: string[] = [];
    for (const id of ['opt-yes', 'opt-no']) {
      document.querySelector(`#${id}`)!.addEventListener('click', () => clicked.push(id));
    }

    await fillForm(
      document,
      [
        field({
          id: 'f1',
          selector: '#f1',
          elementRole: 'radiogroup',
          options: [
            { label: 'Yes', selector: '#opt-yes' },
            { label: 'No', selector: '#opt-no' },
          ],
        }),
      ],
      { f1: 'No' },
      FAST,
    );

    // Two presses: these buttons never set `aria-checked`, so verification fails after the first
    // pass and the retry presses the same choice again (`fillForm.ts`'s `activateChoice`).
    expect(clicked).toEqual(['opt-no', 'opt-no']);
  });

  it('falls back to matching an ARIA choice by its visible text when the option carries no recorded selector (e.g. it came from the platform API, not the DOM)', async () => {
    document.body.innerHTML = `
      <div id="f1" role="radiogroup">
        <button type="button" role="radio" id="opt-yes">Yes</button>
        <button type="button" role="radio" id="opt-no">No</button>
      </div>
    `;
    const clicked: string[] = [];
    for (const id of ['opt-yes', 'opt-no']) {
      document.querySelector(`#${id}`)!.addEventListener('click', () => clicked.push(id));
    }

    await fillForm(
      document,
      [
        field({
          id: 'f1',
          selector: '#f1',
          elementRole: 'radiogroup',
          options: [
            { label: 'Yes', selector: null },
            { label: 'No', selector: null },
          ],
        }),
      ],
      { f1: 'yes' },
      FAST,
    );

    // Two presses, for the same reason as above: these buttons never set `aria-checked`.
    expect(clicked).toEqual(['opt-yes', 'opt-yes']);
  });

  it('presses an ARIA choice through the full mouse sequence, for a group whose buttons act on mousedown', async () => {
    // An ARIA choice is a `<button>` with no activation behaviour of its own, so only the event the
    // widget bound registers. A lone `click()` never reaches a `mousedown` handler, which Ashby's
    // yes/no buttons can use.
    document.body.innerHTML = `
      <div id="f1" role="radiogroup">
        <button type="button" role="radio" id="opt-yes" aria-checked="false">Yes</button>
      </div>
    `;
    const yes = document.querySelector<HTMLElement>('#opt-yes')!;
    yes.addEventListener('mousedown', () => yes.setAttribute('aria-checked', 'true'));

    await fillForm(
      document,
      [
        field({
          id: 'f1',
          selector: '#f1',
          elementRole: 'radiogroup',
          options: [{ label: 'Yes', selector: '#opt-yes' }],
        }),
      ],
      { f1: 'Yes' },
      FAST,
    );

    expect(yes.getAttribute('aria-checked')).toBe('true');
  });

  it('leaves a choice that already reads as chosen alone, rather than toggling the answer back off', async () => {
    // A checkbox toggles, so a press on a box the page has already checked is the one move that can
    // only make a correct answer wrong — and the retry pass, which runs precisely where
    // verification failed, is where that would happen. The `change` count is the assertion: the
    // field is not merely correct at the end, it was never touched.
    document.body.innerHTML = `
      <fieldset id="f1">
        <label><input type="checkbox" id="opt-ts" checked />TypeScript</label>
      </fieldset>
    `;
    const box = document.querySelector<HTMLInputElement>('#opt-ts')!;
    let changes = 0;
    box.addEventListener('change', () => changes++);

    const filled = await fillForm(
      document,
      [
        field({
          id: 'f1',
          selector: '#f1',
          elementRole: 'checkboxgroup',
          options: [{ label: 'TypeScript', selector: '#opt-ts' }],
        }),
      ],
      { f1: 'TypeScript' },
      FAST,
    );

    expect(box.checked).toBe(true);
    expect(changes).toBe(0);
    expect(filled).toEqual(['f1']);
  });

  it('writes a field again, as a keystroke, when the page threw away the quiet write', async () => {
    // The reported failure in its purest form: the value is in the DOM, the ATS does not have it.
    // A page that only trusts input it saw a key produce discards the first write, and nothing
    // about that is visible until the verification re-read. The retry is what turns it into a
    // filled field rather than a line in the panel's "go fix these" list.
    document.body.innerHTML = `<input id="f1" type="text" />`;
    const input = document.querySelector<HTMLInputElement>('#f1')!;
    let typed = false;
    input.addEventListener('keydown', () => {
      typed = true;
    });
    input.addEventListener('input', () => {
      if (typed) return;
      setTimeout(() => {
        input.value = '';
      }, 0);
    });

    const filled = await fillForm(
      document,
      [field({ id: 'f1', selector: '#f1' })],
      { f1: 'jane@example.com' },
      FAST,
    );

    expect(input.value).toBe('jane@example.com');
    expect(filled).toEqual(['f1']);
  });

  it('spends nothing extra on a field the page kept — the retry is scoped to failures', async () => {
    // The retry sends events a page is entitled to react to, so the guarantee that pays for it is
    // that a form which filled cleanly is written exactly once.
    document.body.innerHTML = `<input id="f1" type="text" />`;
    const input = document.querySelector<HTMLInputElement>('#f1')!;
    let inputs = 0;
    input.addEventListener('input', () => inputs++);

    await fillForm(document, [field({ id: 'f1', selector: '#f1' })], { f1: 'jane' }, FAST);

    expect(inputs).toBe(1);
  });

  it('commits a combobox with arrow keys and Enter when the widget ignores a pressed option', async () => {
    // Keyboard operation is the one interface an ARIA combobox is obliged to implement, which makes
    // it the fallback that holds when mouse events do not reach a row — a virtualized list, or a
    // menu that commits from its own keydown handler. The walk only ever presses Enter on a step
    // where the widget's *own* highlight has landed on the matched row, so it commits the intended
    // answer rather than whichever one the menu opened on.
    document.body.innerHTML = `
      <div class="widget">
        <input id="f1" role="combobox" readonly aria-expanded="false" aria-controls="lb" />
        <div id="lb" role="listbox">
          <div role="option" id="o1">Yes</div>
          <div role="option" id="o2">No</div>
        </div>
      </div>
    `;
    const trigger = document.querySelector<HTMLInputElement>('#f1')!;
    const rows = ['o1', 'o2'];
    let active = -1;

    trigger.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowDown') {
        trigger.setAttribute('aria-expanded', 'true');
        active = Math.min(active + 1, rows.length - 1);
        trigger.setAttribute('aria-activedescendant', rows[active]!);
      }
      if (event.key === 'Enter' && active >= 0) {
        trigger.value = document.querySelector(`#${rows[active]}`)!.textContent!;
        trigger.setAttribute('aria-expanded', 'false');
      }
    });

    const filled = await fillForm(
      document,
      [
        field({
          id: 'f1',
          selector: '#f1',
          elementRole: 'combobox',
          options: [
            { label: 'Yes', selector: '#o1' },
            { label: 'No', selector: '#o2' },
          ],
        }),
      ],
      { f1: 'No' },
      FAST,
    );

    expect(trigger.value).toBe('No');
    expect(filled).toEqual(['f1']);
  });

  it('sends Escape when giving up on a combobox, so the abandoned menu cannot answer the next field', async () => {
    reactSelect(['Otta']);
    const keys: string[] = [];
    document.querySelector('#f1')!.addEventListener('keydown', (event) => {
      keys.push((event as KeyboardEvent).key);
    });

    await fillForm(document, [COMBOBOX_FIELD], { f1: 'LinkedIn' }, FAST);

    expect(keys).toContain('Escape');
  });
});

describe('resolveField', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it("resolves a field's selector to its matching DOM element", () => {
    document.body.innerHTML = `<input id="f1" type="text" />`;

    const el = resolveField(document, field({ id: 'f1', selector: '#f1' }));

    expect(el).toBe(document.querySelector('#f1'));
  });

  it('returns null when the selector matches nothing', () => {
    document.body.innerHTML = '';

    const el = resolveField(document, field({ id: 'f1', selector: '#does-not-exist' }));

    expect(el).toBeNull();
  });
});

/** How long a form with choices it doesn't offer may hold up a fill, and what must still be waited for. */
describe('waiting on a combobox menu', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  const combobox = (id: string) =>
    field({ id, selector: `#${id}`, category: 'question', elementRole: 'combobox' });

  /** Runs a fill on the real timings, answering what it filled and how long a candidate waited. */
  async function timedFill(fields: DetectedField[], values: Record<string, string>) {
    const start = Date.now();
    const fill = fillForm(document, fields, values).then((filled) => ({
      filled,
      ms: Date.now() - start,
    }));
    await vi.runAllTimersAsync();
    return fill;
  }

  /** A trigger with a listbox of its own; `onOpen` renders into it, on each press. */
  function menu(tag: 'button' | 'input', onOpen: (listbox: HTMLElement) => void) {
    document.body.innerHTML = `<div><${tag} id="c" role="combobox" aria-controls="m" aria-expanded="false"></${tag}><div id="m" role="listbox"></div></div>`;
    const trigger = document.querySelector<HTMLElement>('#c')!;
    const listbox = document.querySelector<HTMLElement>('#m')!;
    const presses = vi.fn(() => {
      trigger.setAttribute('aria-expanded', 'true');
      onOpen(listbox);
    });
    trigger.addEventListener('mousedown', presses);
    trigger.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') trigger.setAttribute('aria-expanded', 'false');
    });
    return { trigger, presses };
  }

  function offer(listbox: HTMLElement, label: string) {
    const option = document.createElement('div');
    option.setAttribute('role', 'option');
    option.textContent = label;
    option.addEventListener('click', () => {
      const trigger = document.querySelector<HTMLElement>('#c')!;
      if (trigger instanceof HTMLInputElement) {
        // As react-select does: the search text goes, and the choice renders beside it.
        trigger.value = '';
        trigger.insertAdjacentHTML('afterend', `<span>${label}</span>`);
      } else trigger.textContent = label;
      listbox.replaceChildren();
    });
    listbox.replaceChildren(option);
  }

  /** Ashby's location search: a pressed result stays in the input, spelled as the site has it. */
  function placeSearch(...places: string[]) {
    const { trigger } = menu('input', (listbox) => {
      listbox.replaceChildren(
        ...places.map((place) => {
          const option = document.createElement('div');
          option.setAttribute('role', 'option');
          option.textContent = place;
          option.addEventListener('click', () => {
            (trigger as HTMLInputElement).value = place;
            trigger.setAttribute('aria-expanded', 'false');
          });
          return option;
        }),
      );
    });
    return trigger as HTMLInputElement;
  }

  it('picks the place a site spells out in full', async () => {
    const trigger = placeSearch(
      'San Francisco, California, United States',
      'San Francisco, Córdoba, Argentina',
    );
    const { filled } = await timedFill([combobox('c')], { c: 'San Francisco, CA' });
    expect(filled).toEqual(['c']);
    expect(trigger.value).toBe('San Francisco, California, United States');
  });

  it('leaves a place empty when two results could be it', async () => {
    const trigger = placeSearch('Portland, Oregon, United States', 'Portland City, Oregon, USA');
    const { filled } = await timedFill([combobox('c')], { c: 'Portland, OR' });
    expect(filled).toEqual([]);
    expect(trigger.value).toBe('');
  });

  it('does not make the candidate wait twice over for each combobox that never opens', async () => {
    const ids = ['c1', 'c2', 'c3', 'c4', 'c5'];
    document.body.innerHTML = ids
      .map((id) => `<div><button id="${id}" role="combobox"></button></div>`)
      .join('');

    const { filled, ms } = await timedFill(
      ids.map(combobox),
      Object.fromEntries(ids.map((id) => [id, 'Nope'])),
    );

    expect(filled).toEqual([]);
    expect(ms).toBeLessThan(5_000);
  });

  it('shares one retry wait between searchable comboboxes, each of which gets a full first one', async () => {
    const ids = ['c1', 'c2', 'c3', 'c4', 'c5'];
    document.body.innerHTML = ids
      .map((id) => `<div><input id="${id}" role="combobox" /></div>`)
      .join('');

    const { ms } = await timedFill(
      ids.map(combobox),
      Object.fromEntries(ids.map((id) => [id, 'Nope'])),
    );

    // Five first waits of 1s are kept: a search may be on the network. Five more are not.
    expect(ms).toBeLessThan(8_500);
  });

  it('stops as soon as an open menu has shown its choices, and does not ask it again', async () => {
    const { trigger, presses } = menu('button', (listbox) => offer(listbox, 'Otta'));

    const { filled, ms } = await timedFill([combobox('c')], { c: 'LinkedIn' });

    expect(filled).toEqual([]);
    expect(presses).toHaveBeenCalledTimes(1);
    expect(ms).toBeLessThan(700);
    // Left open, it could answer the next field.
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  it('stops when a search says nothing matched', async () => {
    const { presses } = menu('input', (listbox) => (listbox.textContent = 'No options'));

    const { ms } = await timedFill([combobox('c')], { c: 'LinkedIn' });

    expect(presses).toHaveBeenCalledTimes(1);
    // One full wait, since the answer may still be on its way, and no second one.
    expect(ms).toBeLessThan(1_700);
  });

  it('does not take “No results” as final while a search may still be answered', async () => {
    menu('input', (listbox) => {
      listbox.textContent = 'No results';
      setTimeout(() => offer(listbox, 'LinkedIn'), 600);
    });

    const { filled } = await timedFill([combobox('c')], { c: 'LinkedIn' });

    expect(filled).toEqual(['c']);
  });

  it('waits for a choice that arrives late over the network', async () => {
    menu('button', (listbox) => {
      listbox.textContent = 'Loading…';
      setTimeout(() => offer(listbox, 'LinkedIn'), 800);
    });

    const { filled } = await timedFill([combobox('c')], { c: 'LinkedIn' });

    expect(filled).toEqual(['c']);
  });

  it('does not take default options for the results of a search still running', async () => {
    menu('input', (listbox) => {
      offer(listbox, 'Otta');
      setTimeout(() => offer(listbox, 'LinkedIn'), 800);
    });

    const { filled } = await timedFill([combobox('c')], { c: 'LinkedIn' });

    expect(filled).toEqual(['c']);
  });

  it('does not take the choices of a menu marked busy as final', async () => {
    menu('button', (listbox) => {
      listbox.setAttribute('aria-busy', 'true');
      offer(listbox, 'Otta');
      setTimeout(() => {
        listbox.removeAttribute('aria-busy');
        offer(listbox, 'LinkedIn');
      }, 800);
    });

    const { filled } = await timedFill([combobox('c')], { c: 'LinkedIn' });

    expect(filled).toEqual(['c']);
  });

  it('keeps waiting while a menu is still filling in', async () => {
    menu('button', (listbox) => {
      ['A', 'B', 'C', 'LinkedIn'].forEach((label, i) =>
        setTimeout(() => offer(listbox, label), 200 * i),
      );
    });

    const { filled } = await timedFill([combobox('c')], { c: 'LinkedIn' });

    expect(filled).toEqual(['c']);
  });
});

describe('attachResumeFile', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it("sets the file input's files and dispatches a change event", async () => {
    document.body.innerHTML = `<input type="file" id="resume" />`;
    const input = document.querySelector<HTMLInputElement>('#resume')!;
    let changeEventFired = false;
    input.addEventListener('change', () => {
      changeEventFired = true;
    });
    const file = new File(['%PDF-1.4 ...'], 'resume.pdf', { type: 'application/pdf' });

    await attachResumeFile(input, file, 0);

    expect(input.files).toHaveLength(1);
    expect(input.files?.[0]).toBe(file);
    expect(changeEventFired).toBe(true);
  });

  it('bubbles the drag/drop sequence up to an ancestor dropzone wrapper, for widgets that only listen there', async () => {
    document.body.innerHTML = `<div class="dropzone"><input type="file" id="resume" /></div>`;
    const input = document.querySelector<HTMLInputElement>('#resume')!;
    const dropzone = document.querySelector('.dropzone')!;
    const dropzoneEvents: string[] = [];
    for (const type of ['dragenter', 'dragover', 'drop']) {
      dropzone.addEventListener(type, () => dropzoneEvents.push(type));
    }
    const file = new File(['%PDF-1.4 ...'], 'resume.pdf', { type: 'application/pdf' });

    await attachResumeFile(input, file, 0);

    expect(dropzoneEvents).toEqual(['dragenter', 'dragover', 'drop']);
  });

  it('falls back to the drag sequence only after change, so a dropzone sees the real file first', async () => {
    document.body.innerHTML = `<input type="file" id="resume" />`;
    const input = document.querySelector<HTMLInputElement>('#resume')!;
    const inputEvents: string[] = [];
    for (const type of ['dragenter', 'dragover', 'drop', 'change']) {
      input.addEventListener(type, () => inputEvents.push(type));
    }
    const file = new File(['%PDF-1.4 ...'], 'resume.pdf', { type: 'application/pdf' });

    await attachResumeFile(input, file, 0);

    expect(inputEvents).toEqual(['change', 'dragenter', 'dragover', 'drop']);
  });

  it("exposes the file through the drop event's `dataTransfer.items`, the list react-dropzone reads", async () => {
    // react-dropzone (Ashby) reads `items` whenever it is truthy and ignores `files`, so an `items`
    // stub without a length makes it extract no files.
    document.body.innerHTML = `<input type="file" id="resume" />`;
    const input = document.querySelector<HTMLInputElement>('#resume')!;
    const file = new File(['%PDF-1.4 ...'], 'resume.pdf', { type: 'application/pdf' });
    let dropped: DataTransfer | null = null;
    input.addEventListener('drop', (event) => {
      dropped = (event as DragEvent).dataTransfer;
    });

    await attachResumeFile(input, file, 0);

    const items = dropped!.items;
    expect(items).toHaveLength(1);
    expect(Array.from(items as unknown as ArrayLike<DataTransferItem>)[0]!.kind).toBe('file');
  });

  /** Which of the two deliveries a dropzone around the input saw. */
  function dropzone(onFile: (type: string, input: HTMLInputElement) => void = () => {}) {
    document.body.innerHTML = `<form><div class="zone"><input type="file" id="resume" /><p></p></div></form>`;
    const input = document.querySelector<HTMLInputElement>('#resume')!;
    const seen: string[] = [];
    for (const type of ['change', 'drop'])
      document.querySelector('.zone')!.addEventListener(type, () => {
        seen.push(type);
        onFile(type, input);
      });
    return { input, seen, status: document.querySelector('p')! };
  }
  const resume = () => new File(['%PDF'], 'resume.pdf', { type: 'application/pdf' });

  it('delivers the file once to a widget that takes it on change and would take a drop too', async () => {
    const { input, seen, status } = dropzone(() => (status.textContent = 'Uploading…'));

    await expect(attachResumeFile(input, resume(), 0)).resolves.toBe(true);

    expect(seen).toEqual(['change']);
  });

  it('waits for a widget that reacts a moment later before trying the drop', async () => {
    const { input, seen, status } = dropzone(() => {
      setTimeout(() => (status.textContent = 'resume.pdf'), 5);
    });

    await attachResumeFile(input, resume(), 40);

    expect(seen).toEqual(['change']);
  });

  it('counts a file the widget took over and emptied its input of', async () => {
    const { input, status } = dropzone((_type, el) => {
      Object.defineProperty(el, 'files', { value: [], configurable: true });
      status.textContent = 'resume.pdf (12 KB)';
    });

    await expect(attachResumeFile(input, resume(), 0)).resolves.toBe(true);
  });

  it('does not count one the widget emptied its input of to refuse', async () => {
    const { input, status } = dropzone((_type, el) => {
      Object.defineProperty(el, 'files', { value: [], configurable: true });
      status.textContent = 'File type not supported';
    });

    await expect(attachResumeFile(input, resume(), 0)).resolves.toBe(false);
  });

  it('still tries the drop when only styling changed, which focus alone can do', async () => {
    const { input, seen } = dropzone((type, el) => {
      if (type === 'change') el.parentElement!.className = 'zone is-focused';
    });

    await attachResumeFile(input, resume(), 0);

    expect(seen).toEqual(['change', 'drop']);
  });

  it('still tries the drop when something outside the widget changed', async () => {
    const { input, seen } = dropzone((type) => {
      if (type === 'change') document.querySelector('form')!.append(document.createElement('hr'));
    });

    await attachResumeFile(input, resume(), 0);

    expect(seen).toEqual(['change', 'drop']);
  });

  it('does not drop onto an input the widget has replaced', async () => {
    const { input, seen, status } = dropzone((_type, el) => {
      el.remove();
      status.textContent = 'resume.pdf';
    });

    await expect(attachResumeFile(input, resume(), 0)).resolves.toBe(true);

    expect(seen).toEqual(['change']);
  });
});

describe('fillPage', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('returns null synchronously when this frame owns none of the requested fields', () => {
    document.body.innerHTML = `<input id="other" />`;

    expect(
      fillPage(document, [field({ selector: '#missing' })], { f1: 'x' }, undefined, FAST),
    ).toBe(null);
  });

  it('returns an honest empty result from a frame that owns the form but received no values', async () => {
    document.body.innerHTML = `<input id="f1" />`;

    const pending = fillPage(document, [field({})], {}, undefined, FAST);

    expect(pending).toBeInstanceOf(Promise);
    await expect(pending).resolves.toEqual({
      ok: true,
      filledFieldIds: [],
      resumeAttached: false,
    });
  });

  it('assembles filledFieldIds from the values that survive the verification settle', async () => {
    document.body.innerHTML = `<input id="f1" /><input id="f2" />`;
    const reverting = document.querySelector<HTMLInputElement>('#f1')!;
    reverting.addEventListener('input', () => setTimeout(() => (reverting.value = ''), 0));

    await expect(
      fillPage(
        document,
        [field({ id: 'f1', selector: '#f1' }), field({ id: 'f2', selector: '#f2' })],
        { f1: 'first', f2: 'second' },
        undefined,
        FAST,
      ),
    ).resolves.toMatchObject({ filledFieldIds: ['f2'] });
  });

  it('prefers a required resume upload and reports the attachment from the input state', async () => {
    document.body.innerHTML = `
      <input id="decoy" type="file" />
      <input id="resume" type="file" />
    `;
    const file = new File(['%PDF'], 'resume.pdf', { type: 'application/pdf' });
    const fields = [
      field({ id: 'decoy', selector: '#decoy', category: 'resume_upload' }),
      field({ id: 'resume', selector: '#resume', category: 'resume_upload', required: true }),
    ];

    await expect(fillPage(document, fields, {}, file, FAST)).resolves.toEqual({
      ok: true,
      filledFieldIds: [],
      resumeAttached: true,
    });
    expect(document.querySelector<HTMLInputElement>('#decoy')!.files).toHaveLength(0);
    expect(document.querySelector<HTMLInputElement>('#resume')!.files?.[0]).toBe(file);
  });

  it('reports a resume rejected by the page as unattached', async () => {
    document.body.innerHTML = `<input id="resume" type="file" />`;
    const input = document.querySelector<HTMLInputElement>('#resume')!;
    input.addEventListener('change', () => {
      const empty = Object.assign([], { item: () => null });
      Object.defineProperty(input, 'files', { value: empty, configurable: true });
    });
    const file = new File(['%PDF'], 'resume.pdf', { type: 'application/pdf' });

    await expect(
      fillPage(
        document,
        [field({ id: 'resume', selector: '#resume', category: 'resume_upload' })],
        {},
        file,
        FAST,
      ),
    ).resolves.toMatchObject({ resumeAttached: false });
  });
});
