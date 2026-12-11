import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { FilingRequestError, serveFilings } from './filings.ts';
import type { FilingRole } from './filings.ts';
import { getOrder, orderForm, searchOrders, storeOrder } from './orders.ts';

type Profile = {
  id: string;
  employee_code: string;
  display_name: string;
  start_date: string;
  allowance: number;
  active: boolean;
  note: string;
  correlation_ref: string;
  status: 'ACTIVE' | 'INACTIVE';
};

type Delivery = {
  id: string;
  profile_id: string;
  country: string;
  city: string;
  scheduled_at: string;
  instructions: string;
  correlation_ref: string;
  status: 'SCHEDULED';
};

const countries = [
  { code: 'US', label: 'United States' },
  { code: 'CA', label: 'Canada' },
];

const cities: Readonly<Record<string, ReadonlyArray<{ code: string; label: string }>>> = {
  US: [{ code: 'NYC', label: 'New York' }, { code: 'SEA', label: 'Seattle' }],
  CA: [{ code: 'TOR', label: 'Toronto' }, { code: 'VAN', label: 'Vancouver' }],
};

const profiles = new Map<string, Profile>([['000001', {
  id: '000001', employee_code: '000001', display_name: 'Demo Employee', start_date: '2026-01-05',
  allowance: 0, active: true, note: '', correlation_ref: '', status: 'ACTIVE',
}], ['000002', {
  id: '000002', employee_code: '000002', display_name: 'Demo Colleague', start_date: '2026-01-06',
  allowance: 0, active: true, note: '', correlation_ref: '', status: 'ACTIVE',
}]]);
const deliveries = new Map<string, Delivery>();
let nextProfile = 1001;
let nextDelivery = 1001;

const port = Number(process.env.PAGESEED_DEMO_PORT ?? '4173');
const mockAuth = process.env.PAGESEED_DEMO_AUTH === '1';
type MockRole = Exclude<FilingRole, 'local'>;
const mockRoles = new Set<MockRole>(['general', 'admin', 'dept-a', 'dept-b']);
const mockSessions = new Map<string, MockRole>();
const assets = {
  '/demo.css': ['text/css; charset=utf-8', await readFile(new URL('./demo.css', import.meta.url))],
  '/demo.js': ['text/javascript; charset=utf-8', await readFile(new URL('./demo.js', import.meta.url))],
  '/filings.js': ['text/javascript; charset=utf-8', await readFile(new URL('./filings.js', import.meta.url))],
} as const;

const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

function escapeHtml(value: string | number | boolean): string {
  return String(value).replace(/[&<>"']/g, (character) => entities[character as keyof typeof entities]);
}

function layout(title: string, body: string, section = '', loadClient = true): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title} | PageSeed Demo</title>
  <link rel="stylesheet" href="/demo.css">
  ${loadClient ? '<script src="/demo.js" defer></script>' : ''}
</head>
<body>
  <header class="site-header">
    <a class="brand" href="/">PageSeed Demo</a>
    <nav aria-label="Forms">
      <a href="/profile/new"${section === 'profile' ? ' aria-current="page"' : ''}>Profile</a>
      <a href="/delivery/new"${section === 'delivery' ? ' aria-current="page"' : ''}>Delivery</a>
      <a href="/order/new"${section === 'order' ? ' aria-current="page"' : ''}>Order</a>
      <a href="/filing/new"${section === 'filing' ? ' aria-current="page"' : ''}>Filing</a>
    </nav>
  </header>
  <main><h1>${title}</h1>${body}</main>
</body>
</html>`;
}

function formActions(label: string): string {
  return `<p class="form-error" role="alert" data-testid="form_error" hidden></p>
  <button type="submit" class="primary">${label}</button>`;
}

function profileForm(): string {
  return layout('Profile', `<form action="/profile" method="post" aria-label="Profile" novalidate>
    <div class="form-grid">
      <label>Employee code<input name="employee_code" inputmode="numeric" value="000000" aria-required="true"
        data-testid="employee_code"></label>
      <label>Display name<input name="display_name" value="Pat Sample" aria-required="true"
        data-testid="display_name"></label>
      <label>Start date<input name="start_date" type="date" value="2026-12-09" aria-required="true"
        data-testid="start_date"></label>
      <label>Allowance<input name="allowance" type="number" min="0" max="9999.99" step="0.01" value="25.5"
        aria-required="true" data-testid="allowance"></label>
      <label class="full check"><input name="active" type="checkbox" checked data-testid="active">Active</label>
      <label class="full">Note<textarea name="note" data-testid="note">Keep this note</textarea></label>
      <label class="full">Correlation reference <span class="optional">(optional)</span>
        <input name="correlation_ref" data-testid="correlation_ref" autocomplete="off"></label>
    </div>
    ${formActions('Save profile')}
  </form>`, 'profile');
}

function locationPicker(name: 'country' | 'city', label: string, code: string, value: string): string {
  return `<div class="picker" data-picker="${name}">
    <span id="${name}-label" class="field-label">${label}</span>
    <button class="combo" type="button" role="combobox" aria-expanded="false" aria-haspopup="listbox"
      aria-labelledby="${name}-label" aria-controls="${name}-options" aria-required="true"
      data-testid="${name === 'city' ? 'delivery-city' : name}" data-value="${code}">${value}</button>
    <div class="listbox" id="${name}-options" data-testid="${name}-options" role="listbox"
      aria-labelledby="${name}-label" hidden></div>
    <p class="picker-status" role="status" hidden></p>
    <input type="hidden" name="${name}" value="${code}">
  </div>`;
}

function deliveryForm(): string {
  return layout('New delivery', `<form action="/delivery" method="post" aria-label="New delivery" novalidate>
    <div class="form-grid">
      <label>Profile ID<input name="profile_id" value="000001" aria-required="true" data-testid="profile_id"></label>
      <label>Scheduled at<input name="scheduled_at" value="2026-12-10T09:00:00.000Z" aria-required="true"
        aria-describedby="schedule-format" data-testid="scheduled_at">
        <small id="schedule-format">ISO 8601 with a UTC offset, e.g. 2026-12-10T09:00:00Z</small></label>
      ${locationPicker('country', 'Country', 'US', 'United States')}
      ${locationPicker('city', 'City', 'NYC', 'New York')}
      <label class="full">Instructions<textarea name="instructions" data-testid="instructions">Keep delivery instructions</textarea></label>
      <label class="full">Correlation reference<input name="correlation_ref" data-testid="correlation_ref"></label>
    </div>
    ${formActions('Save delivery')}
  </form>`, 'delivery');
}

function details(title: string, kind: 'profile' | 'delivery' | 'order', rows: [string, string, string | number | boolean][]): string {
  const fields = rows.map(([label, key, value]) =>
    `<div><dt>${label}</dt><dd data-testid="${kind}-${key}">${escapeHtml(value)}</dd></div>`).join('');
  return layout(title, `<dl class="details">${fields}</dl><a href="/${kind}/new">Create another</a>`, kind);
}

function profileDetails(profile: Profile): string {
  return details('Profile details', 'profile', [
    ['Profile ID', 'id', profile.id], ['Employee code', 'employee-code', profile.employee_code],
    ['Name', 'display-name', profile.display_name], ['Start date', 'start-date', profile.start_date],
    ['Allowance', 'allowance', profile.allowance], ['Active', 'active', profile.active],
    ['Note', 'note', profile.note], ['Status', 'status', profile.status],
    ['Correlation reference', 'correlation-ref', profile.correlation_ref],
  ]);
}

function deliveryDetails(delivery: Delivery): string {
  return details('Delivery details', 'delivery', [
    ['Delivery ID', 'id', delivery.id], ['Profile ID', 'profile-id', delivery.profile_id],
    ['Country', 'country-value', delivery.country], ['City', 'city-value', delivery.city],
    ['Scheduled at (UTC)', 'scheduled-at', delivery.scheduled_at],
    ['Instructions', 'instructions', delivery.instructions], ['Status', 'status', delivery.status],
  ]);
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function redirect(res: ServerResponse, location: string, cookie?: string) {
  res.writeHead(303, {
    Location: location,
    'Cache-Control': 'no-store',
    ...(cookie ? { 'Set-Cookie': cookie } : {}),
  });
  res.end();
}

function mockToken(req: IncomingMessage) {
  return /(?:^|;\s*)pageseed_demo_auth=([\w-]+)/.exec(req.headers.cookie ?? '')?.[1];
}

async function signInRole(req: IncomingMessage): Promise<MockRole> {
  let encoded = '';
  req.setEncoding('utf8');
  for await (const chunk of req) {
    encoded += chunk;
    if (encoded.length > 1024) throw new RequestError(413, 'Sign-in selection is too large.');
  }
  const role = new URLSearchParams(encoded).get('role') ?? 'general';
  if (!mockRoles.has(role as MockRole)) throw new RequestError(422, 'Choose a demo role.');
  return role as MockRole;
}

async function handleDemoAuth(req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
  if (!mockAuth || (req.method === 'GET' && (path === '/health' || Object.hasOwn(assets, path)))) return false;
  const token = mockToken(req);
  if (req.method === 'GET' && path === '/login') {
    html(res, 200, layout('Demo sign in', `<form method="post" action="/login" data-testid="demo-sign-in">
      <label>Demo role<select name="role" data-testid="demo-role">
        <option value="general">General</option><option value="admin">Admin</option>
        <option value="dept-a">Department A</option><option value="dept-b">Department B</option>
      </select></label>
      <button type="submit" class="primary">Sign in</button></form>`, '', false));
    return true;
  }
  if (req.method === 'POST' && (path === '/login' || path === '/logout')) {
    if (req.headers.origin !== `http://${req.headers.host}`) throw new RequestError(403, 'Open the PageSeed Demo to sign in.');
    const role = path === '/login' ? await signInRole(req) : undefined;
    if (token) mockSessions.delete(token);
    if (!role) redirect(res, '/login', 'pageseed_demo_auth=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax');
    else {
      const newSession = randomUUID();
      mockSessions.set(newSession, role);
      redirect(res, '/', `pageseed_demo_auth=${newSession}; Path=/; HttpOnly; SameSite=Lax`);
    }
    return true;
  }
  if (token && mockSessions.has(token)) return false;
  if (req.method === 'GET' && !path.startsWith('/api/')) redirect(res, '/login');
  else json(res, 401, { error: 'Sign in to the demo.' });
  return true;
}

function html(res: ServerResponse, status: number, body: string): void {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

class RequestError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function formBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  if (!req.headers['content-type']?.startsWith('application/json')) {
    throw new RequestError(415, 'Use a JSON form submission.');
  }
  if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) {
    throw new RequestError(403, 'Open the PageSeed Demo directly to use the form.');
  }
  let body = '';
  req.setEncoding('utf8');
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 16_384) {
      throw new RequestError(413, 'Form submission is too large.');
    }
  }
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    throw new RequestError(400, 'Invalid JSON form submission.');
  }
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    throw new RequestError(400, 'Expected a form object.');
  }
  return data as Record<string, unknown>;
}

function requireText(data: Record<string, unknown>, key: string): string {
  const value = data[key];
  if (typeof value !== 'string') {
    throw new RequestError(422, `Missing text field: ${key}.`);
  }
  return value;
}

function isCalendarDate(text: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const date = new Date(`${text}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === text;
}

function saveProfile(data: Record<string, unknown>): Profile {
  const employeeCode = requireText(data, 'employee_code');
  const displayName = requireText(data, 'display_name');
  const startDate = requireText(data, 'start_date');
  const allowance = requireText(data, 'allowance');
  const note = requireText(data, 'note');
  const reference = requireText(data, 'correlation_ref');
  const active = data.active;

  if (!/^\d{6}$/.test(employeeCode)) {
    throw new RequestError(422, 'Employee code must contain exactly six digits.');
  }
  if (!displayName.trim()) {
    throw new RequestError(422, 'Display name is required.');
  }
  if (!isCalendarDate(startDate)) {
    throw new RequestError(422, 'Start date must be a valid calendar date.');
  }
  if (!/^\d+(\.\d{1,2})?$/.test(allowance) || Number(allowance) > 9999.99) {
    throw new RequestError(422, 'Allowance must be between 0 and 9999.99 with at most two decimal places.');
  }
  if (typeof active !== 'boolean') {
    throw new RequestError(422, 'Active must be true or false.');
  }
  if (reference && findProfiles(reference).length > 0) {
    throw new RequestError(409, 'A profile already exists for this correlation reference.');
  }

  const profile: Profile = {
    id: `P-${nextProfile++}`,
    employee_code: employeeCode,
    display_name: displayName,
    start_date: startDate,
    allowance: Number(allowance),
    active,
    note,
    correlation_ref: reference,
    status: active ? 'ACTIVE' : 'INACTIVE',
  };
  profiles.set(profile.id, profile);
  return profile;
}

function findProfiles(reference: string): Profile[] {
  return [...profiles.values()].filter((profile) => profile.correlation_ref === reference);
}

function saveDelivery(data: Record<string, unknown>): Delivery {
  const profileId = requireText(data, 'profile_id');
  const country = requireText(data, 'country');
  const city = requireText(data, 'city');
  const scheduledAt = requireText(data, 'scheduled_at');
  const instructions = requireText(data, 'instructions');
  const reference = requireText(data, 'correlation_ref');
  if (!profiles.has(profileId)) {
    throw new RequestError(422, 'Profile ID does not exist.');
  }
  if (!countries.some(({ code }) => code === country)) {
    throw new RequestError(422, 'Choose a valid country.');
  }
  if (!cities[country]?.some(({ code }) => code === city)) {
    throw new RequestError(422, 'Choose a city in the selected country.');
  }
  const scheduled = new Date(scheduledAt);
  if (!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.test(scheduledAt) ||
      !isCalendarDate(scheduledAt.slice(0, 10)) ||
      !Number.isFinite(scheduled.getTime())) {
    throw new RequestError(422, 'Scheduled at must include a valid date, time and UTC offset.');
  }
  if (reference && [...deliveries.values()].some(row => row.correlation_ref === reference)) {
    throw new RequestError(409, 'A delivery already exists for this correlation reference.');
  }

  const delivery: Delivery = {
    id: `D-${nextDelivery++}`,
    profile_id: profileId,
    country,
    city,
    scheduled_at: scheduled.toISOString(),
    instructions,
    correlation_ref: reference,
    status: 'SCHEDULED',
  };
  deliveries.set(delivery.id, delivery);
  return delivery;
}

async function serve(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (req.headers.host !== `127.0.0.1:${port}` && req.headers.host !== `localhost:${port}`) {
    throw new RequestError(403, 'Open the PageSeed Demo on localhost.');
  }
  const url = new URL(req.url ?? '/', `http://${req.headers.host}`);
  const path = url.pathname;
  if (await handleDemoAuth(req, res, path)) return;
  const role = mockAuth ? mockSessions.get(mockToken(req) ?? '') ?? 'general' : 'local';
  if (await serveFilings(req, res, url, {
    role, formBody, html, json, escapeHtml, layout: (title, body) => layout(title, body, 'filing', false),
  })) return;
  if (req.method === 'POST') {
    if (path === '/profile') {
      const profile = saveProfile(await formBody(req));
      json(res, 201, { id: profile.id });
      return;
    }
    if (path === '/delivery') {
      const delivery = saveDelivery(await formBody(req));
      json(res, 201, { id: delivery.id });
      return;
    }
    if (path === '/order') {
      const result = storeOrder(await formBody(req), isCalendarDate);
      if (result.status !== 201) throw new RequestError(result.status, result.error);
      json(res, 201, { id: result.order.id });
      return;
    }
    throw new RequestError(404, 'Form not found.');
  }
  if (req.method !== 'GET') {
    throw new RequestError(405, 'Unsupported method.');
  }

  if (path === '/health') {
    json(res, 200, { status: 'ok' });
    return;
  }
  if (path === '/demo.css' || path === '/demo.js' || path === '/filings.js') {
    const [contentType, body] = assets[path];
    res.writeHead(200, { 'Content-Type': contentType });
    res.end(body);
    return;
  }
  if (path === '/') {
    html(res, 200, layout('Demo forms', `<ul class="entry-links"><li><a href="/profile/new">Create a profile</a></li>
      <li><a href="/delivery/new">Schedule a delivery</a></li><li><a href="/order/new">Create an order</a></li>
      <li><a href="/filing/new">Create a filing</a></li></ul>`));
    return;
  }
  if (path === '/profile/new' || path === '/delivery/new') {
    html(res, 200, path === '/profile/new' ? profileForm() : deliveryForm());
    return;
  }
  if (path === '/order/new') {
    const requestCode = escapeHtml(url.searchParams.get('request_code') ?? '');
    html(res, 200, layout('New order', orderForm.replace('name="request_code"', `name="request_code" value="${requestCode}"`), 'order'));
    return;
  }
  if (path === '/api/locations') {
    const kind = url.searchParams.get('kind');
    const country = url.searchParams.get('country') ?? '';
    const options = kind === 'countries' ? countries : cities[country];
    if ((kind !== 'countries' && kind !== 'cities') || !Array.isArray(options)) {
      throw new RequestError(400, 'Unknown country or location type.');
    }
    await delay(180);
    json(res, 200, { options });
    return;
  }
  if (path === '/api/profiles') {
    const reference = url.searchParams.get('correlation_ref');
    if (!reference) throw new RequestError(400, 'Provide a correlation reference.');
    json(res, 200, { records: findProfiles(reference) });
    return;
  }
  if (path === '/api/deliveries' || path === '/api/orders') {
    const reference = url.searchParams.get('correlation_ref');
    if (!reference) throw new RequestError(400, 'Provide a correlation reference.');
    const records = path === '/api/orders' ? searchOrders(reference) :
      [...deliveries.values()].filter(row => row.correlation_ref === reference);
    json(res, 200, { records });
    return;
  }
  const orderPath = /^(\/api\/orders|\/order)\/([\w-]+)$/.exec(path);
  if (orderPath) {
    const order = getOrder(orderPath[2] ?? '');
    if (!order) throw new RequestError(404, 'Order not found.');
    if (orderPath[1] === '/api/orders') json(res, 200, order);
    else html(res, 200, details('Order details', 'order', [
      ['Order ID', 'id', order.id], ['Status', 'status', order.status],
      ['Priority', 'priority', order.priority], ['Needed on', 'needed-on', order.needed_on],
      ['Items', 'items', order.items.map(row => `${row.line_no}: ${row.sku} × ${row.quantity}`).join(' · ')],
    ]));
    return;
  }

  const profilePath = /^(\/api\/profiles|\/profile)\/([\w-]+)$/.exec(path);
  if (profilePath) {
    const profile = profiles.get(profilePath[2] ?? '');
    if (!profile) throw new RequestError(404, 'Profile not found.');
    if (profilePath[1] === '/profile') html(res, 200, profileDetails(profile));
    else json(res, 200, profile);
    return;
  }
  const deliveryPath = /^(\/api\/deliveries|\/delivery)\/([\w-]+)$/.exec(path);
  if (deliveryPath) {
    const delivery = deliveries.get(deliveryPath[2] ?? '');
    if (!delivery) throw new RequestError(404, 'Delivery not found.');
    if (deliveryPath[1] === '/delivery') html(res, 200, deliveryDetails(delivery));
    else json(res, 200, delivery);
    return;
  }
  throw new RequestError(404, 'Page not found.');
}

createServer(async (req, res) => {
  try {
    await serve(req, res);
  } catch (error) {
    if (error instanceof RequestError || error instanceof FilingRequestError) {
      json(res, error.status, { error: error.message });
    } else {
      console.error(error);
      json(res, 500, { error: 'Unexpected demo server error.' });
    }
  }
}).listen(port, '127.0.0.1', () => {
  console.log(`PageSeed Demo is available at http://127.0.0.1:${port}`);
});
