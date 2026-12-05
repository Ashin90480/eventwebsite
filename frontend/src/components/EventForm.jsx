import { useState } from 'react';
import { fromInput, toInput } from '../format.js';
import { Button, Field, Input, Select, Textarea, Toggle } from './ui.jsx';
import RegistrationQuestionsEditor, { buildRegistrationQuestions, validateRegistrationQuestions } from './RegistrationQuestionsEditor.jsx';

function defaultTimes() {
  const s = new Date();
  s.setDate(s.getDate() + 7);
  s.setHours(10, 0, 0, 0);
  const e = new Date(s.getTime() + 2 * 3600000);
  return [s, e];
}

export default function EventForm({ event, onSubmit, onCancel, submitLabel = 'Save event', detailsOnly = false, requestMode = false }) {
  const [ds, de] = defaultTimes();
  const reg = event?.registration || {};
  const [f, setF] = useState({
    name: event?.name || '',
    description: event?.description || '',
    venue: event?.venue || '',
    startAt: toInput(event?.startAt || ds),
    endAt: toInput(event?.endAt || de),
    deadline: toInput(event?.registrationDeadline),
    status: ['draft', 'cancelled'].includes(event?.status) ? event.status : 'auto',
    posterUrl: event?.posterUrl || '',
    whatsappGroupUrl: event?.whatsappGroupUrl || '',
    open: reg.open !== false,
    capacity: reg.capacity ?? '',
    waitlist: reg.waitlist !== false,
    requireApproval: Boolean(reg.requireApproval),
    confirmationMessage: reg.confirmationMessage || '',
  });
  const [fields, setFields] = useState((reg.fields || []).map((x) => ({ ...x, options: (x.options || []).join(', ') })));
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState('');

  const set = (k) => (e) => setF((s) => ({ ...s, [k]: e.target.value }));
  const flip = (k) => (v) => setF((s) => ({ ...s, [k]: v }));

  function validate() {
    const e = {};
    if (f.name.trim().length < 3) e.name = 'Give the event a name (at least 3 characters)';
    if (!f.startAt) e.startAt = 'Choose a start time';
    if (!f.endAt) e.endAt = 'Choose an end time';
    if (f.startAt && f.endAt && new Date(f.endAt) <= new Date(f.startAt)) e.endAt = 'End must be after the start';
    if (!detailsOnly && f.deadline && f.endAt && new Date(f.deadline) > new Date(f.endAt)) e.deadline = 'Deadline must be before the event ends';
    if (!detailsOnly && f.capacity !== '' && !(Number(f.capacity) >= 1)) e.capacity = 'Enter a number, or leave empty for no limit';
    for (const u of detailsOnly ? ['posterUrl'] : ['posterUrl', 'whatsappGroupUrl']) {
      if (f[u] && !/^https?:\/\//i.test(f[u].trim())) e[u] = 'Must start with http:// or https://';
    }
    if (!detailsOnly && !requestMode) Object.assign(e, validateRegistrationQuestions(fields));
    setErrors(e);
    return Object.keys(e).length === 0;
  }

  async function submit(ev) {
    ev.preventDefault();
    setFormError('');
    if (!validate()) return;
    const payload = {
      name: f.name.trim(),
      description: f.description.trim(),
      venue: f.venue.trim(),
      startAt: fromInput(f.startAt),
      endAt: fromInput(f.endAt),
      posterUrl: f.posterUrl.trim(),
    };
    if (!detailsOnly) {
      Object.assign(payload, {
        registrationDeadline: fromInput(f.deadline),
        status: f.status,
        whatsappGroupUrl: f.whatsappGroupUrl.trim(),
        registration: {
          open: f.open,
          capacity: f.capacity === '' ? null : Number(f.capacity),
          waitlist: f.waitlist,
          requireApproval: f.requireApproval,
          confirmationMessage: f.confirmationMessage.trim(),
          ...(!requestMode ? { fields: buildRegistrationQuestions(fields) } : {}),
        },
      });
    }
    setBusy(true);
    try {
      await onSubmit(payload);
    } catch (err) {
      setFormError(err.message || 'Could not save the event.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-6" noValidate>
      {requestMode && <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">Your event detail and registration setting changes will be sent to the lead organizer or an admin for approval. Participant questions are submitted separately.</p>}
      <section className="space-y-4">
        <h3 className="text-sm font-semibold uppercase tracking-wide text-slate-500">Event details</h3>
        <Field label="Event name" required error={errors.name}>
          <Input value={f.name} onChange={set('name')} placeholder="e.g. Robotics Workshop" invalid={!!errors.name} />
        </Field>
        <Field label="Description" hint="Shown on the public registration page.">
          <Textarea value={f.description} onChange={set('description')} rows={4} maxLength={5000} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Starts" required error={errors.startAt}>
            <Input type="datetime-local" value={f.startAt} onChange={set('startAt')} invalid={!!errors.startAt} />
          </Field>
          <Field label="Ends" required error={errors.endAt}>
            <Input type="datetime-local" value={f.endAt} onChange={set('endAt')} invalid={!!errors.endAt} />
          </Field>
        </div>
        <Field label="Venue">
          <Input value={f.venue} onChange={set('venue')} placeholder="Main Auditorium" />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Poster image URL" error={errors.posterUrl} hint="Optional. A link to an image.">
            <Input value={f.posterUrl} onChange={set('posterUrl')} placeholder="https://…" invalid={!!errors.posterUrl} />
          </Field>
          {!detailsOnly && (
            <Field label="WhatsApp group link" error={errors.whatsappGroupUrl} hint="Shown to confirmed participants only.">
              <Input value={f.whatsappGroupUrl} onChange={set('whatsappGroupUrl')} placeholder="https://chat.whatsapp.com/…" invalid={!!errors.whatsappGroupUrl} />
            </Field>
          )}
        </div>
        {!detailsOnly && (
          <Field label="Visibility" hint="“Draft” hides the registration page. “Cancelled” closes it and tells visitors.">
            <Select value={f.status} onChange={set('status')}>
              <option value="auto">Published (status follows the dates)</option>
              <option value="draft">Draft (not public)</option>
              <option value="cancelled">Cancelled</option>
            </Select>
          </Field>
        )}
      </section>

      {!detailsOnly && !requestMode && (
        <section className="space-y-4 rounded-xl border border-slate-200 bg-slate-50/60 p-4">
          <h3 className="text-sm font-semibold uppercase tracking-wide text-slate-500">Online registration</h3>
          <Toggle checked={f.open} onChange={flip('open')} label="Accept registrations" description="Students sign up themselves from the public link and receive their QR ticket by e-mail." />
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Registration deadline" error={errors.deadline} hint="Empty = open until the event ends.">
              <Input type="datetime-local" value={f.deadline} onChange={set('deadline')} invalid={!!errors.deadline} />
            </Field>
            <Field label="Seat limit" error={errors.capacity} hint="Empty = unlimited.">
              <Input type="number" min="1" inputMode="numeric" value={f.capacity} onChange={set('capacity')} placeholder="Unlimited" invalid={!!errors.capacity} />
            </Field>
          </div>
          <Toggle checked={f.waitlist} onChange={flip('waitlist')} label="Waiting list when full" description="Extra sign-ups join a queue and are confirmed automatically when a seat frees up." />
          <Toggle checked={f.requireApproval} onChange={flip('requireApproval')} label="Approve each registration" description="New sign-ups wait for you to approve them. The QR ticket is sent once approved." />
          <Field label="Message on the ticket e-mail" hint="e.g. “Bring your college ID card.”">
            <Input value={f.confirmationMessage} onChange={set('confirmationMessage')} maxLength={500} />
          </Field>

          <RegistrationQuestionsEditor fields={fields} setFields={setFields} errors={errors} />
        </section>
      )}
      {!detailsOnly && requestMode && (
        <section className="space-y-4 rounded-xl border border-slate-200 bg-slate-50/60 p-4">
          <h3 className="text-sm font-semibold uppercase tracking-wide text-slate-500">Registration settings</h3>
          <Toggle checked={f.open} onChange={flip('open')} label="Accept registrations" />
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Registration deadline" error={errors.deadline} hint="Empty = open until the event ends.">
              <Input type="datetime-local" value={f.deadline} onChange={set('deadline')} invalid={!!errors.deadline} />
            </Field>
            <Field label="Seat limit" error={errors.capacity} hint="Empty = unlimited.">
              <Input type="number" min="1" inputMode="numeric" value={f.capacity} onChange={set('capacity')} placeholder="Unlimited" invalid={!!errors.capacity} />
            </Field>
          </div>
          <Toggle checked={f.waitlist} onChange={flip('waitlist')} label="Waiting list when full" />
          <Toggle checked={f.requireApproval} onChange={flip('requireApproval')} label="Approve each registration" />
          <Field label="Message on the ticket e-mail">
            <Input value={f.confirmationMessage} onChange={set('confirmationMessage')} maxLength={500} />
          </Field>
        </section>
      )}

      {formError && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{formError}</p>}
      <div className="sticky bottom-0 z-10 flex justify-end gap-2 border-t border-slate-100 bg-white py-3" style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}>
        {onCancel && (
          <Button variant="secondary" onClick={onCancel} disabled={busy}>
            Cancel
          </Button>
        )}
        <Button type="submit" loading={busy}>
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}
