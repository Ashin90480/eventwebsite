import bcrypt from 'bcryptjs';
import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { loadEvent } from '../middleware/auth.js';
import { Attendance, AuditLog, Coordinator, Event, EventEditRequest, EventRegistration } from '../models/index.js';
import { countsFor, serializeEvent } from '../services/eventView.js';
import { claimEventCreation, releaseEventCreation } from '../services/eventQuota.js';
import { promoteWaitlist } from '../services/registrations.js';
import { registrationFieldTarget } from '../services/registrationFields.js';
import { audit } from '../utils/audit.js';
import { AppError, escapeRegex, makeSlug, pageParams } from '../utils/helpers.js';
import attendanceRouter from './attendance.js';
import reportsRouter from './reports.js';
import registrationsRouter, { importHandler } from './registrations.js';
import { qrRouter } from './qr.js';

const router = Router();

const optDate = z.preprocess((v) => (v === '' || v == null ? null : v), z.coerce.date().nullable());
const optUrl = z
  .string()
  .trim()
  .max(500)
  .refine((v) => !v || /^https?:\/\//i.test(v), 'Must start with http:// or https://');

const fieldSchema = z.object({
  key: z.string().regex(/^[a-z][a-z0-9_]{0,29}$/, 'Field key must be lowercase letters, digits or _'),
  label: z.string().trim().min(1).max(100),
  type: z.enum(['text', 'textarea', 'select', 'checkbox']).default('text'),
  required: z.boolean().default(false),
  options: z.array(z.string().trim().min(1).max(80)).max(20).default([]),
  mapsTo: z.enum(['name', 'email', 'phone', 'department', 'academicYear', 'rollNo']).optional(),
});

const registrationSchema = z
  .object({
    open: z.boolean(),
    capacity: z.preprocess((v) => (v === '' || v == null ? null : v), z.coerce.number().int().min(1).max(100000).nullable()),
    waitlist: z.boolean(),
    requireApproval: z.boolean(),
    confirmationMessage: z.string().trim().max(500),
    fields: z.array(fieldSchema).max(10),
  })
  .partial();

const eventSchema = z.object({
  name: z.string().trim().min(3, 'Name must be at least 3 characters').max(150),
  description: z.string().trim().max(5000).default(''),
  venue: z.string().trim().max(200).default(''),
  startAt: z.coerce.date(),
  endAt: z.coerce.date(),
  registrationDeadline: optDate.optional(),
  status: z.enum(['auto', 'draft', 'cancelled']).default('auto'),
  posterUrl: optUrl.default(''),
  whatsappGroupUrl: optUrl.default(''),
  registration: registrationSchema.optional(),
});

const eventDetailsPatchSchema = eventSchema
  .pick({
    name: true,
    description: true,
    venue: true,
    startAt: true,
    endAt: true,
    registrationDeadline: true,
    status: true,
    posterUrl: true,
    whatsappGroupUrl: true,
  })
  .partial()
  .extend({ registration: registrationSchema.omit({ fields: true }).strict().optional() })
  .strict();
const registrationQuestionsRequestSchema = z.object({
  type: z.literal('registration_questions'),
  fields: z.array(fieldSchema).max(10),
}).strict();
const editRequestSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('event_details'), changes: eventDetailsPatchSchema }).strict(),
  registrationQuestionsRequestSchema,
]);
const organizerInput = z.object({
  name: z.string().trim().min(1).max(100),
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(10).max(200),
  level: z.enum(['lead', 'co']).default('co'),
});

function checkDates(d) {
  if (Number.isNaN(+d.startAt) || Number.isNaN(+d.endAt)) throw new AppError(400, 'VALIDATION', 'Invalid start or end time.');
  if (d.endAt <= d.startAt) throw new AppError(400, 'VALIDATION', 'The event must end after it starts.');
  if (d.registrationDeadline && d.registrationDeadline > d.endAt) {
    throw new AppError(400, 'VALIDATION', 'The registration deadline must be before the event ends.');
  }
  const keys = (d.registration?.fields || []).map((f) => f.key);
  if (new Set(keys).size !== keys.length) throw new AppError(400, 'VALIDATION', 'Custom field keys must be unique.');
  const mapped = new Map();
  for (const f of d.registration?.fields || []) {
    if (f.type === 'select' && f.options.length < 2) {
      throw new AppError(400, 'VALIDATION', `"${f.label}" needs at least two options.`);
    }
    const target = registrationFieldTarget(f);
    if (target) {
      if (mapped.has(target)) throw new AppError(400, 'VALIDATION', `Only one question can store the participant ${target}.`);
      mapped.set(target, f);
    }
  }
  if (mapped.size && (!mapped.has('name') || !mapped.has('email'))) {
    throw new AppError(400, 'VALIDATION', 'Add required short-answer questions labelled Name and Email (or Email ID).');
  }
  for (const key of ['name', 'email']) {
    const field = mapped.get(key);
    if (field && (field.type !== 'text' || !field.required)) {
      throw new AppError(400, 'VALIDATION', `The ${key === 'name' ? 'Name' : 'Email'} question must be a required short answer.`);
    }
  }
}

function applyRegistration(ev, reg = {}) {
  for (const k of ['open', 'capacity', 'waitlist', 'requireApproval', 'confirmationMessage', 'fields']) {
    if (reg[k] !== undefined) ev.registration[k] = reg[k];
  }
}

function applyEventChanges(ev, changes) {
  for (const key of ['name', 'description', 'venue', 'startAt', 'endAt', 'posterUrl', 'whatsappGroupUrl']) {
    if (changes[key] !== undefined) ev[key] = changes[key];
  }
  if (changes.registrationDeadline !== undefined) ev.registrationDeadline = changes.registrationDeadline;
  if (changes.status !== undefined) ev.statusOverride = changes.status === 'auto' ? null : changes.status;
  if (!ev.slug) ev.slug = makeSlug(ev.name);
  applyRegistration(ev, changes.registration);
}

async function saveEventChanges(ev, changes) {
  checkDates({
    startAt: changes.startAt ?? ev.startAt,
    endAt: changes.endAt ?? ev.endAt,
    registrationDeadline: changes.registrationDeadline !== undefined ? changes.registrationDeadline : ev.registrationDeadline,
    registration: changes.registration,
  });
  const prevCapacity = ev.registration.capacity;
  const prevApproval = ev.registration.requireApproval;
  applyEventChanges(ev, changes);
  await ev.save();
  if (ev.registration.capacity !== prevCapacity || ev.registration.requireApproval !== prevApproval) {
    await promoteWaitlist(ev._id);
  }
  return Event.findById(ev._id);
}

function requireRole(req, role, message) {
  if (req.user.role !== role) throw new AppError(403, 'FORBIDDEN', message);
}

function isLeadOrganizer(event, user) {
  return user.role === 'event_organizer' && String(event.leadOrganizerId || '') === String(user._id);
}

function isCoOrganizer(event, user) {
  return user.role === 'event_organizer' && !isLeadOrganizer(event, user);
}

function requireLeadOrAdmin(req) {
  if (req.user.role !== 'admin' && !isLeadOrganizer(req.event, req.user)) {
    throw new AppError(403, 'FORBIDDEN', 'Admin or lead organizer access required.');
  }
}

function requireDirectEventEditor(req) {
  if (!['admin', 'coordinator'].includes(req.user.role) && !isLeadOrganizer(req.event, req.user)) {
    throw new AppError(403, 'FORBIDDEN', 'Only admins, event coordinators, and lead organizers can directly edit event settings.');
  }
}

function requireEventDeletion(req) {
  if (!['admin', 'coordinator'].includes(req.user.role) && !isLeadOrganizer(req.event, req.user)) {
    throw new AppError(403, 'FORBIDDEN', 'Only admins, event coordinators, and lead organizers can delete events.');
  }
}

function organizerView(user, event) {
  return {
    id: user._id,
    name: user.name,
    email: user.email,
    level: String(event.leadOrganizerId || '') === String(user._id) ? 'lead' : 'co',
    active: user.active,
    createdAt: user.createdAt,
  };
}

function editRequestView(item) {
  return {
    id: item._id,
    eventId: item.eventId,
    type: item.type || 'event_details',
    organizer: item.organizerId && {
      id: item.organizerId._id,
      name: item.organizerId.name,
      email: item.organizerId.email,
    },
    changes: item.changes,
    status: item.status,
    reviewedBy: item.reviewedBy?.name || '',
    reviewedAt: item.reviewedAt,
    reviewNote: item.reviewNote,
    createdAt: item.createdAt,
  };
}

/* ---------- list / create ---------- */

router.get('/', async (req, res) => {
  const { page, limit, skip } = pageParams(req.query, { def: 12 });
  const q = req.user.role === 'admin'
    ? {}
    : req.user.role === 'event_organizer'
      ? { _id: req.user.assignedEventId }
      : { coordinatorId: req.user._id };
  const search = String(req.query.search || '').trim().slice(0, 100);
  if (search) q.name = { $regex: escapeRegex(search), $options: 'i' };

  const now = new Date();
  const st = String(req.query.status || '');
  if (st === 'draft' || st === 'cancelled') q.statusOverride = st;
  else if (st === 'upcoming') Object.assign(q, { statusOverride: null, startAt: { $gt: now } });
  else if (st === 'ongoing') Object.assign(q, { statusOverride: null, startAt: { $lte: now }, endAt: { $gte: now } });
  else if (st === 'completed') Object.assign(q, { statusOverride: null, endAt: { $lt: now } });

  const sortKey = { name: 'name', createdAt: 'createdAt' }[req.query.sort] || 'startAt';
  const sort = { [sortKey]: req.query.dir === 'asc' ? 1 : -1 };

  const [total, docs] = await Promise.all([Event.countDocuments(q), Event.find(q).sort(sort).skip(skip).limit(limit)]);
  const counts = await countsFor(docs.map((d) => d._id));
  res.json({
    items: docs.map((d) => serializeEvent(d, counts.get(String(d._id)))),
    total,
    page,
    pages: Math.max(1, Math.ceil(total / limit)),
  });
});

router.post('/', async (req, res) => {
  if (req.user.role === 'event_organizer') throw new AppError(403, 'FORBIDDEN', 'Event organizers cannot create events.');
  const data = eventSchema.parse(req.body);
  checkDates(data);
  const ev = new Event({
    coordinatorId: req.user._id,
    name: data.name,
    description: data.description,
    venue: data.venue,
    startAt: data.startAt,
    endAt: data.endAt,
    registrationDeadline: data.registrationDeadline ?? null,
    statusOverride: data.status === 'auto' ? null : data.status,
    posterUrl: data.posterUrl,
    whatsappGroupUrl: data.whatsappGroupUrl,
    slug: makeSlug(data.name),
  });
  applyRegistration(ev, data.registration);
  const quotaClaimed = req.user.role === 'coordinator';
  if (quotaClaimed) await claimEventCreation(req.user._id);
  try {
    await ev.save();
  } catch (err) {
    if (quotaClaimed) await releaseEventCreation(req.user._id);
    throw err;
  }
  await audit(req, ev, 'event.create', ev.name);
  res.status(201).json({ event: serializeEvent(ev, (await countsFor([ev._id])).get(String(ev._id))) });
});

/* ---------- one event ---------- */

router.get('/:eventId', loadEvent, async (req, res) => {
  const counts = await countsFor([req.event._id]);
  res.json({ event: serializeEvent(req.event, counts.get(String(req.event._id))) });
});

router.get('/:eventId/organizers', loadEvent, async (req, res) => {
  requireLeadOrAdmin(req);
  const users = await Coordinator.find({ role: 'event_organizer', assignedEventId: req.event._id })
    .select('name email active createdAt')
    .sort({ createdAt: 1 })
    .lean();
  res.json({ items: users.map((user) => organizerView(user, req.event)) });
});

router.post('/:eventId/organizers', loadEvent, async (req, res) => {
  requireLeadOrAdmin(req);
  const data = organizerInput.parse(req.body);
  if (req.user.role !== 'admin' && data.level !== 'co') {
    throw new AppError(403, 'FORBIDDEN', 'Only admins can assign the lead organizer.');
  }
  const passwordHash = await bcrypt.hash(data.password, 12);
  try {
    const existing = await Coordinator.findOne({ email: data.email });
    if (existing) {
      if (
        existing.role !== 'event_organizer'
        || String(existing.assignedEventId) !== String(req.event._id)
        || existing.active
      ) {
        throw new AppError(409, 'EMAIL_IN_USE', 'That email is already in use.');
      }
      existing.name = data.name;
      existing.passwordHash = passwordHash;
      existing.active = true;
      await existing.save();
      if (data.level === 'lead') req.event.leadOrganizerId = existing._id;
      else if (String(req.event.leadOrganizerId || '') === String(existing._id)) req.event.leadOrganizerId = null;
      await req.event.save();
      return res.status(200).json({ item: organizerView(existing, req.event) });
    }

    const user = await Coordinator.create({
      name: data.name,
      email: data.email,
      passwordHash,
      role: 'event_organizer',
      assignedEventId: req.event._id,
    });
    if (data.level === 'lead') {
      req.event.leadOrganizerId = user._id;
      await req.event.save();
    }
    res.status(201).json({ item: organizerView(user, req.event) });
  } catch (error) {
    if (error instanceof AppError) throw error;
    if (error?.code === 11000) throw new AppError(409, 'EMAIL_IN_USE', 'That email is already in use.');
    throw error;
  }
});

router.patch('/:eventId/organizers/:organizerId', loadEvent, async (req, res) => {
  requireRole(req, 'admin', 'Only admins can assign organizer roles.');
  if (!mongoose.isValidObjectId(req.params.organizerId)) throw new AppError(404, 'NOT_FOUND', 'Organizer not found.');
  const { level } = z.object({ level: z.enum(['lead', 'co']) }).strict().parse(req.body);
  const user = await Coordinator.findOne({
    _id: req.params.organizerId,
    role: 'event_organizer',
    assignedEventId: req.event._id,
    active: true,
  });
  if (!user) throw new AppError(404, 'NOT_FOUND', 'Organizer not found.');
  req.event.leadOrganizerId = level === 'lead' ? user._id : (
    String(req.event.leadOrganizerId || '') === String(user._id) ? null : req.event.leadOrganizerId
  );
  await req.event.save();
  await audit(req, req.event, 'organizer.lead.update', `${user.name} set as ${level} organizer`);
  res.json({ item: organizerView(user, req.event) });
});

router.delete('/:eventId/organizers/:organizerId', loadEvent, async (req, res) => {
  requireLeadOrAdmin(req);
  if (!mongoose.isValidObjectId(req.params.organizerId)) throw new AppError(404, 'NOT_FOUND', 'Organizer not found.');
  if (isLeadOrganizer(req.event, req.user) && String(req.event.leadOrganizerId) === req.params.organizerId) {
    throw new AppError(403, 'FORBIDDEN', 'Lead organizers cannot revoke their own account.');
  }
  const user = await Coordinator.findOneAndUpdate(
    { _id: req.params.organizerId, role: 'event_organizer', assignedEventId: req.event._id, active: true },
    { $set: { active: false } },
    { new: true },
  );
  if (!user) throw new AppError(404, 'NOT_FOUND', 'Organizer not found.');
  if (String(req.event.leadOrganizerId || '') === String(user._id)) {
    req.event.leadOrganizerId = null;
    await req.event.save();
  }
  await EventEditRequest.updateMany(
    { eventId: req.event._id, organizerId: user._id, status: 'pending' },
    {
      $set: {
        status: 'rejected',
        reviewedBy: req.user._id,
        reviewedAt: new Date(),
        reviewNote: 'Organizer access was revoked.',
      },
    },
  );
  res.json({ item: organizerView(user, req.event) });
});

router.get('/:eventId/edit-requests', loadEvent, async (req, res) => {
  if (!['admin', 'event_organizer'].includes(req.user.role)) {
    throw new AppError(403, 'FORBIDDEN', 'Edit requests are available to admins and assigned organizers.');
  }
  const query = { eventId: req.event._id };
  if (req.user.role === 'event_organizer' && !isLeadOrganizer(req.event, req.user)) query.organizerId = req.user._id;
  const items = await EventEditRequest.find(query)
    .populate('organizerId', 'name email')
    .populate('reviewedBy', 'name')
    .sort({ createdAt: -1 })
    .limit(100)
    .lean();
  res.json({ items: items.map(editRequestView) });
});

router.post('/:eventId/edit-requests', loadEvent, async (req, res) => {
  requireRole(req, 'event_organizer', 'Only assigned event organizers can request event changes.');
  if (!isCoOrganizer(req.event, req.user)) {
    throw new AppError(403, 'FORBIDDEN', 'Only co-organizers need approval for event changes.');
  }
  let type;
  let changes;
  if (req.body?.type === 'registration_questions') {
    const requestData = editRequestSchema.parse(req.body);
    type = requestData.type;
    changes = { fields: requestData.fields };
    const { fields } = registrationQuestionsRequestSchema.parse({ type, ...changes });
    checkDates({
      startAt: req.event.startAt,
      endAt: req.event.endAt,
      registrationDeadline: req.event.registrationDeadline,
      registration: { fields },
    });
  } else {
    if (req.body?.type === 'event_details') {
      ({ type, changes } = editRequestSchema.parse(req.body));
    } else {
      type = 'event_details';
      changes = eventDetailsPatchSchema.parse(req.body);
    }
    if (!Object.keys(changes).length) throw new AppError(400, 'VALIDATION', 'Add at least one event detail to change.');
    checkDates({
      startAt: changes.startAt ?? req.event.startAt,
      endAt: changes.endAt ?? req.event.endAt,
      registrationDeadline: changes.registrationDeadline !== undefined ? changes.registrationDeadline : req.event.registrationDeadline,
      registration: changes.registration,
    });
  }
  const item = await EventEditRequest.create({
    eventId: req.event._id,
    organizerId: req.user._id,
    type,
    changes,
  });
  await audit(req, req.event, 'event.edit_request', `${type === 'registration_questions' ? 'Registration question' : 'Event detail'} change request submitted for ${req.event.name}`);
  res.status(201).json({ item: editRequestView(await item.populate('organizerId', 'name email')) });
});

router.post('/:eventId/edit-requests/:requestId/review', loadEvent, async (req, res) => {
  if (req.user.role !== 'admin' && !isLeadOrganizer(req.event, req.user)) {
    throw new AppError(403, 'FORBIDDEN', 'Only admins and the lead organizer can review edit requests.');
  }
  if (!mongoose.isValidObjectId(req.params.requestId)) throw new AppError(404, 'NOT_FOUND', 'Edit request not found.');
  const decision = z.object({
    decision: z.enum(['approve', 'reject']),
    note: z.string().trim().max(500).default(''),
  }).parse(req.body);
  const item = await EventEditRequest.findOne({ _id: req.params.requestId, eventId: req.event._id });
  if (!item) throw new AppError(404, 'NOT_FOUND', 'Edit request not found.');
  if (item.status !== 'pending') throw new AppError(409, 'REQUEST_ALREADY_REVIEWED', 'This edit request has already been reviewed.');
  if (req.user.role === 'event_organizer' && String(item.organizerId) === String(req.user._id)) {
    throw new AppError(403, 'FORBIDDEN', 'You cannot review your own change request.');
  }

  if (decision.decision === 'approve') {
    if (item.type === 'registration_questions') {
      const { fields } = registrationQuestionsRequestSchema.parse({ type: item.type, ...item.changes });
      checkDates({
        startAt: req.event.startAt,
        endAt: req.event.endAt,
        registrationDeadline: req.event.registrationDeadline,
        registration: { fields },
      });
      req.event.registration.fields = fields;
      await req.event.save();
    } else {
      const changes = eventDetailsPatchSchema.parse(item.changes);
      await saveEventChanges(req.event, changes);
    }
  }

  item.status = decision.decision === 'approve' ? 'approved' : 'rejected';
  item.reviewedBy = req.user._id;
  item.reviewedAt = new Date();
  item.reviewNote = decision.note;
  await item.save();
  const requestSubject = item.type === 'registration_questions' ? 'registration question changes' : 'event detail changes';
  await audit(req, req.event, `event.edit_request.${item.status}`, `${item.status === 'approved' ? 'Approved' : 'Rejected'} organizer ${requestSubject} for ${req.event.name}`);
  await item.populate('organizerId', 'name email');
  await item.populate('reviewedBy', 'name');
  res.json({ item: editRequestView(item) });
});

router.put('/:eventId/registration/questions', loadEvent, async (req, res) => {
  requireDirectEventEditor(req);
  const { fields } = z.object({ fields: z.array(fieldSchema).max(10) }).strict().parse(req.body);
  checkDates({
    startAt: req.event.startAt,
    endAt: req.event.endAt,
    registrationDeadline: req.event.registrationDeadline,
    registration: { fields },
  });
  req.event.registration.fields = fields;
  await req.event.save();
  await audit(req, req.event, 'registration.questions.update', req.event.name);
  const fresh = await Event.findById(req.event._id);
  res.json({ event: serializeEvent(fresh, (await countsFor([req.event._id])).get(String(req.event._id))) });
});

router.put('/:eventId', loadEvent, async (req, res) => {
  requireDirectEventEditor(req);
  const ev = req.event;
  const patch = eventSchema.partial().parse(req.body);
  const fresh = await saveEventChanges(ev, patch);
  await audit(req, fresh, 'event.update', fresh.name);
  res.json({ event: serializeEvent(fresh, (await countsFor([ev._id])).get(String(ev._id))) });
});

router.delete('/:eventId', loadEvent, async (req, res) => {
  requireEventDeletion(req);
  const id = req.event._id;
  // Children first so a partial failure never leaves orphans pointing at a missing event.
  await Attendance.deleteMany({ eventId: id });
  await EventRegistration.deleteMany({ eventId: id });
  await EventEditRequest.deleteMany({ eventId: id });
  await AuditLog.deleteMany({ eventId: id });
  await Coordinator.updateMany({ role: 'event_organizer', assignedEventId: id }, { $set: { active: false } });
  await Event.deleteOne({ _id: id });
  res.json({ ok: true });
});

router.get('/:eventId/audit', loadEvent, async (req, res) => {
  const items = await AuditLog.find({ eventId: req.event._id }).sort({ at: -1 }).limit(100).lean();
  res.json({
    items: items.map((a) => ({ id: a._id, action: a.action, detail: a.detail, actor: a.actorName, at: a.at, meta: a.meta })),
  });
});

router.post('/:eventId/import', loadEvent, importHandler);
router.use('/:eventId/registrations', loadEvent, registrationsRouter);
router.use('/:eventId/attendance', loadEvent, attendanceRouter);
router.use('/:eventId/reports', loadEvent, reportsRouter);
router.use('/:eventId', loadEvent, qrRouter);

export default router;
