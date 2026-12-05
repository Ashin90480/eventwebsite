import { useState } from 'react';
import { api, errMsg } from '../api.js';
import { Button, Modal } from './ui.jsx';
import RegistrationQuestionsEditor, { buildRegistrationQuestions, validateRegistrationQuestions } from './RegistrationQuestionsEditor.jsx';

export default function RegistrationQuestionsModal({ event, isOrganizer = false, onClose, onSaved }) {
  const [fields, setFields] = useState((event.registration?.fields || []).map((field) => ({ ...field, options: (field.options || []).join(', ') })));
  const [errors, setErrors] = useState({});
  const [saveError, setSaveError] = useState('');
  const [busy, setBusy] = useState(false);

  async function save(e) {
    e.preventDefault();
    const nextErrors = validateRegistrationQuestions(fields);
    setErrors(nextErrors);
    setSaveError('');
    if (Object.keys(nextErrors).length) return;

    setBusy(true);
    try {
      const questions = buildRegistrationQuestions(fields);
      if (isOrganizer) {
        await api.post(`/events/${event.id}/edit-requests`, { type: 'registration_questions', fields: questions });
        onSaved(null);
      } else {
        const { data } = await api.put(`/events/${event.id}`, { registration: { fields: questions } });
        onSaved(data.event);
      }
    } catch (err) {
      setSaveError(errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  const close = () => {
    if (!busy) onClose();
  };

  return (
    <Modal open onClose={close} title={`Registration questions · ${event.name}`} size="lg">
      <form onSubmit={save} className="space-y-4">
        <p className="text-sm text-slate-600">
          The public form will show only the questions you create here. Required short-answer questions labelled Name and Email (or Email ID) are automatically used for participant records and ticket delivery. Add up to 10 questions per event.
          {isOrganizer && ' Your changes will apply after an admin approves them.'}
        </p>
        <RegistrationQuestionsEditor fields={fields} setFields={setFields} errors={errors} />
        {saveError && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{saveError}</p>}
        <div className="sticky bottom-0 flex justify-end gap-2 border-t border-slate-100 bg-white py-3" style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}>
          <Button variant="secondary" onClick={close} disabled={busy}>Cancel</Button>
          <Button type="submit" loading={busy}>{isOrganizer ? 'Send for approval' : 'Save questions'}</Button>
        </div>
      </form>
    </Modal>
  );
}
