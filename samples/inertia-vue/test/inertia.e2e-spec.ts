import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import app from '../src/app';
import { loadAssets } from '../src/assets';

// Sends the requests the Inertia client sends (X-Inertia, X-Inertia-Version,
// partial reload headers), in-process with Fastify's inject().
const version = loadAssets()?.version ?? '';
const visit = (headers: Record<string, string> = {}) => ({
  'x-inertia': 'true',
  'x-inertia-version': version,
  ...headers,
});
const cookieOf = (res: { headers: Record<string, unknown> }) =>
  String(res.headers['set-cookie']).split(';')[0];

describe('Inertia sample (e2e)', () => {
  beforeAll(async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await app.run(0);
  });

  afterAll(async () => {
    await app.close();
  });

  it('serves the first visit as HTML with the page object', async () => {
    const res = await app.inject('/contacts');
    expect(res.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(res.body).toContain('<div id="app"></div>');
    const json = res.body.match(/<script data-page="app" type="application\/json">(.*?)<\/script>/)![1];
    const page = JSON.parse(json);
    expect(page.component).toBe('Contacts/Index');
    expect(page.props.appName).toBe('Megh Contacts');
    expect(page.props.contacts.length).toBeGreaterThanOrEqual(2);
  });

  it('answers client-side visits with JSON', async () => {
    const res = await app.inject({ url: '/', headers: visit() });
    expect(res.headers['x-inertia']).toBe('true');
    expect(res.json()).toMatchObject({ component: 'Home', url: '/', version });
  });

  it('reloads only the stats prop on a partial reload', async () => {
    const res = await app.inject({
      url: '/contacts',
      headers: visit({
        'x-inertia-partial-component': 'Contacts/Index',
        'x-inertia-partial-data': 'stats',
      }),
    });
    expect(Object.keys(res.json().props).sort()).toEqual(['errors', 'stats']);
  });

  it('sends validation errors back to the form', async () => {
    const post = await app.inject({
      method: 'POST',
      url: '/contacts',
      payload: { name: 'A', email: 'nope' },
      headers: visit({ referer: 'http://localhost/contacts/create', host: 'localhost' }),
    });
    expect(post.statusCode).toBe(303);
    expect(post.headers.location).toBe('/contacts/create');

    const form = await app.inject({
      url: '/contacts/create',
      headers: visit({ cookie: cookieOf(post) }),
    });
    expect(form.json().props.errors).toEqual({
      name: 'Name must be at least 2 characters.',
      email: 'Enter a valid email address.',
    });
  });

  it('creates and deletes a contact with 303 redirects and a flash', async () => {
    const post = await app.inject({
      method: 'POST',
      url: '/contacts',
      payload: { name: 'Cy Diaz', email: 'cy@example.com' },
      headers: visit(),
    });
    expect(post.statusCode).toBe(303);
    const list = await app.inject({ url: '/contacts', headers: visit({ cookie: cookieOf(post) }) });
    expect(list.json().props.flash.success).toBe('Added Cy Diaz.');
    const added = list.json().props.contacts.find((c: any) => c.name === 'Cy Diaz');

    const del = await app.inject({ method: 'DELETE', url: `/contacts/${added.id}`, headers: visit() });
    expect(del.statusCode).toBe(303);
  });

  it('asks the browser to reload when the assets changed', async () => {
    const res = await app.inject({ url: '/', headers: visit({ 'x-inertia-version': 'stale' }) });
    expect(res.statusCode).toBe(409);
    expect(res.headers['x-inertia-location']).toMatch(/\/$/);
  });
});
