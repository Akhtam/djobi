import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('content script', () => {
  let loaded: { stopReporting: () => void } | null = null;

  /**
   * Imports the content script fresh, and remembers it so `afterEach` can stop it watching. The
   * module is a singleton over the one shared jsdom `document`: an instance left running goes on
   * observing that document and reporting into the *next* test's `chrome` stub.
   */
  async function loadContentScript() {
    loaded = await import('./index');
    return loaded;
  }

  /**
   * Lets `detect.ts`'s re-report debounce elapse on fake timers, flushing the observer's microtasks
   * — asserting "nothing reported" needs the window to actually pass.
   */
  async function letTheDebounceSettle() {
    vi.useFakeTimers();
    try {
      await vi.advanceTimersByTimeAsync(800);
    } finally {
      vi.useRealTimers();
    }
  }

  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    loaded?.stopReporting();
    loaded = null;
    document.body.innerHTML = '';
    sessionStorage.clear();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('reports the detected fields via REPORT_JOB_PAGE when the page is a job application page', async () => {
    document.body.innerHTML = `
      <main>
        <h1>Senior Engineer at Acme</h1>
        <form>
          <label for="email-field">Email</label>
          <input id="email-field" type="text" />
          <input type="file" name="resume" />
        </form>
      </main>
    `;
    const sendMessage = vi.fn();
    vi.stubGlobal('chrome', { runtime: { sendMessage, onMessage: { addListener: vi.fn() } } });

    await loadContentScript();

    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({
          type: 'REPORT_JOB_PAGE',
          fields: expect.arrayContaining([expect.objectContaining({ category: 'email' })]),
        }),
      }),
      expect.any(Function),
    );
  });

  it('does not report anything when the page is not a job application page', async () => {
    document.body.innerHTML = `<main><h1>About Acme</h1></main>`;
    const sendMessage = vi.fn();
    vi.stubGlobal('chrome', { runtime: { sendMessage, onMessage: { addListener: vi.fn() } } });

    await loadContentScript();

    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('answers an explicit scrape request with the focused Job Description', async () => {
    document.body.innerHTML = `
      <main>
        <article class="job-description">
          <h1>Senior Engineer</h1>
          <h2>About the role</h2>
          <p>Acme builds reliable infrastructure for engineering organizations around the world. This role partners closely with product and customer teams to solve important operational problems.</p>
          <h2>What you'll bring</h2>
          <p>You have extensive TypeScript experience and have operated distributed systems in production.</p>
        </article>
      </main>
    `;
    let listener!: (
      message: { type: string },
      sender: unknown,
      sendResponse: (response: unknown) => void,
    ) => boolean;
    const sendMessage = vi.fn();
    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage,
        onMessage: { addListener: vi.fn((registered) => (listener = registered)) },
      },
    });
    await loadContentScript();
    const sendResponse = vi.fn();

    expect(listener({ type: 'SCRAPE_JOB_DESCRIPTION' }, {}, sendResponse)).toBe(true);

    await vi.waitFor(() =>
      expect(sendResponse).toHaveBeenCalledWith({
        candidate: expect.objectContaining({
          source: 'dom',
          text: expect.stringContaining("What you'll bring"),
        }),
      }),
    );
  });

  it("reports the job page once an ATS embed widget (e.g. Ashby on a company's own domain) renders its form in asynchronously", async () => {
    document.body.innerHTML = `<main><h1>Careers at Acme</h1><div id="ashby_embed"></div></main>`;
    const sendMessage = vi.fn();
    vi.stubGlobal('chrome', { runtime: { sendMessage, onMessage: { addListener: vi.fn() } } });

    await loadContentScript();
    expect(sendMessage).not.toHaveBeenCalled();

    document.querySelector('#ashby_embed')!.innerHTML = `<input type="file" name="resume" />`;

    await vi.waitFor(() =>
      expect(sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          payload: expect.objectContaining({ type: 'REPORT_JOB_PAGE' }),
        }),
        expect.any(Function),
      ),
    );
  });

  it("re-reports when the form changes after the first detection, so a form that mounted in pieces isn't left half-detected", async () => {
    document.body.innerHTML = `<main><form><input type="file" name="resume" /></form></main>`;
    const sendMessage = vi.fn();
    vi.stubGlobal('chrome', { runtime: { sendMessage, onMessage: { addListener: vi.fn() } } });

    await loadContentScript();
    expect(sendMessage).toHaveBeenCalledTimes(1);

    document.querySelector('form')!.innerHTML += `
      <label for="email-field">Email</label>
      <input id="email-field" type="text" />
    `;

    await letTheDebounceSettle();

    expect(sendMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({
          fields: expect.arrayContaining([expect.objectContaining({ category: 'email' })]),
        }),
      }),
      expect.any(Function),
    );
  });

  it("doesn't re-report an unchanged page — every report invalidates that frame's in-flight API enrichment", async () => {
    document.body.innerHTML = `<main><form><input type="file" name="resume" /></form></main>`;
    const sendMessage = vi.fn();
    vi.stubGlobal('chrome', { runtime: { sendMessage, onMessage: { addListener: vi.fn() } } });

    await loadContentScript();
    expect(sendMessage).toHaveBeenCalledTimes(1);

    // A re-render that changes no field and no text — the shape of the DOM churn a React ATS form
    // produces constantly while the candidate is looking at it.
    document.querySelector('form')!.appendChild(document.createElement('span'));
    await letTheDebounceSettle();

    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it('stops reporting when the extension has been reloaded out from under it, instead of failing silently forever', async () => {
    document.body.innerHTML = `<main><form><input type="file" name="resume" /></form></main>`;
    const sendMessage = vi.fn(() => {
      throw new Error('Extension context invalidated.');
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('chrome', { runtime: { sendMessage, onMessage: { addListener: vi.fn() } } });

    await loadContentScript();
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('orphaned'), expect.any(Error));

    document.querySelector('form')!.innerHTML += `<input id="email-field" type="text" />`;
    await letTheDebounceSettle();

    expect(sendMessage).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('answers SCAN_PAGE with a fresh scan of the page as it stands now', async () => {
    document.body.innerHTML = `<main><form><input type="file" name="resume" /></form></main>`;
    let listener: (
      message: unknown,
      sender: unknown,
      sendResponse: (r: unknown) => void,
    ) => void = () => {};
    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage: vi.fn(),
        onMessage: { addListener: (fn: typeof listener) => (listener = fn) },
      },
    });

    await loadContentScript();
    // Mounted *after* the page was first reported — exactly what the Fill Step would otherwise
    // miss.
    document.querySelector('form')!.innerHTML += `
      <label for="email-field">Email</label>
      <input id="email-field" type="text" />
    `;

    const sendResponse = vi.fn();
    listener({ type: 'SCAN_PAGE' }, {}, sendResponse);

    expect(sendResponse).toHaveBeenCalledWith(
      expect.objectContaining({
        fields: expect.arrayContaining([expect.objectContaining({ category: 'email' })]),
      }),
    );
  });

  it("answers SCAN_PAGE with the fields it can find even on a page the detection heuristic doesn't recognize, since the user picked this tab and asked it to fill", async () => {
    // No file input and no resume/LinkedIn-labelled field: `isJobApplicationPage` says no.
    document.body.innerHTML = `
      <main><form>
        <label for="email-field">Email</label>
        <input id="email-field" type="text" />
      </form></main>
    `;
    let listener: (
      message: unknown,
      sender: unknown,
      sendResponse: (r: unknown) => void,
    ) => void = () => {};
    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage: vi.fn(),
        onMessage: { addListener: (fn: typeof listener) => (listener = fn) },
      },
    });

    await loadContentScript();
    const sendResponse = vi.fn();
    listener({ type: 'SCAN_PAGE' }, {}, sendResponse);

    expect(sendResponse).toHaveBeenCalledWith(
      expect.objectContaining({
        fields: expect.arrayContaining([expect.objectContaining({ category: 'email' })]),
      }),
    );
  });

  it('stays silent on SCAN_PAGE in a frame with no fields, so the reply comes from the frame that has them', async () => {
    document.body.innerHTML = `<main><h1>Careers at Acme</h1></main>`;
    let listener: (
      message: unknown,
      sender: unknown,
      sendResponse: (r: unknown) => void,
    ) => void = () => {};
    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage: vi.fn(),
        onMessage: { addListener: (fn: typeof listener) => (listener = fn) },
      },
    });

    await loadContentScript();
    const sendResponse = vi.fn();

    expect(listener({ type: 'SCAN_PAGE' }, {}, sendResponse)).toBe(false);
    expect(sendResponse).not.toHaveBeenCalled();
  });

  it('stays silent on FILL_FORM in a frame holding none of the fields, so the real frame is the one that answers', async () => {
    // A third-party iframe — an invisible hCaptcha, a tag-manager pixel — gets its own copy of this
    // content script, resolves none of the fields, and used to answer `filledFieldIds: []`
    // immediately. `chrome.tabs.sendMessage` resolves with whichever frame replies first, and this
    // one always beat the frame that actually owns the form, since that one waits out `fillForm`'s
    // verification settle. The Fill Step then reported "nothing filled" for a form it had just
    // filled correctly.
    document.body.innerHTML = `<main><h1>hCaptcha challenge</h1></main>`;
    let listener: (
      message: unknown,
      sender: unknown,
      sendResponse: (r: unknown) => void,
    ) => void = () => {};
    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage: vi.fn(),
        onMessage: { addListener: (fn: typeof listener) => (listener = fn) },
      },
    });

    await loadContentScript();
    const sendResponse = vi.fn();

    expect(
      listener(
        {
          type: 'FILL_FORM',
          fields: [
            {
              id: 'f1',
              label: 'Email',
              inputType: 'text',
              selector: '#email-field',
              category: 'email',
              required: false,
              elementRole: 'native',
            },
          ],
          values: { f1: 'jane@example.com' },
        },
        {},
        sendResponse,
      ),
      // `false`, not `true`: no async reply is coming, so the message channel must not be held
      // open.
    ).toBe(false);
    // Given a moment in case a reply were on its way — the point is that none ever is.
    await Promise.resolve();
    expect(sendResponse).not.toHaveBeenCalled();
  });

  it('fills the form when it receives a FILL_FORM message', async () => {
    document.body.innerHTML = `<main><input id="email-field" type="text" /></main>`;
    let listener: (
      message: unknown,
      sender: unknown,
      sendResponse: (r: unknown) => void,
    ) => void = () => {};
    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage: vi.fn(),
        onMessage: { addListener: (fn: typeof listener) => (listener = fn) },
      },
    });

    await loadContentScript();
    const sendResponse = vi.fn();
    expect(
      listener(
        {
          type: 'FILL_FORM',
          fields: [
            {
              id: 'f1',
              label: 'Email',
              inputType: 'text',
              selector: '#email-field',
              category: 'email',
              required: false,
              elementRole: 'native',
            },
          ],
          values: { f1: 'jane@example.com' },
        },
        {},
        sendResponse,
      ),
    ).toBe(true);
    // `fillForm` verifies what it wrote after letting the page settle, so the reply is a timer
    // away rather than a microtask away — see `content/fillForm.ts`.
    await vi.waitFor(() => expect(sendResponse).toHaveBeenCalled());

    expect(document.querySelector<HTMLInputElement>('#email-field')!.value).toBe(
      'jane@example.com',
    );
    // The field verified as still holding its value, so it's reported filled.
    expect(sendResponse).toHaveBeenCalledWith({
      ok: true,
      filledFieldIds: ['f1'],
      resumeAttached: false,
    });
  });

  it('reports the candidate submitting a form it filled, naming the run the fill belonged to', async () => {
    document.body.innerHTML = `<main><form><input id="email-field" type="text" /><button type="submit">Submit</button></form></main>`;
    let listener: (
      message: unknown,
      sender: unknown,
      sendResponse: (r: unknown) => void,
    ) => void = () => {};
    const sendMessage = vi.fn();
    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage,
        onMessage: { addListener: (fn: typeof listener) => (listener = fn) },
      },
    });

    await loadContentScript();
    const sendResponse = vi.fn();
    listener(
      {
        type: 'FILL_FORM',
        runId: 'run-1',
        fields: [
          {
            id: 'f1',
            label: 'Email',
            inputType: 'text',
            selector: '#email-field',
            category: 'email',
            required: false,
            elementRole: 'native',
          },
        ],
        values: { f1: 'jane@example.com' },
      },
      {},
      sendResponse,
    );
    await vi.waitFor(() => expect(sendResponse).toHaveBeenCalled());

    document.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true }));

    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: { type: 'REPORT_SUBMISSION', runId: 'run-1', answers: [] },
      }),
      expect.any(Function),
    );
  });

  it('reports no submission on a page it never filled, so only a filled run can be saved this way', async () => {
    document.body.innerHTML = `<main><form><input type="file" name="resume" /><button type="submit">Submit</button></form></main>`;
    const sendMessage = vi.fn();
    vi.stubGlobal('chrome', {
      runtime: { sendMessage, onMessage: { addListener: vi.fn() } },
    });

    await loadContentScript();
    document.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true }));

    expect(sendMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ payload: expect.objectContaining({ type: 'REPORT_SUBMISSION' }) }),
      expect.anything(),
    );
  });

  it('shows the saved toast on the page when the background reports the application landed', async () => {
    document.body.innerHTML = `<main></main>`;
    let listener: (
      message: unknown,
      sender: unknown,
      sendResponse: (r: unknown) => void,
    ) => void = () => {};
    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage: vi.fn(),
        onMessage: { addListener: (fn: typeof listener) => (listener = fn) },
      },
    });

    await loadContentScript();

    expect(
      listener(
        {
          type: 'SHOW_SAVED_TOAST',
          company: 'Acme',
          roleTitle: 'Senior Engineer',
          state: 'applied',
        },
        {},
        vi.fn(),
      ),
      // Nothing to reply, so the channel must not be held open.
    ).toBe(false);
    expect(document.querySelector('#djobi-saved-toast')).not.toBeNull();
  });

  it('attaches the resume file to the resume_upload field when FILL_FORM includes one', async () => {
    document.body.innerHTML = `<main><input id="resume-field" type="file" /></main>`;
    let listener: (
      message: unknown,
      sender: unknown,
      sendResponse: (r: unknown) => void,
    ) => void = () => {};
    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage: vi.fn(),
        onMessage: { addListener: (fn: typeof listener) => (listener = fn) },
      },
    });

    await loadContentScript();
    listener(
      {
        type: 'FILL_FORM',
        fields: [
          {
            id: 'f1',
            label: 'Resume',
            inputType: 'file',
            selector: '#resume-field',
            category: 'resume_upload',
            required: false,
            elementRole: 'native',
          },
        ],
        values: {},
        resumeFile: { name: 'resume.pdf', type: 'application/pdf', bytes: [37, 80, 68, 70] },
      },
      {},
      vi.fn(),
    );
    await Promise.resolve();
    await Promise.resolve();

    const input = document.querySelector<HTMLInputElement>('#resume-field')!;
    expect(input.files).toHaveLength(1);
    const attached = input.files?.[0];
    expect(attached?.name).toBe('resume.pdf');
    expect(attached?.type).toBe('application/pdf');
    expect(attached?.size).toBe(4);
    const bytes = await new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader();
      reader.addEventListener('load', () => resolve(reader.result as ArrayBuffer));
      reader.addEventListener('error', () => reject(reader.error));
      reader.readAsArrayBuffer(attached!);
    });
    expect(Array.from(new Uint8Array(bytes))).toEqual([37, 80, 68, 70]);
  });

  it("attaches the resume to the required resume_upload field when more than one is detected (e.g. Ashby's extra unlabeled, non-required file input)", async () => {
    document.body.innerHTML = `
      <main>
        <input id="decoy-field" type="file" />
        <input id="resume-field" type="file" />
      </main>
    `;
    let listener: (
      message: unknown,
      sender: unknown,
      sendResponse: (r: unknown) => void,
    ) => void = () => {};
    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage: vi.fn(),
        onMessage: { addListener: (fn: typeof listener) => (listener = fn) },
      },
    });

    await loadContentScript();
    listener(
      {
        type: 'FILL_FORM',
        fields: [
          {
            id: 'f-decoy',
            label: '',
            inputType: 'file',
            selector: '#decoy-field',
            category: 'resume_upload',
            required: false,
            elementRole: 'native',
          },
          {
            id: 'f-resume',
            label: 'Resume',
            inputType: 'file',
            selector: '#resume-field',
            category: 'resume_upload',
            required: true,
            elementRole: 'native',
          },
        ],
        values: {},
        resumeFile: { name: 'resume.pdf', type: 'application/pdf', bytes: [37, 80, 68, 70] },
      },
      {},
      vi.fn(),
    );
    await Promise.resolve();
    await Promise.resolve();

    expect(document.querySelector<HTMLInputElement>('#resume-field')!.files).toHaveLength(1);
    expect(document.querySelector<HTMLInputElement>('#decoy-field')!.files).toHaveLength(0);
  });

  describe('reporting an unchanged form again', () => {
    const FORM = `<main><form><input type="file" name="resume" /></form></main>`;
    let sendMessage: ReturnType<typeof vi.fn>;

    beforeEach(() => {
      document.body.innerHTML = FORM;
      sendMessage = vi.fn();
      vi.stubGlobal('chrome', { runtime: { sendMessage, onMessage: { addListener: vi.fn() } } });
    });
    afterEach(() => {
      window.history.replaceState(null, '', '/');
    });

    const showPage = (persisted: boolean) =>
      window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted }));

    it('does so when the route changes, since the form may now belong to another job', async () => {
      vi.useFakeTimers();
      await loadContentScript();
      expect(sendMessage).toHaveBeenCalledTimes(1);

      window.history.pushState(null, '', '/jobs/2');
      await vi.advanceTimersByTimeAsync(1_100);

      expect(sendMessage).toHaveBeenCalledTimes(2);
      expect(sendMessage.mock.calls[1]![0]).toEqual(sendMessage.mock.calls[0]![0]);
    });

    it('does so when back/forward restores the page, whose form was dropped on leaving', async () => {
      await loadContentScript();

      showPage(true);

      expect(sendMessage).toHaveBeenCalledTimes(2);
    });

    it('does not on the pageshow of an ordinary load', async () => {
      await loadContentScript();

      showPage(false);

      expect(sendMessage).toHaveBeenCalledTimes(1);
    });

    it('does not when the restored page has no application form', async () => {
      document.body.innerHTML = '<main><p>About us</p></main>';
      await loadContentScript();

      showPage(true);

      expect(sendMessage).not.toHaveBeenCalled();
    });

    it('does not once reporting has stopped', async () => {
      const { stopReporting } = await loadContentScript();
      stopReporting();

      showPage(true);

      expect(sendMessage).toHaveBeenCalledTimes(1);
    });
  });

  describe('after a submission', () => {
    const FORM = `<form><label>Why us? <textarea id="why"></textarea></label><input type="file" /><button type="submit">Submit</button></form>`;
    const whyField = {
      id: 'f-why',
      label: 'Why us?',
      inputType: 'textarea',
      selector: '#why',
      category: 'question',
      required: false,
      elementRole: 'native',
    };

    /** Loads the script on `html`, returning how to send it a command and what it reported. */
    async function onPage(html: string) {
      document.body.innerHTML = html;
      let listener!: (message: unknown, sender: unknown, reply: (r: unknown) => void) => void;
      const sendMessage = vi.fn();
      vi.stubGlobal('chrome', {
        runtime: {
          sendMessage,
          onMessage: { addListener: (fn: typeof listener) => (listener = fn) },
        },
      });
      await loadContentScript();
      const reports = (type: string) =>
        sendMessage.mock.calls.map(([sent]) => sent.payload).filter((sent) => sent.type === type);
      const fill = async (runId?: string) => {
        const reply = vi.fn();
        const values = { 'f-why': 'Drafted.' };
        listener({ type: 'FILL_FORM', runId, fields: [whyField], values }, {}, reply);
        await vi.waitFor(() => expect(reply).toHaveBeenCalled());
      };
      const submit = () =>
        document.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true }));
      return { reports, fill, submit };
    }

    it('reports what the candidate changed on the page by hand', async () => {
      const page = await onPage(FORM);
      await page.fill('run-1');
      document.querySelector('textarea')!.value = 'Reworded by hand.';
      page.submit();
      expect(page.reports('REPORT_SUBMISSION')).toMatchObject([
        { runId: 'run-1', answers: [{ question: 'Why us?', answer: 'Reworded by hand.' }] },
      ]);
    });

    it('reports a second attempt, but not the two events of one press', async () => {
      const page = await onPage(FORM);
      await page.fill('run-1');
      vi.useFakeTimers();
      page.submit();
      page.submit();
      expect(page.reports('REPORT_SUBMISSION')).toHaveLength(1);
      vi.advanceTimersByTime(1_000);
      page.submit();
      expect(page.reports('REPORT_SUBMISSION')).toHaveLength(2);
      vi.useRealTimers();
    });

    it('reports the confirmation, whether in place of the form or on the next page', async () => {
      const page = await onPage(FORM);
      await page.fill('run-1');
      page.submit();
      document.body.innerHTML = '<h1>Thank you for applying</h1>';
      await vi.waitFor(() => expect(page.reports('REPORT_CONFIRMATION')).toHaveLength(1));

      loaded!.stopReporting();
      vi.resetModules();
      sessionStorage.setItem('djobi-submitted-at', String(Date.now()));
      const next = await onPage('<h1>Thank you for applying</h1>');
      expect(next.reports('REPORT_CONFIRMATION')).toHaveLength(1);
    });

    it('reads no page for a confirmation unless a form was just submitted', async () => {
      const page = await onPage('<h1>Thank you for applying</h1>');
      expect(page.reports('REPORT_CONFIRMATION')).toEqual([]);
    });

    it('does not watch a form that Quick Fill filled', async () => {
      const page = await onPage(FORM);
      await page.fill();
      page.submit();
      expect(page.reports('REPORT_SUBMISSION')).toEqual([]);
    });
  });
});
