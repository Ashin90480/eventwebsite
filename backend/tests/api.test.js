import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import bcrypt from 'bcryptjs';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import * as XLSX from 'xlsx';

let mongod;
let app;
let M; // models
let qr; // qrToken utils
let tokenA;
let tokenB;
let tokenAdmin;
let tokenLimited;
let tokenRace;
let tokenLegacy;
let limitedCoordinatorId;
let legacyCoordinatorId;

const HOUR = 3600000;
const api = (method, path, token) => {
  const r = request(app)[method](path);
  return token ? r.set('Authorization', `Bearer ${token}`) : r;
};

async function login(email, password) {
  const res = await api('post', '/api/auth/login').send({ email, password });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body.token;
}

async function makeEvent(token, over = {}) {
  const now = Date.now();
  const res = await api('post', '/api/events', token).send({
    name: 'Test Event',
    venue: 'Hall',
    startAt: new Date(now - HOUR).toISOString(),
    endAt: new Date(now + 3 * HOUR).toISOString(),
    ...over,
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.event;
}

let n = 0;
const person = (over = {}) => {
  n++;
  return { name: `Student ${n}`, email: `s${n}@example.com`, department: 'CSE', academicYear: '2nd Year', ...over };
};

async function addParticipant(token, eventId, over = {}) {
  const res = await api('post', `/api/events/${eventId}/registrations`, token).send({ ...person(over), sendEmail: false });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.registration;
}

async function tokenFor(regDbId) {
  const reg = await M.EventRegistration.findById(regDbId);
  return qr.decryptToken(reg.qrTokenCipher);
}

const open = (token, eventId, v = true) => api('put', `/api/events/${eventId}/attendance/state`, token).send({ open: v });
const scan = (token, eventId, t) => api('post', `/api/events/${eventId}/attendance/scan`, token).send({ token: t });

before(async () => {
  mongod = await MongoMemoryServer.create();
  Object.assign(process.env, {
    NODE_ENV: 'test',
    MONGODB_URI: mongod.getUri(),
    JWT_SECRET: 'j'.repeat(48),
    QR_ENCRYPTION_KEY: 'ab'.repeat(32),
    CLIENT_ORIGIN: 'http://localhost:5173',
    ENABLE_DEMO_LOGIN: 'false',
  });
  delete process.env.SMTP_HOST;
  const { connectDb } = await import('../src/config/db.js');
  await connectDb(process.env.MONGODB_URI);
  M = await import('../src/models/index.js');
  qr = await import('../src/utils/qrToken.js');
  await Promise.all([M.Coordinator, M.Event, M.EventEditRequest, M.Student, M.EventRegistration, M.Attendance].map((m) => m.init()));
  const hash = await bcrypt.hash('Password@123', 4);
  await M.Coordinator.create([
    { name: 'Coord A', email: 'a@college.edu', passwordHash: hash, eventCreationLimit: 100 },
    { name: 'Coord B', email: 'b@college.edu', passwordHash: hash, eventCreationLimit: 100 },
    { name: 'Admin', email: 'admin@college.edu', passwordHash: hash, role: 'admin' },
    { name: 'Limited Coord', email: 'limited@college.edu', passwordHash: hash },
    { name: 'Race Coord', email: 'race@college.edu', passwordHash: hash },
    { name: 'Legacy Coord', email: 'legacy@college.edu', passwordHash: hash },
  ]);
  limitedCoordinatorId = (await M.Coordinator.findOne({ email: 'limited@college.edu' }))._id;
  legacyCoordinatorId = (await M.Coordinator.findOne({ email: 'legacy@college.edu' }))._id;
  app = (await import('../src/app.js')).createApp();
  assert.equal((await import('../src/config/env.js')).mailConfigured, false);
  tokenA = await login('a@college.edu', 'Password@123');
  tokenB = await login('b@college.edu', 'Password@123');
  tokenAdmin = await login('admin@college.edu', 'Password@123');
  tokenLimited = await login('limited@college.edu', 'Password@123');
  tokenRace = await login('race@college.edu', 'Password@123');
  tokenLegacy = await login('legacy@college.edu', 'Password@123');
});

after(async () => {
  const mongoose = (await import('mongoose')).default;
  await mongoose.disconnect();
  await mongod.stop();
});

describe('CORS', () => {
  it('allows the production frontend and configured local origin', async () => {
    for (const origin of [
      'http://localhost:5173',
      'http://127.0.0.1:5173',
      'https://eventwebsite-tawny.vercel.app',
    ]) {
      const res = await request(app)
        .options('/api/auth/login')
        .set('Origin', origin)
        .set('Access-Control-Request-Method', 'POST')
        .set('Access-Control-Request-Headers', 'content-type');
      assert.equal(res.status, 204);
      assert.equal(res.headers['access-control-allow-origin'], origin);
    }
  });

  it('includes the production frontend when NODE_ENV is development', async () => {
    const previousNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'development';
    try {
      const { clientOrigins: developmentOrigins } = await import(`../src/config/env.js?dev-cors-test=${Date.now()}`);
      assert.ok(developmentOrigins.includes('https://eventwebsite-tawny.vercel.app'));
    } finally {
      process.env.NODE_ENV = previousNodeEnv;
    }
  });

  it('uses the production frontend for public links instead of localhost', async () => {
    const previous = {
      NODE_ENV: process.env.NODE_ENV,
      RENDER: process.env.RENDER,
      CLIENT_ORIGIN: process.env.CLIENT_ORIGIN,
      PUBLIC_APP_URL: process.env.PUBLIC_APP_URL,
      ENABLE_DEMO_LOGIN: process.env.ENABLE_DEMO_LOGIN,
    };
    try {
      process.env.NODE_ENV = 'production';
      process.env.CLIENT_ORIGIN = 'http://localhost:5173';
      delete process.env.PUBLIC_APP_URL;
      const { publicAppUrl: defaultUrl } = await import(`../src/config/env.js?prod-url-default=${Date.now()}`);
      assert.equal(defaultUrl, 'https://eventwebsite-tawny.vercel.app');

      process.env.PUBLIC_APP_URL = 'http://localhost:5173';
      const { publicAppUrl: localOverrideUrl } = await import(`../src/config/env.js?prod-url-local-override=${Date.now()}`);
      assert.equal(localOverrideUrl, 'https://eventwebsite-tawny.vercel.app');

      process.env.NODE_ENV = 'development';
      process.env.RENDER = 'true';
      process.env.ENABLE_DEMO_LOGIN = 'true';
      delete process.env.PUBLIC_APP_URL;
      const { publicAppUrl: renderUrl, demoEnabled: renderDemoEnabled } = await import(
        `../src/config/env.js?render-production-default=${Date.now()}`
      );
      assert.equal(renderUrl, 'https://eventwebsite-tawny.vercel.app');
      assert.equal(renderDemoEnabled, false);
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
});

describe('auth', () => {
  it('rejects wrong credentials and missing tokens', async () => {
    const bad = await api('post', '/api/auth/login').send({ email: 'a@college.edu', password: 'nope' });
    assert.equal(bad.status, 401);
    assert.equal((await api('get', '/api/dashboard')).status, 401);
  });
  it('does not register the demo login when disabled', async () => {
    assert.equal((await api('post', '/api/auth/demo-login')).status, 404);
  });
  it('changes password', async () => {
    const res = await api('put', '/api/auth/password', tokenB).send({ currentPassword: 'Password@123', newPassword: 'Password@123' });
    assert.equal(res.status, 200);
  });
});

describe('events', () => {
  it('creates, edits and computes status', async () => {
    const ev = await makeEvent(tokenA);
    assert.equal(ev.status, 'ongoing');
    assert.ok(ev.slug && ev.publicUrl.includes(ev.slug));
    const upd = await api('put', `/api/events/${ev.id}`, tokenA).send({ name: 'Renamed Event', status: 'cancelled' });
    assert.equal(upd.status, 200);
    assert.equal(upd.body.event.status, 'cancelled');
    const back = await api('put', `/api/events/${ev.id}`, tokenA).send({ status: 'auto' });
    assert.equal(back.body.event.status, 'ongoing');
  });
  it('updates registration questions without replacing other registration settings', async () => {
    const ev = await makeEvent(tokenA, { registration: { capacity: 40 } });
    const update = await api('put', `/api/events/${ev.id}`, tokenA).send({
      registration: {
        fields: [{ key: 'meal_choice', label: 'Meal choice', type: 'select', required: true, options: ['Vegetarian', 'Vegan'] }],
      },
    });
    assert.equal(update.status, 200, JSON.stringify(update.body));
    assert.equal(update.body.event.registration.capacity, 40);
    assert.deepEqual(update.body.event.registration.fields, [
      { key: 'meal_choice', label: 'Meal choice', type: 'select', required: true, options: ['Vegetarian', 'Vegan'] },
    ]);
  });
  it('requires Name and Email mappings when participant fields are mapped', async () => {
    const ev = await makeEvent(tokenA);
    const update = await api('put', `/api/events/${ev.id}`, tokenA).send({
      registration: {
        fields: [{ key: 'custom_name', label: 'Your name', type: 'text', required: true, mapsTo: 'name' }],
      },
    });
    assert.equal(update.status, 400);
    assert.equal(update.body.error.code, 'VALIDATION');
  });
  it('validates dates', async () => {
    const res = await api('post', '/api/events', tokenA).send({
      name: 'Bad dates',
      startAt: new Date().toISOString(),
      endAt: new Date(Date.now() - HOUR).toISOString(),
    });
    assert.equal(res.status, 400);
  });
  it('hides events from other coordinators (404, same as missing)', async () => {
    const ev = await makeEvent(tokenA);
    assert.equal((await api('get', `/api/events/${ev.id}`, tokenB)).status, 404);
    assert.equal((await api('delete', `/api/events/${ev.id}`, tokenB)).status, 404);
    assert.equal((await api('get', `/api/events/${ev.id}/registrations`, tokenB)).status, 404);
  });
  it('delete cascades registrations and attendance', async () => {
    const ev = await makeEvent(tokenA);
    const r = await addParticipant(tokenA, ev.id);
    await open(tokenA, ev.id);
    assert.equal((await scan(tokenA, ev.id, await tokenFor(r.id))).status, 201);
    assert.equal((await api('delete', `/api/events/${ev.id}`, tokenA)).status, 200);
    assert.equal(await M.EventRegistration.countDocuments({ eventId: ev.id }), 0);
    assert.equal(await M.Attendance.countDocuments({ eventId: ev.id }), 0);
  });
});

describe('assigned event organizer access', () => {
  it('enforces lead and co-organizer permissions and approvals within one event', async () => {
    const event = await makeEvent(tokenAdmin, { name: 'Organizer Managed Event' });
    const otherEvent = await makeEvent(tokenAdmin, { name: 'Another Event' });
    const forbiddenCreate = await api('post', `/api/events/${event.id}/organizers`, tokenA).send({
      name: 'Event Organizer',
      email: 'organizer@college.edu',
      password: 'OrganizerPass@123',
    });
    assert.equal(forbiddenCreate.status, 404);

    const created = await api('post', `/api/events/${event.id}/organizers`, tokenAdmin).send({
      name: 'Lead Organizer',
      email: 'lead-organizer@college.edu',
      password: 'OrganizerPass@123',
      level: 'lead',
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.item.level, 'lead');
    const coCreated = await api('post', `/api/events/${event.id}/organizers`, tokenAdmin).send({
      name: 'Co Organizer',
      email: 'co-organizer@college.edu',
      password: 'CoOrganizerPass@123',
      level: 'co',
    });
    assert.equal(coCreated.status, 201, JSON.stringify(coCreated.body));
    assert.equal(coCreated.body.item.level, 'co');

    const signedIn = await api('post', '/api/auth/login').send({
      email: 'lead-organizer@college.edu',
      password: 'OrganizerPass@123',
    });
    assert.equal(signedIn.status, 200);
    assert.equal(signedIn.body.user.role, 'event_organizer');
    assert.equal(signedIn.body.user.eventId, event.id);
    const leadToken = signedIn.body.token;
    const coSignedIn = await api('post', '/api/auth/login').send({
      email: 'co-organizer@college.edu',
      password: 'CoOrganizerPass@123',
    });
    assert.equal(coSignedIn.status, 200);
    const coToken = coSignedIn.body.token;

    const assigned = await api('get', `/api/events/${event.id}/organizers`, tokenAdmin);
    assert.deepEqual(assigned.body.items.map((item) => [item.email, item.level]), [
      ['lead-organizer@college.edu', 'lead'],
      ['co-organizer@college.edu', 'co'],
    ]);
    assert.equal((await api('get', `/api/events/${event.id}`, leadToken)).body.event.leadOrganizerId, created.body.item.id);
    const list = await api('get', '/api/events', coToken);
    assert.deepEqual(list.body.items.map((item) => item.id), [event.id]);
    assert.equal((await api('get', '/api/dashboard', coToken)).body.totals.events, 1);
    assert.equal((await api('get', `/api/events/${event.id}`, coToken)).status, 200);
    assert.equal((await api('get', `/api/events/${otherEvent.id}`, coToken)).status, 404);
    assert.equal((await api('post', '/api/events', coToken).send({})).status, 403);
    assert.equal((await api('get', '/api/admin/coordinators', coToken)).status, 403);
    assert.equal((await api('get', `/api/events/${event.id}/organizers`, coToken)).status, 403);
    assert.equal((await api('put', `/api/events/${event.id}`, coToken).send({ name: 'Unapproved edit' })).status, 403);

    const registration = await api('post', `/api/events/${event.id}/registrations`, coToken).send({
      ...person(),
      sendEmail: false,
    });
    assert.equal(registration.status, 201, JSON.stringify(registration.body));
    assert.equal((await api('delete', `/api/events/${event.id}`, coToken)).status, 403);
    assert.equal((await api('delete', `/api/events/${otherEvent.id}`, coToken)).status, 404);

    const proposedFields = [
      { key: 'name', label: 'Name', type: 'text', required: true },
      { key: 'email_id', label: 'Email ID', type: 'text', required: true },
      { key: 'meal', label: 'Meal preference', type: 'select', required: true, options: ['Vegetarian', 'Vegan'] },
    ];
    assert.equal((await api('put', `/api/events/${event.id}/registration/questions`, coToken)
      .send({ fields: proposedFields })).status, 403);
    const eventRequest = await api('post', `/api/events/${event.id}/edit-requests`, coToken).send({
      type: 'event_details',
      changes: { name: 'Requested Event Name', registration: { open: false, requireApproval: true } },
    });
    assert.equal(eventRequest.status, 201, JSON.stringify(eventRequest.body));
    const questionRequest = await api('post', `/api/events/${event.id}/edit-requests`, coToken).send({
      type: 'registration_questions',
      fields: proposedFields,
    });
    assert.equal(questionRequest.status, 201, JSON.stringify(questionRequest.body));
    assert.equal((await api('get', `/api/events/${event.id}/edit-requests`, coToken)).body.items.length, 2);
    assert.equal((await api('get', `/api/events/${event.id}/edit-requests`, leadToken)).body.items.length, 2);
    assert.equal((await api('post', `/api/events/${event.id}/edit-requests/${eventRequest.body.item.id}/review`, coToken)
      .send({ decision: 'approve' })).status, 403);
    const approvedDetails = await api('post', `/api/events/${event.id}/edit-requests/${eventRequest.body.item.id}/review`, leadToken)
      .send({ decision: 'approve' });
    assert.equal(approvedDetails.status, 200, JSON.stringify(approvedDetails.body));
    const updatedEvent = await api('get', `/api/events/${event.id}`, tokenAdmin);
    assert.equal(updatedEvent.body.event.name, 'Requested Event Name');
    assert.equal(updatedEvent.body.event.registration.open, false);
    assert.equal(updatedEvent.body.event.registration.requireApproval, true);

    const approvedQuestions = await api('post', `/api/events/${event.id}/edit-requests/${questionRequest.body.item.id}/review`, leadToken)
      .send({ decision: 'approve' });
    assert.equal(approvedQuestions.status, 200, JSON.stringify(approvedQuestions.body));
    const eventWithQuestions = await api('get', `/api/events/${event.id}`, tokenAdmin);
    assert.deepEqual(eventWithQuestions.body.event.registration.fields.map((field) => field.key), ['name', 'email_id', 'meal']);

    const directEdit = await api('put', `/api/events/${event.id}`, leadToken).send({
      name: 'Lead Edited Event',
      registration: { open: true },
    });
    assert.equal(directEdit.status, 200, JSON.stringify(directEdit.body));
    assert.equal(directEdit.body.event.name, 'Lead Edited Event');
    const directQuestions = await api('put', `/api/events/${event.id}/registration/questions`, leadToken).send({
      fields: proposedFields,
    });
    assert.equal(directQuestions.status, 200, JSON.stringify(directQuestions.body));
    assert.equal((await api('post', `/api/events/${event.id}/organizers`, coToken).send({
      name: 'Unauthorized Organizer',
      email: 'unauthorized-organizer@college.edu',
      password: 'OrganizerPass@123',
    })).status, 403);
    assert.equal((await api('delete', `/api/events/${event.id}/organizers/${created.body.item.id}`, leadToken)).status, 403);

    const promoted = await api('patch', `/api/events/${event.id}/organizers/${coCreated.body.item.id}`, tokenAdmin)
      .send({ level: 'lead' });
    assert.equal(promoted.status, 200, JSON.stringify(promoted.body));
    assert.equal(promoted.body.item.level, 'lead');
    const eventAfterPromotion = await api('get', `/api/events/${event.id}`, tokenAdmin);
    assert.equal(eventAfterPromotion.body.event.leadOrganizerId, coCreated.body.item.id);

    assert.equal((await api('delete', `/api/events/${event.id}`, tokenAdmin)).status, 200);
    assert.equal((await api('get', `/api/events/${event.id}`, tokenAdmin)).status, 404);
    assert.equal((await api('post', '/api/auth/login').send({
      email: 'lead-organizer@college.edu',
      password: 'OrganizerPass@123',
    })).status, 401);
    assert.equal((await api('get', '/api/events', leadToken)).status, 401);
  });
});

describe('event creation limits', () => {
  it('lets admins create coordinators, update sign-in details, reset passwords and set exact limits', async () => {
    const forbiddenCreate = await api('post', '/api/admin/coordinators', tokenA).send({
      name: 'Managed Coordinator',
      email: 'managed@college.edu',
      password: 'InitialPass@123',
      eventCreationLimit: 3,
    });
    assert.equal(forbiddenCreate.status, 403);

    const created = await api('post', '/api/admin/coordinators', tokenAdmin).send({
      name: 'Managed Coordinator',
      email: 'managed@college.edu',
      password: 'InitialPass@123',
      eventCreationLimit: 3,
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.item.eventCreationLimit, 3);
    assert.equal(created.body.item.eventCreationCount, 0);
    assert.equal('passwordHash' in created.body.item, false);

    const initialLogin = await api('post', '/api/auth/login').send({
      email: 'managed@college.edu',
      password: 'InitialPass@123',
    });
    assert.equal(initialLogin.status, 200);

    await makeEvent(initialLogin.body.token, { name: 'Managed Event One' });
    await makeEvent(initialLogin.body.token, { name: 'Managed Event Two' });
    const coordinatorPath = `/api/admin/coordinators/${created.body.item.id}`;
    const belowUsed = await api('patch', coordinatorPath, tokenAdmin).send({
      name: 'Managed Coordinator Updated',
      email: 'managed.updated@college.edu',
      newPassword: 'ResetPassword@123',
      eventCreationLimit: 1,
    });
    assert.equal(belowUsed.status, 400);
    assert.equal(belowUsed.body.error.code, 'LIMIT_BELOW_USED');

    const updated = await api('patch', coordinatorPath, tokenAdmin).send({
      name: 'Managed Coordinator Updated',
      email: 'managed.updated@college.edu',
      newPassword: 'ResetPassword@123',
      eventCreationLimit: 2,
    });
    assert.equal(updated.status, 200, JSON.stringify(updated.body));
    assert.equal(updated.body.item.name, 'Managed Coordinator Updated');
    assert.equal(updated.body.item.email, 'managed.updated@college.edu');
    assert.equal(updated.body.item.eventCreationCount, 2);
    assert.equal(updated.body.item.eventCreationLimit, 2);
    assert.equal('passwordHash' in updated.body.item, false);

    const oldLogin = await api('post', '/api/auth/login').send({
      email: 'managed@college.edu',
      password: 'InitialPass@123',
    });
    assert.equal(oldLogin.status, 401);
    const resetLogin = await api('post', '/api/auth/login').send({
      email: 'managed.updated@college.edu',
      password: 'ResetPassword@123',
    });
    assert.equal(resetLogin.status, 200);

    const blocked = await api('post', '/api/events', resetLogin.body.token).send({
      name: 'Over Limit Event',
      startAt: new Date(Date.now() - HOUR).toISOString(),
      endAt: new Date(Date.now() + HOUR).toISOString(),
    });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.error.code, 'EVENT_LIMIT_REACHED');
  });

  it('limits coordinators to one creation, keeps edits available, and lets admins grant another slot', async () => {
    const first = await makeEvent(tokenLimited);
    for (const name of ['Edited once', 'Edited again']) {
      const edit = await api('put', `/api/events/${first.id}`, tokenLimited).send({ name });
      assert.equal(edit.status, 200, JSON.stringify(edit.body));
    }

    const nextEvent = {
      name: 'Second Event',
      startAt: new Date(Date.now() - HOUR).toISOString(),
      endAt: new Date(Date.now() + HOUR).toISOString(),
    };
    const blockedWhileEventExists = await api('post', '/api/events', tokenLimited).send(nextEvent);
    assert.equal(blockedWhileEventExists.status, 403);
    assert.equal(blockedWhileEventExists.body.error.code, 'EVENT_LIMIT_REACHED');

    assert.equal((await api('delete', `/api/events/${first.id}`, tokenLimited)).status, 200);
    const blockedAfterDeletion = await api('post', '/api/events', tokenLimited).send(nextEvent);
    assert.equal(blockedAfterDeletion.status, 403);
    assert.equal(blockedAfterDeletion.body.error.code, 'EVENT_LIMIT_REACHED');

    const forbiddenGrant = await api('post', `/api/admin/coordinators/${limitedCoordinatorId}/event-slot`, tokenA);
    assert.equal(forbiddenGrant.status, 403);

    const list = await api('get', '/api/admin/coordinators', tokenAdmin);
    assert.equal(list.status, 200);
    const limited = list.body.items.find((item) => item.email === 'limited@college.edu');
    assert.equal(limited.eventCreationCount, 1);
    assert.equal(limited.eventCreationLimit, 1);
    assert.equal(limited.remaining, 0);

    const grant = await api('post', `/api/admin/coordinators/${limitedCoordinatorId}/event-slot`, tokenAdmin);
    assert.equal(grant.status, 200, JSON.stringify(grant.body));
    assert.equal(grant.body.eventCreationLimit, 2);
    assert.equal((await makeEvent(tokenLimited, { name: 'Second Event' })).name, 'Second Event');
  });

  it('does not limit admin event creation', async () => {
    assert.equal((await makeEvent(tokenAdmin)).name, 'Test Event');
    assert.equal((await makeEvent(tokenAdmin, { name: 'Another Admin Event' })).name, 'Another Admin Event');
  });

  it('atomically enforces the final slot for simultaneous requests', async () => {
    const now = Date.now();
    const responses = await Promise.all(
      ['Race Event One', 'Race Event Two'].map((name) =>
        api('post', '/api/events', tokenRace).send({
          name,
          startAt: new Date(now - HOUR).toISOString(),
          endAt: new Date(now + HOUR).toISOString(),
        }),
      ),
    );
    assert.deepEqual(responses.map((response) => response.status).sort(), [201, 403]);
    assert.equal(responses.find((response) => response.status === 403).body.error.code, 'EVENT_LIMIT_REACHED');
  });

  it('initializes existing coordinators from their current event count', async () => {
    await makeEvent(tokenLegacy);
    await M.Coordinator.collection.updateOne(
      { _id: legacyCoordinatorId },
      { $unset: { eventCreationCount: '', eventCreationLimit: '' } },
    );

    const list = await api('get', '/api/admin/coordinators', tokenAdmin);
    const legacy = list.body.items.find((item) => item.email === 'legacy@college.edu');
    assert.equal(legacy.eventCreationCount, 1);
    assert.equal(legacy.eventCreationLimit, 1);

    const blocked = await api('post', '/api/events', tokenLegacy).send({
      name: 'Legacy Second Event',
      startAt: new Date(Date.now() - HOUR).toISOString(),
      endAt: new Date(Date.now() + HOUR).toISOString(),
    });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.error.code, 'EVENT_LIMIT_REACHED');
  });

  it("reconciles persisted default quota values with a coordinator's existing events", async () => {
    await M.Event.create({
      coordinatorId: legacyCoordinatorId,
      name: 'Pre-quota Event',
      startAt: new Date(Date.now() - HOUR),
      endAt: new Date(Date.now() + HOUR),
    });
    await M.Coordinator.collection.updateOne(
      { _id: legacyCoordinatorId },
      { $set: { eventCreationCount: 0, eventCreationLimit: 1 } },
    );

    const list = await api('get', '/api/admin/coordinators', tokenAdmin);
    const legacy = list.body.items.find((item) => item.email === 'legacy@college.edu');
    assert.equal(legacy.eventCreationCount, 2);
    assert.equal(legacy.eventCreationLimit, 2);
    assert.equal(legacy.remaining, 0);

    const blocked = await api('post', '/api/events', tokenLegacy).send({
      name: 'Unpermitted Event',
      startAt: new Date(Date.now() - HOUR).toISOString(),
      endAt: new Date(Date.now() + HOUR).toISOString(),
    });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.error.code, 'EVENT_LIMIT_REACHED');
  });
});

describe('import', () => {
  it('previews duplicates/invalid/existing and commits valid rows once', async () => {
    const ev = await makeEvent(tokenA);
    await addParticipant(tokenA, ev.id, { email: 'already@example.com' });
    const rows = [
      { name: 'Good One', email: 'good1@example.com', department: 'ECE' },
      { name: 'Good One Again', email: 'GOOD1@example.com' },
      { name: 'No Email', email: 'not-an-email' },
      { name: 'Existing', email: 'already@example.com' },
      { name: 'Good Two', email: 'good2@example.com' },
    ];
    const prev = await api('post', `/api/events/${ev.id}/import`, tokenA).send({ rows, commit: false });
    assert.equal(prev.status, 200);
    assert.deepEqual(
      { v: prev.body.summary.valid, i: prev.body.summary.invalid, d: prev.body.summary.duplicate, e: prev.body.summary.exists },
      { v: 2, i: 1, d: 1, e: 1 },
    );
    const done = await api('post', `/api/events/${ev.id}/import`, tokenA).send({ rows, commit: true });
    assert.equal(done.body.summary.created, 2);
    const again = await api('post', `/api/events/${ev.id}/import`, tokenA).send({ rows, commit: true });
    assert.equal(again.body.summary.created, 0);
    const list = await api('get', `/api/events/${ev.id}/registrations`, tokenA);
    assert.equal(list.body.total, 3);
  });
  it('prevents duplicate manual registration', async () => {
    const ev = await makeEvent(tokenA);
    const p = person();
    assert.equal((await api('post', `/api/events/${ev.id}/registrations`, tokenA).send(p)).status, 201);
    const dup = await api('post', `/api/events/${ev.id}/registrations`, tokenA).send(p);
    assert.equal(dup.status, 409);
    assert.equal(dup.body.error.code, 'ALREADY_REGISTERED');
  });
});

describe('QR tokens', () => {
  it('are unique, carry no personal data, and PNGs render', async () => {
    const ev = await makeEvent(tokenA);
    const a = await addParticipant(tokenA, ev.id);
    const b = await addParticipant(tokenA, ev.id);
    const ta = await tokenFor(a.id);
    const tb = await tokenFor(b.id);
    assert.notEqual(ta, tb);
    assert.match(ta, /^EVENTQR1:[A-Za-z0-9_-]{43}$/);
    assert.ok(!ta.includes(a.name) && !ta.includes(ev.id));
    const raw = await M.EventRegistration.findById(a.id).lean();
    assert.equal(raw.qrTokenHash, qr.hashToken(ta));
    assert.ok(!JSON.stringify(raw).includes(ta));
    const png = await api('get', `/api/events/${ev.id}/registrations/${a.id}/qr`, tokenA);
    assert.equal(png.headers['content-type'], 'image/png');
  });
  it('regeneration kills the old code instantly', async () => {
    const ev = await makeEvent(tokenA);
    const r = await addParticipant(tokenA, ev.id);
    await open(tokenA, ev.id);
    const old = await tokenFor(r.id);
    await api('post', `/api/events/${ev.id}/registrations/${r.id}/qr/regenerate`, tokenA).send({});
    assert.equal((await scan(tokenA, ev.id, old)).body.error.code, 'INVALID_QR');
    assert.equal((await scan(tokenA, ev.id, await tokenFor(r.id))).status, 201);
  });
  it('zip lists only active confirmed codes', async () => {
    const ev = await makeEvent(tokenA);
    await addParticipant(tokenA, ev.id);
    const res = await api('get', `/api/events/${ev.id}/qr-codes.zip`, tokenA).buffer().parse((r, cb) => {
      const chunks = [];
      r.on('data', (c) => chunks.push(c));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.subarray(0, 2).toString(), 'PK');
  });
});

describe('scanning', () => {
  it('success, then duplicate', async () => {
    const ev = await makeEvent(tokenA);
    const r = await addParticipant(tokenA, ev.id);
    await open(tokenA, ev.id);
    const t = await tokenFor(r.id);
    const ok = await scan(tokenA, ev.id, t);
    assert.equal(ok.status, 201);
    assert.equal(ok.body.registration.name, r.name);
    const dup = await scan(tokenA, ev.id, t);
    assert.equal(dup.status, 409);
    assert.equal(dup.body.error.code, 'ALREADY_PRESENT');
  });
  it('8 simultaneous scans produce exactly one record', async () => {
    const ev = await makeEvent(tokenA);
    const r = await addParticipant(tokenA, ev.id);
    await open(tokenA, ev.id);
    const t = await tokenFor(r.id);
    const results = await Promise.all(Array.from({ length: 8 }, () => scan(tokenA, ev.id, t)));
    assert.equal(results.filter((x) => x.status === 201).length, 1);
    assert.equal(results.filter((x) => x.status === 409).length, 7);
    assert.equal(await M.Attendance.countDocuments({ eventRegistrationId: r.id }), 1);
  });
  it('rejects invalid, tampered, wrong-event, revoked, unconfirmed and closed', async () => {
    const ev = await makeEvent(tokenA);
    const other = await makeEvent(tokenA);
    const r = await addParticipant(tokenA, ev.id);
    const t = await tokenFor(r.id);
    await open(tokenA, ev.id);

    assert.equal((await scan(tokenA, ev.id, 'hello')).body.error.code, 'INVALID_QR');
    const tampered = t.slice(0, -1) + (t.endsWith('A') ? 'B' : 'A');
    assert.equal((await scan(tokenA, ev.id, tampered)).body.error.code, 'INVALID_QR');
    assert.equal((await scan(tokenA, other.id, t)).body.error.code, 'WRONG_EVENT');

    await api('post', `/api/events/${ev.id}/registrations/${r.id}/qr/revoke`, tokenA);
    const rev = await scan(tokenA, ev.id, t);
    assert.equal(rev.status, 403);
    assert.equal(rev.body.error.code, 'QR_REVOKED');
    await api('post', `/api/events/${ev.id}/registrations/${r.id}/qr/regenerate`, tokenA).send({});

    await api('patch', `/api/events/${ev.id}/registrations/${r.id}/status`, tokenA).send({ status: 'pending' });
    assert.equal((await scan(tokenA, ev.id, await tokenFor(r.id))).body.error.code, 'NOT_CONFIRMED');
    await api('patch', `/api/events/${ev.id}/registrations/${r.id}/status`, tokenA).send({ status: 'registered' });

    await open(tokenA, ev.id, false);
    const closed = await scan(tokenA, ev.id, await tokenFor(r.id));
    assert.equal(closed.status, 403);
    assert.equal(closed.body.error.code, 'ATTENDANCE_CLOSED');
  });
});

describe('manual attendance, corrections and audit', () => {
  it('marks manually, corrects with a reason and logs it', async () => {
    const ev = await makeEvent(tokenA);
    const r = await addParticipant(tokenA, ev.id);
    const m = await api('post', `/api/events/${ev.id}/attendance/manual`, tokenA).send({ registrationDbId: r.id, reason: 'Phone died' });
    assert.equal(m.status, 201);
    assert.equal((await api('post', `/api/events/${ev.id}/attendance/manual`, tokenA).send({ registrationDbId: r.id })).status, 409);

    const att = await M.Attendance.findOne({ eventRegistrationId: r.id });
    const noReason = await api('patch', `/api/events/${ev.id}/attendance/${att._id}`, tokenA).send({ status: 'absent' });
    assert.equal(noReason.status, 400);
    const fixed = await api('patch', `/api/events/${ev.id}/attendance/${att._id}`, tokenA).send({ status: 'absent', reason: 'Marked by mistake' });
    assert.equal(fixed.status, 200);

    const summary = await api('get', `/api/events/${ev.id}/attendance/summary`, tokenA);
    assert.equal(summary.body.present, 0);
    const audit = await api('get', `/api/events/${ev.id}/audit`, tokenA);
    assert.ok(audit.body.items.some((a) => a.action === 'attendance.correct'));
    assert.ok(audit.body.items.some((a) => a.action === 'attendance.manual'));
  });
});

describe('reports', () => {
  it('counts match the attendance table; csv and 5-sheet xlsx export', async () => {
    const ev = await makeEvent(tokenA);
    const regs = [];
    for (let i = 0; i < 5; i++) regs.push(await addParticipant(tokenA, ev.id, { department: i < 3 ? 'CSE' : 'ECE' }));
    await open(tokenA, ev.id);
    await scan(tokenA, ev.id, await tokenFor(regs[0].id));
    await scan(tokenA, ev.id, await tokenFor(regs[3].id));

    const sum = (await api('get', `/api/events/${ev.id}/reports/summary`, tokenA)).body.summary;
    const table = (await api('get', `/api/events/${ev.id}/attendance?attendance=present`, tokenA)).body;
    assert.equal(sum.registered, 5);
    assert.equal(sum.present, 2);
    assert.equal(sum.present, table.total);
    assert.equal(sum.absent, 3);
    assert.equal(sum.departments.find((d) => d.department === 'CSE').present, 1);

    const csv = await api('get', `/api/events/${ev.id}/reports/export?format=csv&type=present`, tokenA);
    assert.equal(csv.status, 200);
    assert.equal(csv.text.trim().split('\n').length, 3); // header + 2 present

    const x = await api('get', `/api/events/${ev.id}/reports/export?format=xlsx`, tokenA)
      .buffer()
      .parse((r, cb) => {
        const chunks = [];
        r.on('data', (c) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    const wb = XLSX.read(x.body, { type: 'buffer' });
    assert.deepEqual(wb.SheetNames, ['Summary', 'Participants', 'Present', 'Absent', 'Departments']);
  });
  it('neutralises formula injection in exports', async () => {
    const ev = await makeEvent(tokenA);
    await addParticipant(tokenA, ev.id, { name: '=HYPERLINK("http://evil")' });
    const csv = await api('get', `/api/events/${ev.id}/reports/export?format=csv&type=participants`, tokenA);
    assert.ok(csv.text.includes(`"'=HYPERLINK`));
  });
  it('exports filtered participant CSV including event question answers', async () => {
    const ev = await makeEvent(tokenA, {
      registration: { fields: [{ key: 'meal', label: 'Meal choice', type: 'text' }] },
    });
    const register = async (name, email) => {
      const res = await api('post', `/api/public/events/${ev.slug}/register`).send({
        ...person({ name, email, department: 'CSE', academicYear: '2nd Year' }),
        answers: { meal: 'Vegan' },
      });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      return M.EventRegistration.findOne({ registrationId: res.body.registrationId });
    };

    const absent = await register('CSV Absent', 'csv-absent@example.com');
    const present = await register('CSV Present', 'csv-present@example.com');
    const pending = await register('CSV Pending', 'csv-pending@example.com');
    await api('patch', `/api/events/${ev.id}/registrations/${pending._id}/status`, tokenA).send({ status: 'pending' });
    await open(tokenA, ev.id);
    await scan(tokenA, ev.id, await tokenFor(present._id));

    const csv = await api('get', `/api/events/${ev.id}/reports/export`, tokenA).query({
      format: 'csv',
      type: 'participants',
      search: 'CSV',
      department: 'CSE',
      academicYear: '2nd Year',
      status: 'registered',
      attendance: 'absent',
    });
    assert.equal(csv.status, 200);
    assert.ok(csv.text.includes('Meal choice'));
    assert.ok(csv.text.includes('CSV Absent'));
    assert.ok(csv.text.includes('Vegan'));
    assert.ok(!csv.text.includes('CSV Present'));
    assert.ok(!csv.text.includes('CSV Pending'));
  });
});

describe('public registration', () => {
  const body = (over = {}) => ({ ...person(), answers: {}, ...over });
  const reg = (slug, over) => api('post', `/api/public/events/${slug}/register`).send(body(over));

  it('shows event info without private data and registers a student', async () => {
    const ev = await makeEvent(tokenA, { startAt: new Date(Date.now() + 5 * HOUR).toISOString(), endAt: new Date(Date.now() + 8 * HOUR).toISOString() });
    const info = await api('get', `/api/public/events/${ev.slug}`);
    assert.equal(info.status, 200);
    assert.ok(!JSON.stringify(info.body).includes(ev.coordinatorId));
    assert.equal(info.body.event.registration.open, true);

    const res = await reg(ev.slug);
    assert.equal(res.status, 201);
    assert.equal(res.body.status, 'registered');
    assert.ok(res.body.ticketCode && /^EQ-/.test(res.body.registrationId));

    const ticket = await api('get', `/api/public/tickets/${res.body.ticketCode}`);
    assert.equal(ticket.body.ticket.status, 'registered');
    assert.match(ticket.body.ticket.qrDataUrl, /^data:image\/png;base64,/);
    const ics = await api('get', `/api/public/tickets/${res.body.ticketCode}/calendar.ics`);
    assert.match(ics.text, /BEGIN:VCALENDAR/);
  });

  it('blocks duplicates, bad input and drafts', async () => {
    const ev = await makeEvent(tokenA);
    const p = person();
    assert.equal((await reg(ev.slug, p)).status, 201);
    const dup = await reg(ev.slug, p);
    assert.equal(dup.status, 409);
    assert.equal(dup.body.error.code, 'ALREADY_REGISTERED');
    assert.equal((await reg(ev.slug, { email: 'bad' })).status, 400);
    const draft = await makeEvent(tokenA, { status: 'draft' });
    assert.equal((await api('get', `/api/public/events/${draft.slug}`)).status, 404);
  });

  it('honeypot stores nothing', async () => {
    const ev = await makeEvent(tokenA);
    const res = await reg(ev.slug, { website: 'http://spam' });
    assert.equal(res.status, 201);
    assert.equal(await M.EventRegistration.countDocuments({ eventId: ev.id }), 0);
  });

  it('enforces the deadline and the open/closed switch', async () => {
    const ev = await makeEvent(tokenA, { registrationDeadline: new Date(Date.now() - 1000).toISOString() });
    const late = await reg(ev.slug);
    assert.equal(late.status, 403);
    assert.equal(late.body.error.code, 'REGISTRATION_CLOSED');
    const ev2 = await makeEvent(tokenA, { registration: { open: false } });
    assert.equal((await reg(ev2.slug)).status, 403);
  });

  it('validates custom fields', async () => {
    const ev = await makeEvent(tokenA, {
      registration: {
        fields: [
          { key: 'size', label: 'T-shirt', type: 'select', required: true, options: ['S', 'M'] },
          { key: 'terms', label: 'Accept rules', type: 'checkbox', required: true },
        ],
      },
    });
    assert.equal((await reg(ev.slug, { answers: {} })).status, 400);
    assert.equal((await reg(ev.slug, { answers: { size: 'XXL', terms: 'true' } })).status, 400);
    assert.equal((await reg(ev.slug, { answers: { size: 'M', terms: 'false' } })).status, 400);
    const ok = await reg(ev.slug, { answers: { size: 'M', terms: 'true' } });
    assert.equal(ok.status, 201);
    const list = await api('get', `/api/events/${ev.id}/registrations`, tokenA);
    assert.equal(list.body.items[0].answers.size, 'M');
  });

  it('uses mapped questions for participant details and keeps only custom answers', async () => {
    const ev = await makeEvent(tokenA, {
      registration: {
        fields: [
          { key: 'full_name', label: 'What is your name?', type: 'text', required: true, mapsTo: 'name' },
          { key: 'contact_email', label: 'Where should we send your ticket?', type: 'text', required: true, mapsTo: 'email' },
          { key: 'meal', label: 'Meal choice', type: 'select', required: true, options: ['Vegetarian', 'Vegan'] },
        ],
      },
    });
    const info = await api('get', `/api/public/events/${ev.slug}`);
    assert.equal(info.body.event.registration.fields[0].mapsTo, 'name');
    assert.equal(info.body.event.registration.fields[1].mapsTo, 'email');

    const missingName = await reg(ev.slug, {
      answers: { contact_email: 'mapped@example.com', meal: 'Vegan' },
    });
    assert.equal(missingName.status, 400);

    const created = await reg(ev.slug, {
      name: 'Top level name',
      email: 'top-level@example.com',
      department: '',
      academicYear: '',
      answers: { full_name: 'Mapped Participant', contact_email: 'mapped@example.com', meal: 'Vegan' },
    });
    assert.equal(created.status, 201);
    const registration = await M.EventRegistration.findOne({ registrationId: created.body.registrationId });
    const student = await M.Student.findById(registration.studentId);
    assert.equal(student.name, 'Mapped Participant');
    assert.equal(student.email, 'mapped@example.com');
    assert.equal(registration.answers.get('meal'), 'Vegan');
    assert.equal(registration.answers.get('full_name'), undefined);
    assert.equal(registration.answers.get('contact_email'), undefined);
    const csv = await api('get', `/api/events/${ev.id}/reports/export?format=csv&type=participants`, tokenA);
    assert.ok(csv.text.includes('Mapped Participant'));
    assert.ok(!csv.text.includes('What is your name?'));
  });

  it('detects Name and Email ID labels and stores them as participant identity', async () => {
    const ev = await makeEvent(tokenA, {
      registration: {
        fields: [
          { key: 'name', label: 'Name', type: 'text', required: true },
          { key: 'email_id', label: 'Email id', type: 'text', required: true },
          { key: 'college', label: 'College', type: 'text', required: false },
        ],
      },
    });
    const info = await api('get', `/api/public/events/${ev.slug}`);
    assert.equal(info.body.event.registration.fields[0].mapsTo, 'name');
    assert.equal(info.body.event.registration.fields[1].mapsTo, 'email');

    const created = await reg(ev.slug, {
      name: 'Top level name',
      email: 'top-level@example.com',
      answers: { name: 'Labelled Participant', email_id: 'labelled@example.com', college: 'Example College' },
    });
    assert.equal(created.status, 201);
    const registration = await M.EventRegistration.findOne({ registrationId: created.body.registrationId });
    const student = await M.Student.findById(registration.studentId);
    assert.equal(student.name, 'Labelled Participant');
    assert.equal(student.email, 'labelled@example.com');
    assert.equal(registration.answers.get('college'), 'Example College');
    assert.equal(registration.answers.get('name'), undefined);
    assert.equal(registration.answers.get('email_id'), undefined);

    const csv = await api('get', `/api/events/${ev.id}/reports/export?format=csv&type=participants`, tokenA);
    assert.ok(csv.text.includes('Labelled Participant'));
    assert.ok(!csv.text.includes('Email id'));
    assert.ok(csv.text.includes('College'));
    assert.ok(csv.text.includes('Example College'));
  });

  it('applies capacity → waitlist, and cancelling promotes the next person', async () => {
    const ev = await makeEvent(tokenA, { registration: { capacity: 2, waitlist: true } });
    const r1 = await reg(ev.slug);
    const r2 = await reg(ev.slug);
    const r3 = await reg(ev.slug);
    assert.deepEqual([r1.body.status, r2.body.status, r3.body.status], ['registered', 'registered', 'waitlisted']);
    assert.equal((await api('get', `/api/public/events/${ev.slug}`)).body.event.registration.seatsLeft, 0);

    // 3rd person can't scan in while waitlisted
    await open(tokenA, ev.id);
    const wl = await M.EventRegistration.findOne({ registrationId: r3.body.registrationId });
    assert.equal((await scan(tokenA, ev.id, qr.decryptToken(wl.qrTokenCipher))).body.error.code, 'NOT_CONFIRMED');

    const cancel = await api('post', `/api/public/tickets/${r1.body.ticketCode}/cancel`);
    assert.equal(cancel.status, 200);
    const promoted = await M.EventRegistration.findOne({ registrationId: r3.body.registrationId });
    assert.equal(promoted.status, 'registered');
    const fresh = await M.Event.findById(ev.id);
    assert.equal(fresh.seatsTaken, 2);
  });

  it('capacity is never exceeded under concurrent sign-ups', async () => {
    const ev = await makeEvent(tokenA, { registration: { capacity: 3, waitlist: false } });
    const results = await Promise.all(Array.from({ length: 10 }, () => reg(ev.slug)));
    assert.equal(results.filter((r) => r.status === 201).length, 3);
    assert.equal(results.filter((r) => r.body?.error?.code === 'EVENT_FULL' || r.body?.error?.code === 'REGISTRATION_CLOSED').length, 7);
    assert.equal(await M.EventRegistration.countDocuments({ eventId: ev.id }), 3);
  });

  it('raising capacity promotes the waitlist', async () => {
    const ev = await makeEvent(tokenA, { registration: { capacity: 1, waitlist: true } });
    await reg(ev.slug);
    const w = await reg(ev.slug);
    assert.equal(w.body.status, 'waitlisted');
    await api('put', `/api/events/${ev.id}`, tokenA).send({ registration: { capacity: 2 } });
    assert.equal((await M.EventRegistration.findOne({ registrationId: w.body.registrationId })).status, 'registered');
  });

  it('approval flow: pending → approve / reject, seats respected', async () => {
    const ev = await makeEvent(tokenA, { registration: { capacity: 1, waitlist: true, requireApproval: true } });
    const a = await reg(ev.slug);
    const b = await reg(ev.slug);
    assert.equal(a.body.status, 'pending');
    assert.equal(b.body.status, 'waitlisted');
    const ra = await M.EventRegistration.findOne({ registrationId: a.body.registrationId });
    const rb = await M.EventRegistration.findOne({ registrationId: b.body.registrationId });

    // Waitlisted → registered is blocked while full…
    const blocked = await api('patch', `/api/events/${ev.id}/registrations/${rb._id}/status`, tokenA).send({ status: 'registered' });
    assert.equal(blocked.status, 409);
    // …unless the coordinator overrides.
    const forced = await api('patch', `/api/events/${ev.id}/registrations/${rb._id}/status`, tokenA).send({ status: 'registered', force: true });
    assert.equal(forced.status, 200);

    const approve = await api('patch', `/api/events/${ev.id}/registrations/${ra._id}/status`, tokenA).send({ status: 'registered' });
    assert.equal(approve.body.registration.status, 'registered');
    const rej = await api('patch', `/api/events/${ev.id}/registrations/${rb._id}/status`, tokenA).send({ status: 'rejected' });
    assert.equal(rej.body.registration.status, 'rejected');
    const e = await M.Event.findById(ev.id);
    assert.equal(e.seatsTaken, 1);
  });

  it('resend never reveals whether an email is registered', async () => {
    const ev = await makeEvent(tokenA);
    const known = await api('post', `/api/public/events/${ev.slug}/resend`).send({ email: 'someone@example.com' });
    const p = person();
    await reg(ev.slug, p);
    const real = await api('post', `/api/public/events/${ev.slug}/resend`).send({ email: p.email });
    assert.deepEqual(known.body, real.body);
  });

  it('ticket pages are unguessable and cancel refuses after check-in', async () => {
    const ev = await makeEvent(tokenA);
    assert.equal((await api('get', '/api/public/tickets/not-a-real-code')).status, 404);
    const r = await reg(ev.slug);
    await open(tokenA, ev.id);
    const row = await M.EventRegistration.findOne({ registrationId: r.body.registrationId });
    await scan(tokenA, ev.id, qr.decryptToken(row.qrTokenCipher));
    const cancel = await api('post', `/api/public/tickets/${r.body.ticketCode}/cancel`);
    assert.equal(cancel.status, 409);
    const t = await api('get', `/api/public/tickets/${r.body.ticketCode}`);
    assert.ok(t.body.ticket.checkedInAt);
  });
});
