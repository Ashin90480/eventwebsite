import { useEffect, useState } from 'react';
import { Check, UserPlus, X } from 'lucide-react';
import { api, errMsg } from '../api.js';
import { useAuth } from '../auth.jsx';
import { fmtDateTime } from '../format.js';
import { Badge, Button, Card, ConfirmDialog, CopyButton, Field, Input, Select } from './ui.jsx';

const CHANGE_LABELS = {
  name: 'Event name',
  description: 'Description',
  venue: 'Venue',
  startAt: 'Starts',
  endAt: 'Ends',
  registrationDeadline: 'Registration deadline',
  status: 'Visibility',
  posterUrl: 'Poster URL',
  whatsappGroupUrl: 'WhatsApp group URL',
};

function changeValue(key, value) {
  if (key === 'startAt' || key === 'endAt') return fmtDateTime(value);
  if (key === 'registrationDeadline') return value ? fmtDateTime(value) : 'None';
  if (key === 'status') return value === 'auto' ? 'Published' : value;
  return value || '—';
}

const REGISTRATION_LABELS = {
  open: 'Accept registrations',
  capacity: 'Seat limit',
  waitlist: 'Waiting list',
  requireApproval: 'Registration approval',
  confirmationMessage: 'Ticket message',
};

function RequestCard({ item, canReview, busy, onReview }) {
  const tone = item.status === 'approved' ? 'green' : item.status === 'rejected' ? 'red' : 'amber';
  const isQuestionRequest = item.type === 'registration_questions';
  return (
    <div className="rounded-xl border border-slate-200 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="font-medium text-ink">{item.organizer?.name || 'Event organizer'}</p>
          <p className="text-xs text-slate-500">{item.organizer?.email} · {fmtDateTime(item.createdAt)}</p>
        </div>
        <Badge tone={tone}>{item.status}</Badge>
      </div>
      {isQuestionRequest ? (
        <div className="mt-3 space-y-2">
          <p className="text-sm font-medium text-ink">Proposed participant questions</p>
          {(item.changes?.fields || []).map((field, index) => (
            <div key={field.key || index} className="rounded-lg bg-slate-50 px-3 py-2">
              <p className="text-sm font-medium text-ink">{index + 1}. {field.label} {field.required ? <span className="text-red-600">*</span> : null}</p>
              <p className="text-xs text-slate-500">
                {field.type === 'text' ? 'Short answer' : field.type === 'textarea' ? 'Paragraph' : field.type === 'select' ? 'Dropdown' : 'Checkbox'}
                {field.options?.length ? ` · ${field.options.join(', ')}` : ''}
              </p>
            </div>
          ))}
        </div>
      ) : (
        <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
          {Object.entries(item.changes || {}).map(([key, value]) => (
            key === 'registration' ? (
              <div key={key} className="min-w-0 sm:col-span-2">
                <dt className="text-xs text-slate-500">Registration settings</dt>
                <dd className="mt-1 grid gap-2 sm:grid-cols-2">
                  {Object.entries(value || {}).map(([setting, settingValue]) => (
                    <span key={setting} className="break-words text-sm font-medium text-ink">
                      {REGISTRATION_LABELS[setting] || setting}: {String(settingValue)}
                    </span>
                  ))}
                </dd>
              </div>
            ) : (
              <div key={key} className="min-w-0">
                <dt className="text-xs text-slate-500">{CHANGE_LABELS[key] || key}</dt>
                <dd className="break-words font-medium text-ink">{changeValue(key, value)}</dd>
              </div>
            )
          ))}
        </dl>
      )}
      {item.reviewNote && <p className="mt-3 text-sm text-slate-600">Admin note: {item.reviewNote}</p>}
      {canReview && item.status === 'pending' && (
        <div className="mt-4 flex gap-2">
          <Button size="sm" icon={Check} loading={busy} onClick={() => onReview(item.id, 'approve')}>{isQuestionRequest ? 'Approve questions' : 'Approve changes'}</Button>
          <Button size="sm" variant="dangerSoft" icon={X} disabled={busy} onClick={() => onReview(item.id, 'reject')}>Reject</Button>
        </div>
      )}
    </div>
  );
}

export default function EventAccessPanel({ event, onEventUpdated, refreshKey: externalRefreshKey = 0 }) {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const isOrganizer = user?.role === 'event_organizer';
  const isLead = isOrganizer && String(event.leadOrganizerId || '') === String(user?.id || '');
  const canManageOrganizers = isAdmin || isLead;
  const canReviewRequests = isAdmin || isLead;
  const loginUrl = `${window.location.origin}/login`;
  const [organizers, setOrganizers] = useState([]);
  const [requests, setRequests] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [refreshKey, setRefreshKey] = useState(0);
  const [draft, setDraft] = useState({ name: '', email: '', password: '', confirmPassword: '', level: event.leadOrganizerId ? 'co' : 'lead' });
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState('');
  const [revokeTarget, setRevokeTarget] = useState(null);
  const [actionError, setActionError] = useState('');
  const [busyId, setBusyId] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError('');
    const requestsPromise = api.get(`/events/${event.id}/edit-requests`);
    const organizersPromise = canManageOrganizers ? api.get(`/events/${event.id}/organizers`) : Promise.resolve(null);
    Promise.all([requestsPromise, organizersPromise])
      .then(([requestResponse, organizerResponse]) => {
        if (!active) return;
        setRequests(requestResponse.data.items);
        setOrganizers(organizerResponse?.data.items || []);
      })
      .catch((err) => {
        if (active) setLoadError(errMsg(err));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [event.id, canManageOrganizers, refreshKey, externalRefreshKey]);

  async function createOrganizer(e) {
    e.preventDefault();
    setCreateError('');
    if (draft.password.length < 10) return setCreateError('Password must be at least 10 characters.');
    if (draft.password !== draft.confirmPassword) return setCreateError('Passwords do not match.');
    setCreating(true);
    try {
      await api.post(`/events/${event.id}/organizers`, {
        name: draft.name,
        email: draft.email,
        password: draft.password,
        level: isAdmin ? draft.level : 'co',
      });
      setDraft({ name: '', email: '', password: '', confirmPassword: '', level: event.leadOrganizerId ? 'co' : 'lead' });
      setRefreshKey((key) => key + 1);
    } catch (err) {
      setCreateError(errMsg(err));
    } finally {
      setCreating(false);
    }
  }

  async function setOrganizerLevel(organizer, level) {
    setActionError('');
    setBusyId(organizer.id);
    try {
      await api.patch(`/events/${event.id}/organizers/${organizer.id}`, { level });
      setRefreshKey((key) => key + 1);
      await onEventUpdated();
    } catch (err) {
      setActionError(errMsg(err));
    } finally {
      setBusyId('');
    }
  }

  async function revokeOrganizer() {
    if (!revokeTarget) return;
    setActionError('');
    setBusyId(revokeTarget.id);
    try {
      await api.delete(`/events/${event.id}/organizers/${revokeTarget.id}`);
      setRevokeTarget(null);
      setRefreshKey((key) => key + 1);
      await onEventUpdated();
    } catch (err) {
      setRevokeTarget(null);
      setActionError(errMsg(err));
    } finally {
      setBusyId('');
    }
  }

  async function reviewRequest(requestId, decision) {
    setActionError('');
    setBusyId(requestId);
    try {
      await api.post(`/events/${event.id}/edit-requests/${requestId}/review`, { decision });
      if (decision === 'approve') await onEventUpdated();
      setRefreshKey((key) => key + 1);
    } catch (err) {
      setActionError(errMsg(err));
    } finally {
      setBusyId('');
    }
  }

  return (
    <div className="space-y-6">
      {canManageOrganizers && (
        <Card className="p-5">
          <h2 className="mb-1 flex items-center gap-2 font-semibold text-ink"><UserPlus className="size-4 text-brand-600" /> Event organizers</h2>
          <p className="mb-4 text-sm text-slate-600">The lead organizer can edit event settings, approve co-organizer requests, and manage co-organizer accounts. Co-organizers can manage participants and attendance; event and question changes require approval.</p>
          <div className="mb-4 flex flex-wrap items-center gap-2 text-xs">
            <a href={loginUrl} className="break-all font-medium text-brand-700 hover:underline">{loginUrl}</a>
            <CopyButton text={loginUrl} label="Copy sign-in link" variant="ghost" />
          </div>
          <form onSubmit={createOrganizer} className="grid gap-3 sm:grid-cols-2">
            <Field label="Organizer name" required>
              <Input value={draft.name} onChange={(e) => setDraft((s) => ({ ...s, name: e.target.value }))} maxLength={100} required />
            </Field>
            <Field label="Email" required>
              <Input type="email" autoComplete="email" value={draft.email} onChange={(e) => setDraft((s) => ({ ...s, email: e.target.value }))} required />
            </Field>
            <Field label="Password" required hint="At least 10 characters.">
              <Input type="password" autoComplete="new-password" value={draft.password} onChange={(e) => setDraft((s) => ({ ...s, password: e.target.value }))} required minLength={10} />
            </Field>
            <Field label="Confirm password" required>
              <Input type="password" autoComplete="new-password" value={draft.confirmPassword} onChange={(e) => setDraft((s) => ({ ...s, confirmPassword: e.target.value }))} required minLength={10} />
            </Field>
            {isAdmin && (
              <Field label="Organizer role">
                <Select value={draft.level} onChange={(e) => setDraft((s) => ({ ...s, level: e.target.value }))}>
                  <option value="lead">Lead organizer</option>
                  <option value="co">Co-organizer</option>
                </Select>
              </Field>
            )}
            {createError && <p role="alert" className="sm:col-span-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{createError}</p>}
            <div className="sm:col-span-2"><Button type="submit" loading={creating}>Add organizer</Button></div>
          </form>

          <div className="mt-5 border-t border-slate-100 pt-4">
            <h3 className="mb-3 text-sm font-medium text-ink">Assigned accounts</h3>
            {loading ? <p className="text-sm text-slate-500">Loading organizers…</p> : organizers.length === 0 ? (
              <p className="text-sm text-slate-500">No organizers assigned yet.</p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {organizers.map((organizer) => (
                  <li key={organizer.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-ink">{organizer.name}</p>
                      <p className="truncate text-xs text-slate-500">{organizer.email} · {organizer.level === 'lead' ? 'Lead organizer' : 'Co-organizer'}</p>
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge tone={organizer.active ? 'green' : 'slate'}>{organizer.active ? 'Active' : 'Revoked'}</Badge>
                      {isAdmin && organizer.active && (
                        <Select
                          className="w-auto py-1 text-xs"
                          value={organizer.level}
                          disabled={Boolean(busyId)}
                          onChange={(e) => setOrganizerLevel(organizer, e.target.value)}
                          aria-label={`Role for ${organizer.name}`}
                        >
                          <option value="lead">Lead</option>
                          <option value="co">Co</option>
                        </Select>
                      )}
                      {organizer.active && !(isLead && String(organizer.id) === String(user?.id)) && <Button size="sm" variant="dangerSoft" disabled={Boolean(busyId)} onClick={() => setRevokeTarget(organizer)}>Revoke access</Button>}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Card>
      )}

      <Card className="p-5">
        <h2 className="mb-4 font-semibold text-ink">{canReviewRequests ? 'Organizer edit requests' : 'My edit requests'}</h2>
        {loadError && <p role="alert" className="mb-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{loadError}</p>}
        {actionError && <p role="alert" className="mb-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{actionError}</p>}
        {loading ? <p className="text-sm text-slate-500">Loading edit requests…</p> : requests.length === 0 ? (
          <p className="text-sm text-slate-500">No edit requests yet.</p>
        ) : (
          <div className="space-y-3">
            {requests.map((item) => (
              <RequestCard key={item.id} item={item} canReview={canReviewRequests} busy={busyId === item.id} onReview={reviewRequest} />
            ))}
          </div>
        )}
      </Card>

      <ConfirmDialog
        open={Boolean(revokeTarget)}
        danger
        title="Revoke organizer access?"
        text={revokeTarget ? `${revokeTarget.name} will no longer be able to sign in to this event.` : ''}
        confirmLabel="Revoke access"
        onClose={() => setRevokeTarget(null)}
        onConfirm={revokeOrganizer}
      />
    </div>
  );
}
