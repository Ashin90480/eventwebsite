import { Coordinator, Event } from '../models/index.js';
import { AppError } from '../utils/helpers.js';

export async function ensureEventQuota(coordinatorId) {
  const id = Coordinator.schema.path('_id').cast(coordinatorId);
  const coordinator = await Coordinator.collection.findOne(
    { _id: id },
    { projection: { _id: 1 } },
  );
  if (!coordinator) throw new AppError(404, 'NOT_FOUND', 'Coordinator not found.');

  const existingEvents = await Event.countDocuments({ coordinatorId: id });
  await Coordinator.collection.updateOne(
    { _id: id },
    { $max: { eventCreationCount: existingEvents, eventCreationLimit: Math.max(1, existingEvents) } },
  );

  return Coordinator.findById(id).select('eventCreationCount eventCreationLimit').lean();
}

export async function claimEventCreation(coordinatorId) {
  await ensureEventQuota(coordinatorId);
  const result = await Coordinator.updateOne(
    { _id: coordinatorId, $expr: { $lt: ['$eventCreationCount', '$eventCreationLimit'] } },
    { $inc: { eventCreationCount: 1 } },
  );
  if (result.modifiedCount !== 1) {
    throw new AppError(403, 'EVENT_LIMIT_REACHED', 'You have used your event creation slot. Ask an admin to grant another.');
  }
}

export async function releaseEventCreation(coordinatorId) {
  const result = await Coordinator.updateOne(
    { _id: coordinatorId, eventCreationCount: { $gt: 0 } },
    { $inc: { eventCreationCount: -1 } },
  );
  if (result.modifiedCount !== 1) throw new Error('Could not restore the event creation slot');
}

export async function grantEventCreation(coordinatorId) {
  await ensureEventQuota(coordinatorId);
  const result = await Coordinator.updateOne(
    { _id: coordinatorId, role: 'coordinator', active: true },
    { $inc: { eventCreationLimit: 1 } },
  );
  if (result.modifiedCount !== 1) throw new AppError(404, 'NOT_FOUND', 'Coordinator not found.');
  return ensureEventQuota(coordinatorId);
}
