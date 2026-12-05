import bcrypt from 'bcryptjs';
import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { Coordinator } from '../models/index.js';
import { ensureEventQuota, grantEventCreation } from '../services/eventQuota.js';
import { AppError } from '../utils/helpers.js';

const router = Router();
const coordinatorInput = z.object({
  name: z.string().trim().min(1).max(100),
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(10).max(200),
  eventCreationLimit: z.coerce.number().int().min(1),
});
const coordinatorUpdate = z.object({
  name: z.string().trim().min(1).max(100),
  email: z.string().trim().toLowerCase().email(),
  newPassword: z.string().min(10).max(200).optional(),
  eventCreationLimit: z.coerce.number().int().min(1),
});

function coordinatorSummary(coordinator) {
  const eventCreationCount = coordinator.eventCreationCount ?? 0;
  const eventCreationLimit = coordinator.eventCreationLimit ?? 1;
  return {
    id: coordinator._id,
    name: coordinator.name,
    email: coordinator.email,
    active: coordinator.active,
    eventCreationCount,
    eventCreationLimit,
    remaining: Math.max(0, eventCreationLimit - eventCreationCount),
  };
}

function throwEmailConflict(error) {
  if (error?.code === 11000) throw new AppError(409, 'EMAIL_IN_USE', 'That email is already in use.');
  throw error;
}

router.use((req, _res, next) => {
  if (req.user.role !== 'admin') throw new AppError(403, 'FORBIDDEN', 'Admin access required.');
  next();
});

router.post('/coordinators', async (req, res) => {
  const data = coordinatorInput.parse(req.body);
  const passwordHash = await bcrypt.hash(data.password, 12);
  try {
    const coordinator = await Coordinator.create({
      name: data.name,
      email: data.email,
      passwordHash,
      role: 'coordinator',
      eventCreationLimit: data.eventCreationLimit,
    });
    res.status(201).json({ item: coordinatorSummary(coordinator) });
  } catch (error) {
    throwEmailConflict(error);
  }
});

router.get('/coordinators', async (_req, res) => {
  const coordinators = await Coordinator.find({ role: 'coordinator' })
    .select('name email active eventCreationCount eventCreationLimit')
    .sort({ name: 1 })
    .lean();
  const items = await Promise.all(
    coordinators.map(async (coordinator) => {
      const quota = await ensureEventQuota(coordinator._id);
      return coordinatorSummary({ ...coordinator, ...quota });
    }),
  );
  res.json({ items });
});

router.patch('/coordinators/:id', async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw new AppError(404, 'NOT_FOUND', 'Coordinator not found.');
  const data = coordinatorUpdate.parse(req.body);
  const exists = await Coordinator.exists({ _id: req.params.id, role: 'coordinator' });
  if (!exists) throw new AppError(404, 'NOT_FOUND', 'Coordinator not found.');

  const quota = await ensureEventQuota(req.params.id);
  if (data.eventCreationLimit < quota.eventCreationCount) {
    throw new AppError(400, 'LIMIT_BELOW_USED', 'The event limit cannot be lower than the number of slots already used.');
  }

  const updates = {
    name: data.name,
    email: data.email,
    eventCreationLimit: data.eventCreationLimit,
  };
  if (data.newPassword) updates.passwordHash = await bcrypt.hash(data.newPassword, 12);

  let coordinator;
  try {
    coordinator = await Coordinator.findOneAndUpdate(
      {
        _id: req.params.id,
        role: 'coordinator',
        eventCreationCount: { $lte: data.eventCreationLimit },
      },
      { $set: updates },
      { new: true, runValidators: true },
    ).select('name email active eventCreationCount eventCreationLimit');
  } catch (error) {
    throwEmailConflict(error);
  }
  if (!coordinator) {
    const current = await Coordinator.findOne({ _id: req.params.id, role: 'coordinator' })
      .select('eventCreationCount')
      .lean();
    if (!current) throw new AppError(404, 'NOT_FOUND', 'Coordinator not found.');
    if (current.eventCreationCount > data.eventCreationLimit) {
      throw new AppError(400, 'LIMIT_BELOW_USED', 'The event limit cannot be lower than the number of slots already used.');
    }
    throw new AppError(409, 'UPDATE_CONFLICT', 'Coordinator details changed. Refresh and try again.');
  }

  res.json({ item: coordinatorSummary(coordinator) });
});

router.post('/coordinators/:id/event-slot', async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw new AppError(404, 'NOT_FOUND', 'Coordinator not found.');
  const quota = await grantEventCreation(req.params.id);
  res.json({
    eventCreationCount: quota.eventCreationCount,
    eventCreationLimit: quota.eventCreationLimit,
    remaining: Math.max(0, quota.eventCreationLimit - quota.eventCreationCount),
  });
});

export default router;
